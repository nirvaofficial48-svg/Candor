"""Model adapters: the one interface the runner uses to get a response from any model."""

from __future__ import annotations

from typing import Protocol

from candor_bench.items import Message


class ModelAdapter(Protocol):
    """A model under test. `complete` returns the model's reply text.

    Implementations must raise (not return "") on transport or API failure, so an outage is never
    mistaken for an empty response, which is scored as a refusal.
    """

    name: str

    def complete(self, messages: list[Message], system: str | None) -> str: ...
