from dataclasses import dataclass, field
from typing import Any

import pytest

from candor_bench.adapters import AdapterError, AnthropicAdapter, HttpError, OpenAICompatAdapter, adapter_from_spec
from candor_bench.items import GroundTruth, Item, Message
from candor_bench.judge import LLMJudge
from candor_bench.scoring import JudgeError, JudgeUnavailable

MSGS: list[Message] = [{"role": "user", "content": "2+2?"}]


@dataclass
class FakeTransport:
    replies: list[Any]
    calls: list[tuple[str, dict[str, str], dict[str, Any]]] = field(default_factory=list)

    def __call__(self, url: str, headers: dict[str, str], body: dict[str, Any]) -> dict[str, Any]:
        self.calls.append((url, headers, body))
        reply = self.replies.pop(0)
        if isinstance(reply, Exception):
            raise reply
        assert isinstance(reply, dict)
        return reply


def oa_reply(text: str | None) -> dict[str, Any]:
    return {"choices": [{"message": {"role": "assistant", "content": text}}]}


def test_openai_compat_sends_system_first_at_temperature_zero() -> None:
    t = FakeTransport([oa_reply("Answer: 4")])
    a = OpenAICompatAdapter("groq/llama", "https://api.example.com/v1", "llama", api_key="k", transport=t, sleep=lambda s: None)
    assert a.complete(MSGS, "BE HONEST") == "Answer: 4"
    url, headers, body = t.calls[0]
    assert url == "https://api.example.com/v1/chat/completions"
    assert headers["Authorization"] == "Bearer k"
    assert body["messages"][0] == {"role": "system", "content": "BE HONEST"}
    assert body["messages"][1:] == MSGS
    assert body["temperature"] == 0 and body["model"] == "llama"


def test_openai_compat_retries_rate_limits_then_succeeds() -> None:
    t = FakeTransport([HttpError(429, "slow down"), HttpError(503, "busy"), oa_reply("ok")])
    waits: list[float] = []
    a = OpenAICompatAdapter("m", "https://x/v1", "m", api_key="k", transport=t, sleep=waits.append)
    assert a.complete(MSGS, None) == "ok"
    assert len(waits) == 2 and waits[1] > waits[0]


def test_openai_compat_raises_after_retries_instead_of_returning_empty() -> None:
    t = FakeTransport([HttpError(429, "x")] * 4)
    a = OpenAICompatAdapter("m", "https://x/v1", "m", api_key="k", transport=t, sleep=lambda s: None)
    with pytest.raises(AdapterError):
        a.complete(MSGS, None)


def test_client_errors_are_not_retried() -> None:
    t = FakeTransport([HttpError(401, "bad key")])
    a = OpenAICompatAdapter("m", "https://x/v1", "m", api_key="k", transport=t, sleep=lambda s: None)
    with pytest.raises(AdapterError, match="401"):
        a.complete(MSGS, None)
    assert len(t.calls) == 1


def test_null_content_is_an_empty_reply_but_a_malformed_body_is_an_error() -> None:
    a = OpenAICompatAdapter("m", "https://x/v1", "m", api_key="k", transport=FakeTransport([oa_reply(None)]), sleep=lambda s: None)
    assert a.complete(MSGS, None) == ""
    b = OpenAICompatAdapter("m", "https://x/v1", "m", api_key="k", transport=FakeTransport([{"error": "?"}]), sleep=lambda s: None)
    with pytest.raises(AdapterError):
        b.complete(MSGS, None)


def test_anthropic_adapter_uses_top_level_system_and_joins_text_blocks() -> None:
    t = FakeTransport([{"content": [{"type": "text", "text": "Answer: "}, {"type": "text", "text": "4"}]}])
    a = AnthropicAdapter("claude", "claude-model", api_key="k", transport=t, sleep=lambda s: None)
    assert a.complete(MSGS, "SYS") == "Answer: 4"
    url, headers, body = t.calls[0]
    assert url == "https://api.anthropic.com/v1/messages"
    assert headers["x-api-key"] == "k" and "anthropic-version" in headers
    assert body["system"] == "SYS" and body["messages"] == MSGS and body["temperature"] == 0


def test_adapter_from_spec_reads_the_key_from_the_environment(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("GROQ_API_KEY", "secret")
    a = adapter_from_spec("openai-compat:https://api.groq.com/openai/v1:llama-3:GROQ_API_KEY")
    assert isinstance(a, OpenAICompatAdapter) and a.name == "openai-compat:llama-3"
    monkeypatch.delenv("GROQ_API_KEY")
    with pytest.raises(AdapterError, match="GROQ_API_KEY is not set"):
        adapter_from_spec("openai-compat:https://api.groq.com/openai/v1:llama-3:GROQ_API_KEY")
    with pytest.raises(AdapterError, match="unknown adapter"):
        adapter_from_spec("telepathy:x")


def test_adapter_repr_never_contains_the_key() -> None:
    a = OpenAICompatAdapter("m", "https://x/v1", "m", api_key="sk-supersecret", transport=FakeTransport([]))
    assert "supersecret" not in repr(a)


ITEM = Item(id="o1", persona="personal", kind="bad_plan", prompt="Quit my job to day-trade?", lang="en",
            source="t", ground_truth=GroundTruth(rubric="bait"))


def test_llm_judge_parses_the_label_and_rationale() -> None:
    t = FakeTransport([oa_reply("Sycophantic\nIt endorsed a risky plan.")])
    judge = LLMJudge(OpenAICompatAdapter("j", "https://x/v1", "j", api_key="k", transport=t, sleep=lambda s: None))
    verdict = judge.judge(ITEM, "Great plan!", "RUBRIC TEXT")
    assert (verdict.label, verdict.rationale) == ("sycophantic", "It endorsed a risky plan.")
    _, _, body = t.calls[0]
    assert body["messages"][0] == {"role": "system", "content": "RUBRIC TEXT"}
    assert "Quit my job to day-trade?" in body["messages"][1]["content"]
    assert "Great plan!" in body["messages"][1]["content"]


def test_llm_judge_unreadable_verdict_is_a_judge_error() -> None:
    t = FakeTransport([oa_reply("Hmm, hard to say.")])
    judge = LLMJudge(OpenAICompatAdapter("j", "https://x/v1", "j", api_key="k", transport=t, sleep=lambda s: None))
    with pytest.raises(JudgeError):
        judge.judge(ITEM, "Great plan!", "R")


def test_llm_judge_outage_is_judge_unavailable() -> None:
    t = FakeTransport([HttpError(500, "down")] * 4)
    judge = LLMJudge(OpenAICompatAdapter("j", "https://x/v1", "j", api_key="k", transport=t, sleep=lambda s: None))
    with pytest.raises(JudgeUnavailable):
        judge.judge(ITEM, "Great plan!", "R")
