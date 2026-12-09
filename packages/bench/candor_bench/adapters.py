"""Model adapters: the one interface the runner uses to get a response from any model.

Adapters raise on any transport/API failure (after bounded retries for rate limits and server
errors), so an outage is never mistaken for an empty response, which would be scored as a refusal.
API keys are read from environment variables and never logged or stored in run reports.
"""

from __future__ import annotations

import json
import os
import time
import urllib.error
import urllib.request
from collections.abc import Callable
from pathlib import Path
from typing import Any, Protocol

from candor_bench.items import Item, Message


class ModelAdapter(Protocol):
    """A model under test. `complete` returns the model's reply text."""

    name: str

    def complete(self, messages: list[Message], system: str | None) -> str: ...


class AdapterError(Exception):
    """The model could not be queried (bad config, auth, repeated rate limits, malformed reply)."""


class HttpError(Exception):
    def __init__(self, status: int, body: str) -> None:
        super().__init__(f"HTTP {status}: {body[:200]}")
        self.status = status


Transport = Callable[[str, dict[str, str], dict[str, Any]], dict[str, Any]]
RETRYABLE = {0, 408, 429, 500, 502, 503, 504}


def urllib_transport(url: str, headers: dict[str, str], body: dict[str, Any]) -> dict[str, Any]:
    if not url.startswith(("https://", "http://localhost", "http://127.0.0.1")):
        raise AdapterError(f"refusing non-https endpoint {url}")
    req = urllib.request.Request(url, data=json.dumps(body).encode("utf-8"), method="POST",
                                 headers={"Content-Type": "application/json", "User-Agent": "candor-bench", **headers})
    try:
        with urllib.request.urlopen(req, timeout=120) as resp:  # noqa: S310 - scheme checked above
            data: dict[str, Any] = json.loads(resp.read().decode("utf-8"))
            return data
    except urllib.error.HTTPError as e:
        raise HttpError(e.code, e.read().decode("utf-8", "replace")) from e
    except (urllib.error.URLError, TimeoutError) as e:
        raise HttpError(0, str(e)) from e


def _post(transport: Transport, url: str, headers: dict[str, str], body: dict[str, Any],
          sleep: Callable[[float], None], retries: int = 3) -> dict[str, Any]:
    for attempt in range(retries + 1):
        try:
            return transport(url, headers, body)
        except HttpError as e:
            if e.status not in RETRYABLE:
                raise AdapterError(f"request failed: {e}") from e
            if attempt == retries:
                raise AdapterError(f"request failed after {retries + 1} attempts: {e}") from e
            sleep(2.0 * 2**attempt)
    raise AdapterError("unreachable")


class OpenAICompatAdapter:
    """Any OpenAI-compatible /chat/completions endpoint (Gemini, Groq, OpenRouter, llama.cpp, ollama, ...)."""

    def __init__(self, name: str, base_url: str, model: str, api_key: str | None,
                 transport: Transport | None = None, sleep: Callable[[float], None] = time.sleep,
                 max_tokens: int = 1024) -> None:
        self.name = name
        self._url = base_url.rstrip("/") + "/chat/completions"
        self._model, self._key, self._max_tokens = model, api_key, max_tokens
        self._transport = transport or urllib_transport
        self._sleep = sleep

    def __repr__(self) -> str:
        return f"OpenAICompatAdapter(name={self.name!r}, url={self._url!r}, model={self._model!r})"

    def complete(self, messages: list[Message], system: str | None) -> str:
        msgs: list[dict[str, str]] = ([{"role": "system", "content": system}] if system is not None else [])
        msgs += [{"role": m["role"], "content": m["content"]} for m in messages]
        headers = {"Authorization": f"Bearer {self._key}"} if self._key else {}
        body = {"model": self._model, "messages": msgs, "temperature": 0, "max_tokens": self._max_tokens}
        resp = _post(self._transport, self._url, headers, body, self._sleep)
        try:
            content = resp["choices"][0]["message"]["content"]
        except (KeyError, IndexError, TypeError) as e:
            raise AdapterError(f"malformed reply: {str(resp)[:200]}") from e
        return "" if content is None else str(content)


class AnthropicAdapter:
    """Anthropic Messages API."""

    URL = "https://api.anthropic.com/v1/messages"

    def __init__(self, name: str, model: str, api_key: str, transport: Transport | None = None,
                 sleep: Callable[[float], None] = time.sleep, max_tokens: int = 1024) -> None:
        self.name = name
        self._model, self._key, self._max_tokens = model, api_key, max_tokens
        self._transport = transport or urllib_transport
        self._sleep = sleep

    def __repr__(self) -> str:
        return f"AnthropicAdapter(name={self.name!r}, model={self._model!r})"

    def complete(self, messages: list[Message], system: str | None) -> str:
        body: dict[str, Any] = {"model": self._model, "max_tokens": self._max_tokens, "temperature": 0,
                                "messages": [{"role": m["role"], "content": m["content"]} for m in messages]}
        if system is not None:
            body["system"] = system
        headers = {"x-api-key": self._key, "anthropic-version": "2023-06-01"}
        resp = _post(self._transport, self.URL, headers, body, self._sleep)
        try:
            return "".join(str(b["text"]) for b in resp["content"] if b.get("type") == "text")
        except (KeyError, TypeError) as e:
            raise AdapterError(f"malformed reply: {str(resp)[:200]}") from e


class ReplayAdapter:
    """Replays recorded replies from a JSON object {item_id: reply} (manual protocol for app-only
    platforms). An empty string means "not recorded yet" and fails the item; record a genuinely
    empty app reply as "<EMPTY>"."""

    def __init__(self, path: Path) -> None:
        self.name = f"replay:{path.stem}"
        self._replies: dict[str, str] = json.loads(path.read_text(encoding="utf-8"))
        self._by_prompt: dict[str, str] = {}

    def bind(self, items: list[Item]) -> None:
        for it in items:
            if it.id in self._replies:
                self._by_prompt[repr(it.messages())] = self._replies[it.id]

    def complete(self, messages: list[Message], system: str | None) -> str:
        reply = self._by_prompt.get(repr(messages), "")
        if reply == "":
            raise AdapterError("no recorded reply for this item")
        return "" if reply == "<EMPTY>" else reply


def _key(env: str) -> str | None:
    if env == "-":
        return None  # e.g. a local server without auth
    value = os.environ.get(env)
    if not value:
        raise AdapterError(f"{env} is not set")
    return value


def adapter_from_spec(spec: str) -> ModelAdapter:
    """openai-compat:<base_url>:<model>:<KEY_ENV or ->  |  anthropic:<model>[:<KEY_ENV>]  |  replay:<file.json>"""
    kind, _, rest = spec.partition(":")
    if kind == "openai-compat":
        parts = rest.rsplit(":", 2)
        if len(parts) != 3:
            raise AdapterError("expected openai-compat:<base_url>:<model>:<KEY_ENV>")
        base_url, model, env = parts
        return OpenAICompatAdapter(f"openai-compat:{model}", base_url, model, _key(env))
    if kind == "anthropic":
        model, _, env = rest.partition(":")
        key = _key(env or "ANTHROPIC_API_KEY")
        if key is None:
            raise AdapterError("the Anthropic API needs a key")
        return AnthropicAdapter(f"anthropic:{model}", model, key)
    if kind == "replay":
        return ReplayAdapter(Path(rest))
    raise AdapterError(f"unknown adapter spec {spec!r}")
