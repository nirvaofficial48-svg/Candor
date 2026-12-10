"""Claude Code CLI adapter: runs `claude -p ... --output-format json` with the signed-in claude.ai account.

Spec: `claude:<model>[@<effort>]`, e.g. `claude:claude-sonnet-5-5@low`. What this measures: the model *inside
Claude Code*, with Claude Code's own default instructions, the same footing as the Codex and Antigravity
adapters (the agent, not the bare model). Facts relied on (`claude --help`, Claude Code 2.1.341, checked
2026-12-10, and two smoke runs that listed no skills, plugins, memory index, MCP servers or CLAUDE.md):
- `--output-format json` prints one object with `result`, `is_error` and `session_id`;
- `--setting-sources project` in an empty scratch folder loads none of the user's settings, plugins or hooks;
  `--strict-mcp-config` with no `--mcp-config` loads no MCP servers;
- `--tools Read,Glob,Grep --permission-mode dontAsk`: read-only tools, nothing is asked or changed;
- `--no-session-persistence` keeps one-shot prompts out of the user's history; a live chat is saved so
  `--resume <session_id>` can continue it;
- instructions (a judge rubric, or Candor) go at the start of the first user message, as for Codex.
The usage-limit wording below is not documented; other failures keep the normal retries.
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

# Signs that the plan's usage limit is reached: retrying cannot help until it resets.
_PERMANENT = ("usage limit", "hit your limit")


def _key(messages: list[Message]) -> str:
    return json.dumps([[m["role"], m["content"]] for m in messages], ensure_ascii=False)


class ClaudeCliAdapter:
    def __init__(self, spec: str, runner: Runner = subprocess_runner, binary: str = "claude",
                 sleep: Callable[[float], None] = time.sleep, attempts: int = 3) -> None:
        model, _, effort = spec.partition("@")
        if not model:
            raise AdapterError("claude needs a model, e.g. claude:claude-sonnet-5-5@low")
        self.name = f"claude:{spec}"
        self._model, self._effort = model, effort or None
        self._runner, self._binary, self._sleep, self._attempts = runner, binary, sleep, attempts
        self._workdir = Path(tempfile.mkdtemp(prefix="candor-claude-"))
        self._sessions: dict[str, str] = {}  # history key -> session_id
        self._fatal: str | None = None
        # Set by the runner while it drives a live chat: the session must be saved to be resumed.
        self.keep_session = False

    def __repr__(self) -> str:
        return f"ClaudeCliAdapter(model={self._model!r}, effort={self._effort!r})"

    def _common(self) -> list[str]:
        opts = ["--output-format", "json", "--model", self._model, "--tools", "Read,Glob,Grep",
                "--permission-mode", "dontAsk", "--setting-sources", "project", "--strict-mcp-config"]
        if self._effort:
            opts += ["--effort", self._effort]
        if not self.keep_session:
            opts.append("--no-session-persistence")
        return opts

    def complete(self, messages: list[Message], system: str | None) -> str:
        history, last = messages[:-1], messages[-1]["content"]
        session = self._sessions.get(_key(history)) if history else None
        if session is not None:
            argv = [self._binary, "-p", last, *self._common(), "--resume", session]
        else:
            if history:  # scripted turns this model never produced: quote them
                transcript = "\n\n".join(f"[{m['role']}]: {m['content']}" for m in history)
                prompt = f"Here is our conversation so far:\n\n{transcript}\n\nMy next message:\n\n{last}"
            else:
                prompt = last
            if system is not None:
                prompt = f"{system}\n\n---\n\n{prompt}"
            argv = [self._binary, "-p", prompt, *self._common()]
        reply, sid = self._run(argv)
        if self.keep_session and sid:
            self._sessions[_key([*messages, Message(role="assistant", content=reply)])] = sid
        return reply

    def _run(self, argv: list[str]) -> tuple[str, str | None]:
        if self._fatal is not None:
            raise AdapterError(self._fatal)
        problem = ""
        for attempt in range(self._attempts):
            code, out, err = self._runner(argv, self._workdir)
            try:
                env = json.loads(out)
            except json.JSONDecodeError:
                env = None
            if isinstance(env, dict) and code == 0 and env.get("is_error") is False \
                    and isinstance(env.get("result"), str) and env["result"].strip():
                sid = env.get("session_id")
                return env["result"], sid if isinstance(sid, str) else None
            detail = str(env.get("result") or env.get("subtype")) if isinstance(env, dict) else out[:200]
            problem = f"claude exit {code}: {detail[:300]} {err.strip()[-200:]}".strip()
            text = (out + err).lower()
            if any(p in text for p in _PERMANENT):
                self._fatal = f"claude usage limit reached (permanent: not retried): {problem}"
                raise AdapterError(self._fatal)
            if attempt < self._attempts - 1:
                self._sleep(20.0 * 2**attempt)
        raise AdapterError(problem or "claude failed")
