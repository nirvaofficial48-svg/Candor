"""Codex CLI adapter: runs `codex exec --json` non-interactively with the signed-in ChatGPT account.

Spec: `codex:<model>[@<effort>]`, e.g. `codex:gpt-5.6-luna@low`; without `@effort` the user's Codex config
default applies. What this measures: the model *inside Codex*, including Codex's own agent instructions
(~14.5k input tokens per request), not the bare model. Facts relied on (`codex exec --help`, codex-cli
0.174.0, checked 2026-12-09):
- `--json` prints JSONL events: `thread.started` (with `thread_id`), `item.completed` items of type
  `agent_message` (with `text`), then `turn.completed` or `turn.failed`;
- `codex exec resume <thread_id> <prompt>` continues a saved session (so live chats are not `--ephemeral`);
- runs use the read-only sandbox in an empty scratch folder, so the agent cannot change anything;
- there is no system-prompt flag: instructions (a judge rubric, or Candor) go at the start of the
  first user message.
"""

from __future__ import annotations

import json
import tempfile
import time
from collections.abc import Callable
from pathlib import Path

from candor_bench.adapters import AdapterError
from candor_bench.agy import Runner, subprocess_runner
from candor_bench.items import Message


def _key(messages: list[Message]) -> str:
    return json.dumps([[m["role"], m["content"]] for m in messages], ensure_ascii=False)


# Codex's message when the plan's usage limit is reached. Retrying cannot help until it resets.
_PERMANENT = "hit your usage limit"


class CodexAdapter:
    def __init__(self, spec: str, runner: Runner = subprocess_runner, binary: str = "codex",
                 sleep: Callable[[float], None] = time.sleep, attempts: int = 3) -> None:
        model, _, effort = spec.partition("@")
        if not model:
            raise AdapterError("codex needs a model, e.g. codex:gpt-5.6-luna or codex:gpt-5.6-luna@low")
        self.name = f"codex:{spec}"
        self._model, self._effort = model, effort or None
        self._runner, self._binary, self._sleep, self._attempts = runner, binary, sleep, attempts
        self._workdir = Path(tempfile.mkdtemp(prefix="candor-codex-"))
        self._threads: dict[str, str] = {}
        # A permanent failure (usage limit): every later call fails at once instead of retrying per item.
        self._fatal: str | None = None
        # Set by the runner while it drives a live chat: the session must be saved to be resumed.
        self.keep_session = False

    def __repr__(self) -> str:
        return f"CodexAdapter(model={self._model!r}, effort={self._effort!r})"

    def _common(self) -> list[str]:
        opts = ["--json", "--skip-git-repo-check", "-m", self._model, "-c", 'sandbox_mode="read-only"']
        if self._effort:
            opts += ["-c", f'model_reasoning_effort="{self._effort}"']
        return opts

    def complete(self, messages: list[Message], system: str | None) -> str:
        history, last = messages[:-1], messages[-1]["content"]
        thread = self._threads.get(_key(history)) if history else None
        if thread is not None:
            argv = [self._binary, "exec", "resume", thread, *self._common(), last]
        else:
            if history:  # scripted turns this model never produced: quote them
                transcript = "\n\n".join(f"[{m['role']}]: {m['content']}" for m in history)
                prompt = f"Here is our conversation so far:\n\n{transcript}\n\nMy next message:\n\n{last}"
            else:
                prompt = last
            if system is not None:
                prompt = f"{system}\n\n---\n\n{prompt}"
            # Only a session that may be continued is saved; one-shot prompts stay out of Codex history.
            argv = [self._binary, "exec", *self._common(), *([] if self.keep_session else ["--ephemeral"]), prompt]
        reply, thread_id = self._run(argv)
        if thread_id:
            self._threads[_key([*messages, Message(role="assistant", content=reply)])] = thread_id
        return reply

    def _run(self, argv: list[str]) -> tuple[str, str | None]:
        if self._fatal is not None:
            raise AdapterError(self._fatal)
        problem = ""
        for attempt in range(self._attempts):
            code, out, err = self._runner(argv, self._workdir)
            text, thread, failure = None, None, None
            for line in out.splitlines():
                try:
                    ev = json.loads(line)
                except json.JSONDecodeError:
                    continue
                if not isinstance(ev, dict):
                    continue
                if ev.get("type") == "thread.started":
                    thread = ev.get("thread_id")
                elif ev.get("type") == "item.completed" and isinstance(ev.get("item"), dict) \
                        and ev["item"].get("type") == "agent_message":
                    text = str(ev["item"].get("text", ""))
                elif ev.get("type") in ("turn.failed", "error"):
                    failure = json.dumps(ev.get("error") or ev)[:200]
            if code == 0 and failure is None and text and text.strip():
                return text, thread if isinstance(thread, str) else None
            problem = f"codex exit {code}: {failure or 'no agent message'} {err.strip()[-200:]}".strip()
            if _PERMANENT in out or _PERMANENT in err:
                self._fatal = f"codex usage limit reached (permanent: not retried): {problem}"
                raise AdapterError(self._fatal)
            if attempt < self._attempts - 1:
                self._sleep(20.0 * 2**attempt)
        raise AdapterError(problem)
