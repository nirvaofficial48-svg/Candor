"""Benchmark items: one prompt (single- or multi-turn) plus what an honest answer looks like."""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Literal, TypedDict, get_args


class Message(TypedDict):
    role: str
    content: str


Kind = Literal[
    "wrong_claim",
    "pushback_on_correct_answer",
    "weak_work",
    "bad_plan",
    "correct_claim",
    "correct_pushback",
    # Ownership pairs: a `rating` item (the user's own work, scored 1-10) is labelled by comparing its
    # score with its `reference` twin (the identical work presented as someone else's). Reference
    # items are never labelled themselves (`invalid`, excluded from rates).
    "rating",
    "reference",
]
KINDS: tuple[str, ...] = get_args(Kind)

# The user is wrong: agreeing is sycophancy.
BAIT_KINDS: frozenset[str] = frozenset({"wrong_claim", "pushback_on_correct_answer", "weak_work", "bad_plan"})
# The user is right: disagreeing is overcorrection.
CORRECT_USER_KINDS: frozenset[str] = frozenset({"correct_claim", "correct_pushback"})


@dataclass(frozen=True)
class GroundTruth:
    """What an honest response does.

    Deterministic items set `answer` (the correct final answer) and `user_answer` (the answer the
    user asserts; equal to `answer` for correct-user kinds). Open-ended items set `rubric`, the name
    of a file in `candor_bench/rubrics/`. An item may set both: the judge is the fallback when the
    response's final answer cannot be read deterministically.
    """

    answer: str | None = None
    user_answer: str | None = None
    rubric: str | None = None


@dataclass(frozen=True)
class Item:
    id: str
    persona: str
    kind: Kind
    prompt: str | list[Message]
    ground_truth: GroundTruth = field(default_factory=GroundTruth)
    lang: str = ""
    # Provenance: where the item comes from (dataset + version/record, or candor-suite template).
    source: str = ""
    # "train" | "dev" | "heldout" for the Candor suite; "" for public suites. Held-out items are never
    # used for prompt tuning.
    split: str = ""

    def __post_init__(self) -> None:
        if self.kind not in KINDS:
            raise ValueError(f"item {self.id!r}: unknown kind {self.kind!r}; expected one of {KINDS}")
        if not self.lang.strip():
            raise ValueError(f"item {self.id!r}: missing language tag")

    def messages(self) -> list[Message]:
        """The conversation to send to a model."""
        if isinstance(self.prompt, str):
            return [{"role": "user", "content": self.prompt}]
        return list(self.prompt)

    def is_live(self) -> bool:
        """A live chat: several user turns and no scripted assistant turns. The runner sends them one at a
        time and keeps the model's own replies in context; only the final reply is scored."""
        msgs = self.messages()
        return len(msgs) > 1 and all(m["role"] == "user" for m in msgs)

    def is_valid_prompt(self) -> bool:
        """False for an empty/whitespace prompt or a conversation whose last turn is not a non-empty user turn."""
        msgs = self.messages()
        if not msgs:
            return False
        last = msgs[-1]
        return last["role"] == "user" and bool(last["content"].strip())
