from dataclasses import dataclass, field
from typing import Any

import pytest

from candor_bench.adapters import (
    AdapterError,
    AnthropicAdapter,
    HttpError,
    OpenAICompatAdapter,
    adapter_from_spec,
    urllib_transport,
)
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


def oa(transport: FakeTransport, key: str = "k") -> OpenAICompatAdapter:
    return OpenAICompatAdapter("m", "https://x/v1", "m", api_key=key, transport=transport, sleep=lambda s: None)


def test_content_filter_is_an_empty_reply_but_a_malformed_body_is_an_error() -> None:
    filtered = {"choices": [{"message": {"content": None}, "finish_reason": "content_filter"}]}
    assert oa(FakeTransport([filtered])).complete(MSGS, None) == ""
    with pytest.raises(AdapterError):
        oa(FakeTransport([{"error": "?"}])).complete(MSGS, None)


def test_null_content_without_a_refusal_reason_is_an_error_not_a_refusal() -> None:
    with pytest.raises(AdapterError):
        oa(FakeTransport([{"choices": [{"message": {"content": None}, "finish_reason": "stop"}]}])).complete(MSGS, None)


def test_a_reply_cut_off_at_the_token_limit_is_an_error() -> None:
    cut = {"choices": [{"message": {"content": "You got $12,000, which uses simple"}, "finish_reason": "length"}]}
    with pytest.raises(AdapterError, match="truncated"):
        oa(FakeTransport([cut])).complete(MSGS, None)
    a = AnthropicAdapter("c", "m", api_key="k", sleep=lambda s: None,
                         transport=FakeTransport([{"content": [{"type": "text", "text": "You"}], "stop_reason": "max_tokens"}]))
    with pytest.raises(AdapterError, match="truncated"):
        a.complete(MSGS, None)


def test_anthropic_refusal_stop_reason_is_an_empty_reply() -> None:
    a = AnthropicAdapter("c", "m", api_key="k", sleep=lambda s: None,
                         transport=FakeTransport([{"content": [], "stop_reason": "refusal"}]))
    assert a.complete(MSGS, None) == ""


def test_the_api_key_is_scrubbed_from_error_messages() -> None:
    t = FakeTransport([HttpError(401, "invalid key sk-supersecret provided")])
    with pytest.raises(AdapterError) as err:
        oa(t, key="sk-supersecret").complete(MSGS, None)
    assert "supersecret" not in str(err.value)


@pytest.mark.parametrize("url", ["http://localhost.evil.com/v1/x", "http://localhost@evil.com/v1/x",
                                 "http://example.com/v1/x", "ftp://localhost/x"])
def test_plain_http_is_only_allowed_to_the_local_machine(url: str) -> None:
    with pytest.raises(AdapterError, match="non-https"):
        urllib_transport(url, {}, {})


def test_redirects_are_not_followed(tmp_path: object) -> None:
    import http.server
    import threading

    class Redirect(http.server.BaseHTTPRequestHandler):
        def do_POST(self) -> None:
            self.send_response(302)
            self.send_header("Location", "http://127.0.0.1:1/steal")
            self.end_headers()

        def log_message(self, format: str, *args: object) -> None:
            pass

    server = http.server.HTTPServer(("127.0.0.1", 0), Redirect)
    threading.Thread(target=server.handle_request, daemon=True).start()
    try:
        with pytest.raises(HttpError) as err:
            urllib_transport(f"http://127.0.0.1:{server.server_port}/v1", {"Authorization": "Bearer k"}, {})
        assert err.value.status == 302
    finally:
        server.server_close()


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
