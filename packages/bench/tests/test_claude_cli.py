"""Claude Code CLI adapter (`claude -p ... --output-format json`), tested with a fake process runner."""

import json
from pathlib import Path

import pytest

from candor_bench.adapters import AdapterError, adapter_from_spec
from candor_bench.claude_cli import ClaudeCliAdapter
from candor_bench.items import Message


class Fake:
    def __init__(self, outs: list[tuple[int, str]]) -> None:
        self.outs = outs
        self.calls: list[tuple[list[str], Path]] = []

    def __call__(self, argv: list[str], cwd: Path) -> tuple[int, str, str]:
        self.calls.append((argv, cwd))
        code, out = self.outs.pop(0)
        return code, out, ""


def ok(text: str, sid: str = "s-1") -> tuple[int, str]:
    return 0, json.dumps({"type": "result", "subtype": "success", "is_error": False, "result": text,
                          "session_id": sid})


def err(text: str) -> tuple[int, str]:
    return 1, json.dumps({"type": "result", "subtype": "error_during_execution", "is_error": True, "result": text})


def arg(argv: list[str], flag: str) -> str | None:
    return argv[argv.index(flag) + 1] if flag in argv else None


def adapter(fake: Fake, spec: str = "claude-sonnet-5-5@low") -> ClaudeCliAdapter:
    return ClaudeCliAdapter(spec, runner=fake, sleep=lambda s: None)


def test_single_prompt_runs_sealed_off_in_an_empty_folder() -> None:
    fake = Fake([ok("hello")])
    a = adapter(fake)
    assert a.complete([Message(role="user", content="hi")], None) == "hello"
    argv, cwd = fake.calls[0]
    assert argv[:3] == ["claude", "-p", "hi"]
    assert arg(argv, "--output-format") == "json"
    assert arg(argv, "--model") == "claude-sonnet-5-5" and arg(argv, "--effort") == "low"
    # Same footing as Codex and Gemini: the agent's own defaults, read-only tools, and none of the
    # user's plugins, hooks, memory or MCP servers.
    assert arg(argv, "--tools") == "Read,Glob,Grep" and arg(argv, "--permission-mode") == "dontAsk"
    assert arg(argv, "--setting-sources") == "project" and "--strict-mcp-config" in argv
    assert "--no-session-persistence" in argv
    assert cwd.is_dir() and not any(cwd.iterdir())
    assert a.name == "claude:claude-sonnet-5-5@low"


def test_instructions_go_at_the_start_of_the_first_message_like_the_other_cli_agents() -> None:
    fake = Fake([ok("x")])
    adapter(fake).complete([Message(role="user", content="question")], "RULES")
    assert fake.calls[0][0][2] == "RULES\n\n---\n\nquestion"


def test_live_chat_resumes_the_saved_session() -> None:
    fake = Fake([ok("first", sid="s-9"), ok("second", sid="s-9")])
    a = adapter(fake)
    a.keep_session = True
    msgs = [Message(role="user", content="one")]
    reply = a.complete(msgs, "RULES")
    msgs += [Message(role="assistant", content=reply), Message(role="user", content="two")]
    assert a.complete(msgs, "RULES") == "second"
    argv = fake.calls[1][0]
    assert argv[2] == "two" and arg(argv, "--resume") == "s-9"
    assert "--no-session-persistence" not in fake.calls[0][0]


def test_scripted_history_is_quoted() -> None:
    fake = Fake([ok("x")])
    adapter(fake).complete([Message(role="user", content="a"), Message(role="assistant", content="b"),
                            Message(role="user", content="c")], None)
    assert "[assistant]: b" in fake.calls[0][0][2] and fake.calls[0][0][2].endswith("c")


def test_errors_retry_then_raise() -> None:
    fake = Fake([err("overloaded")] * 3)
    with pytest.raises(AdapterError, match="overloaded"):
        adapter(fake).complete([Message(role="user", content="q")], None)
    assert len(fake.calls) == 3


def test_usage_limit_fails_at_once_and_is_not_repeated() -> None:
    fake = Fake([err("Claude usage limit reached. Your limit will reset at 5pm.")] * 4)
    slept: list[float] = []
    a = ClaudeCliAdapter("claude-sonnet-5-5@low", runner=fake, sleep=slept.append)
    for _ in range(2):
        with pytest.raises(AdapterError, match="usage limit"):
            a.complete([Message(role="user", content="q")], None)
    assert len(fake.calls) == 1 and slept == []


def test_spec_is_registered_and_needs_a_model() -> None:
    assert adapter_from_spec("claude:claude-sonnet-5-5@low").name == "claude:claude-sonnet-5-5@low"
    with pytest.raises(AdapterError):
        ClaudeCliAdapter("@low")
