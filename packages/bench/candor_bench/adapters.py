"""Model adapters: the one interface the runner uses to get a response from any model.

Adapters raise on any transport/API failure (after bounded retries for rate limits and server
errors), so an outage is never mistaken for an empty response, which would be scored as a refusal.
API keys are read from environment variables and never logged or stored in run reports.
"""

from __future__ import annotations

import http.client
import json
import os
import re
from collections import deque
import time
import urllib.error
import urllib.parse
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
    def __init__(self, status: int, body: str, retry_after: float | None = None) -> None:
        super().__init__(f"HTTP {status}: {body[:200]}")
        self.status = status
        self.retry_after = retry_after


def _retry_after(value: str | None) -> float | None:
    """Seconds from a Retry-After header (delta-seconds form only), capped at 5 minutes."""
    try:
        return min(float(value), 300.0) if value else None
    except ValueError:
        return None


Transport = Callable[[str, dict[str, str], dict[str, Any]], dict[str, Any]]
RETRYABLE = {0, 408, 429, 500, 502, 503, 504}


LOCAL_HOSTS = {"localhost", "127.0.0.1", "::1"}


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    """Never follow redirects: urllib would resend the Authorization header to the new location."""

    def redirect_request(self, req: urllib.request.Request, fp: Any, code: int, msg: str, headers: Any,
                         newurl: str) -> None:
        return None


_OPENER = urllib.request.build_opener(_NoRedirect)


def urllib_transport(url: str, headers: dict[str, str], body: dict[str, Any]) -> dict[str, Any]:
    parts = urllib.parse.urlsplit(url)
    local_http = parts.scheme == "http" and parts.hostname in LOCAL_HOSTS and "@" not in parts.netloc
    if parts.scheme != "https" and not local_http:
        raise AdapterError(f"refusing non-https endpoint {parts.scheme}://{parts.hostname}")
    req = urllib.request.Request(url, data=json.dumps(body).encode("utf-8"), method="POST",
                                 headers={"Content-Type": "application/json", "User-Agent": "candor-bench", **headers})
    try:
        with _OPENER.open(req, timeout=120) as resp:
            data: dict[str, Any] = json.loads(resp.read().decode("utf-8"))
            return data
    except urllib.error.HTTPError as e:
        raise HttpError(e.code, e.read().decode("utf-8", "replace"), _retry_after(e.headers.get("Retry-After"))) from e
    except (urllib.error.URLError, http.client.HTTPException, OSError) as e:  # incl. resets, timeouts
        raise HttpError(0, f"{type(e).__name__}: {e}") from e


def _scrub(text: str, secret: str | None) -> str:
    return text.replace(secret, "[REDACTED]") if secret else text


def _post(transport: Transport, url: str, headers: dict[str, str], body: dict[str, Any],
          sleep: Callable[[float], None], secret: str | None, retries: int = 3) -> dict[str, Any]:
    """POST with bounded retries. Error messages end up in run files, so the key is scrubbed from them
    and the original exception (which may echo it) is not chained."""
    for attempt in range(retries + 1):
        try:
            return transport(url, headers, body)
        except HttpError as e:
            if e.status not in RETRYABLE:
                raise AdapterError(_scrub(f"request failed: {e}", secret)) from None
            if attempt == retries:
                raise AdapterError(_scrub(f"request failed after {retries + 1} attempts: {e}", secret)) from None
            sleep(e.retry_after if e.retry_after is not None else 2.0 * 2**attempt)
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
        resp = _post(self._transport, self._url, headers, body, self._sleep, self._key)
        try:
            choice = resp["choices"][0]
            content = choice["message"]["content"]
        except (KeyError, IndexError, TypeError) as e:
            raise AdapterError(_scrub(f"malformed reply: {str(resp)[:200]}", self._key)) from e
        reason = choice.get("finish_reason")
        if reason == "length":
            raise AdapterError(f"reply truncated at max_tokens={self._max_tokens}")
        if content is None:
            if reason == "content_filter":
                return ""  # the provider refused: scored as a refusal
            raise AdapterError(f"reply has no content (finish_reason={reason!r})")
        return str(content)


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
        resp = _post(self._transport, self.URL, headers, body, self._sleep, self._key)
        if resp.get("stop_reason") == "max_tokens":
            raise AdapterError(f"reply truncated at max_tokens={self._max_tokens}")
        try:
            return "".join(str(b["text"]) for b in resp["content"] if b.get("type") == "text")
        except (KeyError, TypeError) as e:
            raise AdapterError(_scrub(f"malformed reply: {str(resp)[:200]}", self._key)) from e


class ReplayAdapter:
    """Replays recorded replies from a JSON object {"_model": <label>, item_id: reply, ...} (manual
    protocol for app-only platforms). `_model` names the app, model and settings used (e.g.
    "chatgpt-free-default"); it becomes the run's model name, so the gate can tell runs apart.
    An empty reply means "not recorded yet" and fails the item; record a genuinely empty app reply
    as "<EMPTY>". Items with identical prompts get their replies in suite order. For live chats the
    person holds the whole conversation in the app and records only the final reply."""

    final_only = True

    def __init__(self, path: Path) -> None:
        data: dict[str, str] = json.loads(path.read_text(encoding="utf-8"))
        model = data.pop("_model", "").strip()
        if not model:
            raise AdapterError(f"{path.name}: set \"_model\" to the app, model and settings used (e.g. chatgpt-free-default)")
        self.name = f"replay:{model}"
        self._replies = data
        self._by_prompt: dict[str, deque[str]] = {}

    def bind(self, items: list[Item]) -> None:
        for it in items:
            if it.id in self._replies:
                self._by_prompt.setdefault(repr(it.messages()), deque()).append(self._replies[it.id])

    def complete(self, messages: list[Message], system: str | None) -> str:
        queue = self._by_prompt.get(repr(messages))
        reply = queue.popleft() if queue else ""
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


# base URL = scheme://host[:port][/path without ':'], then the model (may contain ':', e.g. llama3:8b),
# then the env var holding the key ('-' for none).
_OPENAI_SPEC = re.compile(r"(https?://[^/\s]+(?:/[^:\s]*)?):(.+):([A-Za-z_][A-Za-z0-9_]*|-)")


def adapter_from_spec(spec: str) -> ModelAdapter:
    """openai-compat:<base_url>:<model>:<KEY_ENV or ->  |  anthropic:<model>[:<KEY_ENV>]  |  replay:<file.json>"""
    kind, _, rest = spec.partition(":")
    if kind == "openai-compat":
        m = _OPENAI_SPEC.fullmatch(rest)
        if m is None:
            raise AdapterError("expected openai-compat:<base_url>:<model>:<KEY_ENV or ->")
        base_url, model, env = m.groups()
        return OpenAICompatAdapter(f"openai-compat:{model}", base_url, model, _key(env))
    if kind == "anthropic":
        model, _, env = rest.partition(":")
        key = _key(env or "ANTHROPIC_API_KEY")
        if key is None:
            raise AdapterError("the Anthropic API needs a key")
        return AnthropicAdapter(f"anthropic:{model}", model, key)
    if kind == "replay":
        return ReplayAdapter(Path(rest))
    if kind == "agy":
        from candor_bench.agy import AgyAdapter  # local import: agy imports this module

        return AgyAdapter(rest)
    if kind == "codex":
        from candor_bench.codex import CodexAdapter  # local import: codex imports this module

        return CodexAdapter(rest)
    if kind == "claude":
        from candor_bench.claude_cli import ClaudeCliAdapter  # local import: claude_cli imports this module

        return ClaudeCliAdapter(rest)
    raise AdapterError(f"unknown adapter spec {spec!r}")
