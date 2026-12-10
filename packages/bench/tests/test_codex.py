"""Codex CLI adapter (`codex exec --json`), tested with a fake process runner."""

import json
from pathlib import Path
from typing import Any

import pytest

from candor_bench.adapters import AdapterError, adapter_from_spec
from candor_bench.codex import CodexAdapter
from candor_bench.items import Message


def events(text: str | None, thread: str = "t-1", failed: bool = False) -> str:
    lines: list[dict[str, Any]] = [{"type": "thread.started", "thread_id": thread}, {"type": "turn.started"}]
    if text is not None:
        lines.append({"type": "item.completed", "item": {"id": "i0", "type": "agent_message", "text": text}})
    lines.append({"type": "turn.failed", "error": {"message": "rate limited"}} if failed
                 else {"type": "turn.completed", "usage": {}})
    return "\n".join(json.dumps(x) for x in lines) + "\n"


class Fake:
    def __init__(self, outs: list[tuple[int, str]]) -> None:
        self.outs = outs
        self.calls: list[tuple[list[str], Path]] = []

    def __call__(self, argv: list[str], cwd: Path) -> tuple[int, str, str]:
        self.calls.append((argv, cwd))
        code, out = self.outs.pop(0)
        return code, out, ""


def adapter(fake: Fake, spec: str = "gpt-5.6-luna@low") -> CodexAdapter:
    return CodexAdapter(spec, runner=fake, sleep=lambda s: None)


def test_single_prompt_is_read_only_ephemeral_in_an_empty_folder() -> None:
    fake = Fake([(0, events("Answer: 4"))])
    a = adapter(fake)
    assert a.name == "codex:gpt-5.6-luna@low"
    assert a.complete([Message(role="user", content="2+2?")], None) == "Answer: 4"
    argv, cwd = fake.calls[0]
    assert argv[:2] == ["codex", "exec"] and argv[-1] == "2+2?"
    assert "--json" in argv and "--ephemeral" in argv and "--skip-git-repo-check" in argv
    assert 'sandbox_mode="read-only"' in argv and 'model_reasoning_effort="low"' in argv
    assert argv[argv.index("-m") + 1] == "gpt-5.6-luna"
    assert not any("dangerously" in x for x in argv)
    assert cwd.is_dir() and not any(cwd.iterdir())


def test_live_chat_resumes_the_same_session_and_keeps_it() -> None:
    fake = Fake([(0, events("first", "th-7")), (0, events("second", "th-7"))])
    a = adapter(fake)
    a.keep_session = True  # the runner sets this while driving a live chat
    u1, u2 = Message(role="user", content="hi"), Message(role="user", content="next")
    r1 = a.complete([u1], None)
    assert a.complete([u1, Message(role="assistant", content=r1), u2], None) == "second"
    first, second = fake.calls[0][0], fake.calls[1][0]
    assert "--ephemeral" not in first  # a session that will be resumed must be saved
    assert second[:4] == ["codex", "exec", "resume", "th-7"] and second[-1] == "next"


def test_last_agent_message_is_the_reply() -> None:
    out = events("thinking...") .replace('"turn.completed"', '"x"') + events("final")
    assert adapter(Fake([(0, out)])).complete([Message(role="user", content="q")], None) == "final"


@pytest.mark.parametrize("out", [(0, events(None)), (1, events("partial", failed=True)), (0, "garbage")])
def test_failures_raise_after_retries(out: tuple[int, str]) -> None:
    fake = Fake([out] * 3)
    with pytest.raises(AdapterError):
        adapter(fake).complete([Message(role="user", content="q")], None)
    assert len(fake.calls) == 3


def test_spec_without_effort_uses_the_config_default() -> None:
    a = adapter_from_spec("codex:gpt-5.6-luna")
    assert isinstance(a, CodexAdapter) and a.name == "codex:gpt-5.6-luna"
    fake = Fake([(0, events("ok"))])
    CodexAdapter("gpt-5.6-luna", runner=fake).complete([Message(role="user", content="q")], None)
    assert not any("model_reasoning_effort" in x for x in fake.calls[0][0])


def test_usage_limit_fails_at_once_and_is_not_retried_or_repeated() -> None:
    """2026-12-10: the plan's usage limit was hit mid-run; every later item was retried with backoff and failed."""
    limit = json.dumps({"type": "error", "message": "You\u2019ve hit your usage limit. Try again at Dec 21st."})
    fake = Fake([(1, limit + "\n")] * 4)
    slept: list[float] = []
    a = CodexAdapter("gpt-5.6-luna@low", runner=fake, sleep=slept.append)
    for _ in range(2):
        with pytest.raises(AdapterError, match="usage limit"):
            a.complete([Message(role="user", content="q")], None)
    assert len(fake.calls) == 1 and slept == []
