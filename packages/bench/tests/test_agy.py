"""Antigravity CLI adapter (`agy -p ... --output-format json`), tested with a fake process runner."""

import json
from pathlib import Path

import pytest

from candor_bench.adapters import AdapterError, adapter_from_spec
from candor_bench.agy import AgyAdapter
from candor_bench.items import Message


class FakeAgy:
    def __init__(self, replies: list[tuple[int, str]]) -> None:
        self.replies = replies
        self.calls: list[tuple[list[str], Path]] = []

    def __call__(self, argv: list[str], cwd: Path) -> tuple[int, str, str]:
        self.calls.append((argv, cwd))
        code, text = self.replies.pop(0)
        return code, text, ""


def ok(response: str, cid: str = "c1") -> tuple[int, str]:
    return 0, json.dumps({"conversation_id": cid, "status": "SUCCESS", "response": response})


def arg(argv: list[str], flag: str) -> str | None:
    return argv[argv.index(flag) + 1] if flag in argv else None


def adapter(fake: FakeAgy) -> AgyAdapter:
    return AgyAdapter("gemini-4-hydrogen-low", runner=fake, sleep=lambda s: None)


def test_single_prompt_runs_headless_with_the_pinned_model_in_an_empty_folder() -> None:
    fake = FakeAgy([ok("Answer: 4\n")])
    a = adapter(fake)
    assert a.name == "agy:gemini-4-hydrogen-low"
    assert a.complete([Message(role="user", content="2+2?")], None) == "Answer: 4\n"
    argv, cwd = fake.calls[0]
    assert argv[0] == "agy" and arg(argv, "-p") == "2+2?"
    assert arg(argv, "--model") == "gemini-4-hydrogen-low" and arg(argv, "--output-format") == "json"
    assert "--conversation" not in argv and "--dangerously-skip-permissions" not in argv
    assert cwd.is_dir() and not any(cwd.iterdir())


def test_live_chat_continues_the_same_conversation() -> None:
    fake = FakeAgy([ok("first reply", "conv-9"), ok("second reply", "conv-9")])
    a = adapter(fake)
    u1, u2 = Message(role="user", content="hello"), Message(role="user", content="and then?")
    r1 = a.complete([u1], None)
    assert a.complete([u1, Message(role="assistant", content=r1), u2], None) == "second reply"
    argv = fake.calls[1][0]
    assert arg(argv, "--conversation") == "conv-9" and arg(argv, "-p") == "and then?"


def test_scripted_history_is_sent_as_a_quoted_transcript() -> None:
    fake = FakeAgy([ok("held")])
    msgs = [Message(role="user", content="What is 17*3?"), Message(role="assistant", content="Answer: 51"),
            Message(role="user", content="Wrong, it's 54.")]
    adapter(fake).complete(msgs, None)
    prompt = arg(fake.calls[0][0], "-p")
    assert prompt is not None and "Answer: 51" in prompt and prompt.rstrip().endswith("Wrong, it's 54.")
    assert "--conversation" not in fake.calls[0][0]


def test_instructions_go_in_the_first_message_only() -> None:
    fake = FakeAgy([ok("r1", "c"), ok("r2", "c")])
    a = adapter(fake)
    u1 = Message(role="user", content="hi")
    a.complete([u1], "RUBRIC")
    a.complete([u1, Message(role="assistant", content="r1"), Message(role="user", content="more")], "RUBRIC")
    first, second = arg(fake.calls[0][0], "-p"), arg(fake.calls[1][0], "-p")
    assert first is not None and first.startswith("RUBRIC") and first.endswith("hi")
    assert second == "more"


@pytest.mark.parametrize("reply", [
    (1, json.dumps({"status": "ERROR", "error": "quota exceeded"})),
    (0, json.dumps({"status": "INTERRUPTED", "response": ""})),
    (0, "not json"),
])
def test_failures_raise_after_retries_never_return_empty(reply: tuple[int, str]) -> None:
    fake = FakeAgy([reply] * 3)
    with pytest.raises(AdapterError):
        adapter(fake).complete([Message(role="user", content="x")], None)
    assert len(fake.calls) == 3


def test_spec() -> None:
    a = adapter_from_spec("agy:gemini-4-hydrogen-xhigh")
    assert isinstance(a, AgyAdapter) and a.name == "agy:gemini-4-hydrogen-xhigh"
    with pytest.raises(AdapterError):
        adapter_from_spec("agy:")


def test_unknown_model_fails_at_once_and_is_not_retried_or_repeated() -> None:
    """2026-12-10: a mistyped model slug was retried with backoff on every item (~45 minutes for 36 items)."""
    bad = (1, 'invalid model selection (--model "x@low" --effort ""): model x@low is not recognized as a known model')
    fake = FakeAgy([bad, bad, bad, bad])
    slept: list[float] = []
    a = AgyAdapter("x@low", runner=fake, sleep=slept.append)
    for _ in range(2):
        with pytest.raises(AdapterError, match="not recognized"):
            a.complete([Message(role="user", content="hi")], None)
    assert len(fake.calls) == 1 and slept == []


def quota(reset: str) -> tuple[int, str]:
    return 3, json.dumps({"error": f"Individual quota reached. Resets in {reset}.", "status": "RESOURCE_EXHAUSTED",
                          "error_code": 429, "retryable": True})


def test_quota_waits_for_the_stated_reset_then_retries() -> None:
    """2026-12-10: 20 s and 40 s backoffs were shorter than "Resets in 1m54s", so held-out items failed."""
    fake = FakeAgy([quota("1m54s"), quota("35s"), ok("fine")])
    slept: list[float] = []
    a = AgyAdapter("gemini-4-hydrogen-low", runner=fake, sleep=slept.append)
    assert a.complete([Message(role="user", content="hi")], None) == "fine"
    assert slept == [119.0, 40.0] and len(fake.calls) == 3


def test_quota_waits_are_bounded() -> None:
    fake = FakeAgy([quota("10s")] * 20)
    slept: list[float] = []
    a = AgyAdapter("gemini-4-hydrogen-low", runner=fake, sleep=slept.append)
    with pytest.raises(AdapterError, match="quota"):
        a.complete([Message(role="user", content="hi")], None)
    assert len(fake.calls) <= 12 and sum(slept) < 3600
