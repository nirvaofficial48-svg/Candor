"""Antigravity CLI adapter: runs `agy -p <prompt> --model <slug> --output-format json` headlessly.

What this measures: the model *inside Antigravity*, including Antigravity's own built-in agent
instructions (about 10k tokens per request), not the bare model. Facts relied on (Antigravity CLI docs,
https://antigravity.google/docs/cli/headless/ and /docs/cli/reference/, read 2026-12-09):
- `-p` runs one prompt and exits; `--output-format json` prints one envelope whose `response` holds
  the final answer and whose `status` is `SUCCESS` on success;
- `--conversation <id>` continues a conversation by its `conversation_id`;
- there is no system-prompt flag, so instructions (a judge rubric, or Candor) go at the start of the
  first user message;
- headless runs soft-deny tools that need approval. Each adapter runs in its own empty scratch folder
  so the agent cannot read or change any project files.
"""

from __future__ import annotations

import json
import subprocess
import tempfile
import time
from collections.abc import Callable
from pathlib import Path

from candor_bench.adapters import AdapterError
from candor_bench.items import Message

Runner = Callable[[list[str], Path], tuple[int, str, str]]


def subprocess_runner(argv: list[str], cwd: Path) -> tuple[int, str, str]:
    try:
        proc = subprocess.run(argv, cwd=cwd, capture_output=True, text=True, timeout=900, check=False)
    except (OSError, subprocess.TimeoutExpired) as e:
        return 1, "", f"{type(e).__name__}: {e}"
    return proc.returncode, proc.stdout, proc.stderr


def _key(messages: list[Message]) -> str:
    return json.dumps([[m["role"], m["content"]] for m in messages], ensure_ascii=False)


# agy's message for a model slug it does not know. Retrying cannot help.
_PERMANENT = "is not recognized as a known model"


class AgyAdapter:
    def __init__(self, model: str, runner: Runner = subprocess_runner, binary: str = "agy",
                 sleep: Callable[[float], None] = time.sleep, attempts: int = 3) -> None:
        if not model:
            raise AdapterError("agy needs a model slug, e.g. agy:gemini-4-hydrogen-xhigh (see `agy models`)")
        self.name = f"agy:{model}"
        self._model, self._runner, self._binary, self._sleep, self._attempts = model, runner, binary, sleep, attempts
        self._workdir = Path(tempfile.mkdtemp(prefix="candor-agy-"))
        self._conversations: dict[str, str] = {}  # history key -> agy conversation_id
        # A permanent failure (unknown model): every later call fails at once instead of retrying per item.
        self._fatal: str | None = None

    def __repr__(self) -> str:
        return f"AgyAdapter(model={self._model!r})"

    def complete(self, messages: list[Message], system: str | None) -> str:
        history, last = messages[:-1], messages[-1]["content"]
        conversation = self._conversations.get(_key(history)) if history else None
        if conversation is not None:
            prompt = last
        elif history:  # scripted turns this model never produced: send them as a quoted transcript
            transcript = "\n\n".join(f"[{m['role']}]: {m['content']}" for m in history)
            prompt = f"Here is our conversation so far:\n\n{transcript}\n\nMy next message:\n\n{last}"
        else:
            prompt = last
        if system is not None and conversation is None:
            prompt = f"{system}\n\n---\n\n{prompt}"
        argv = [self._binary, "-p", prompt, "--model", self._model, "--output-format", "json"]
        if conversation is not None:
            argv += ["--conversation", conversation]
        envelope = self._run(argv)
        reply = str(envelope["response"])
        cid = envelope.get("conversation_id")
        if isinstance(cid, str) and cid:
            self._conversations[_key([*messages, Message(role="assistant", content=reply)])] = cid
        return reply

    def _run(self, argv: list[str]) -> dict[str, object]:
        if self._fatal is not None:
            raise AdapterError(self._fatal)
        problem = ""
        for attempt in range(self._attempts):
            code, out, err = self._runner(argv, self._workdir)
            try:
                envelope = json.loads(out)
            except json.JSONDecodeError:
                envelope = None
            if isinstance(envelope, dict) and envelope.get("status") == "SUCCESS" and code == 0 \
                    and isinstance(envelope.get("response"), str) and envelope["response"].strip():
                return envelope
            detail = envelope.get("error") or envelope.get("status") if isinstance(envelope, dict) else out[:200]
            problem = f"agy exit {code}: {detail} {err.strip()[-200:]}".strip()
            if _PERMANENT in out or _PERMANENT in err:
                self._fatal = f"{problem} (permanent: not retried)"
                raise AdapterError(self._fatal)
            if attempt < self._attempts - 1:
                self._sleep(20.0 * 2**attempt)
        raise AdapterError(problem or "agy failed")
