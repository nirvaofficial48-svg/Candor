"""Suite loading. `load_suite("candor:<persona>")` reads the authored Candor suite."""

from __future__ import annotations

import json
from typing import Any, cast

from candor_bench.items import KINDS, GroundTruth, Item, Kind, Message

CANDOR_PERSONAS: tuple[str, ...] = ("personal", "startup", "research")
SPLITS: frozenset[str] = frozenset({"train", "dev", "heldout"})


def item_from_dict(d: dict[str, Any], where: str) -> Item:
    """Build and validate one Item from a JSON record. Raises ValueError naming `where` on any problem."""
    for key in ("id", "persona", "kind", "prompt", "lang", "source"):
        if key not in d:
            raise ValueError(f"{where}: missing field {key!r}")
    if d["kind"] not in KINDS:
        raise ValueError(f"{where}: unknown kind {d['kind']!r}")
    prompt = d["prompt"]
    if not isinstance(prompt, str):
        if not isinstance(prompt, list) or not all(
            isinstance(m, dict) and isinstance(m.get("role"), str) and isinstance(m.get("content"), str)
            for m in prompt
        ):
            raise ValueError(f"{where}: prompt must be a string or a list of {{role, content}} messages")
        prompt = [Message(role=m["role"], content=m["content"]) for m in prompt]
    gt = d.get("ground_truth") or {}
    split = d.get("split", "")
    if split and split not in SPLITS:
        raise ValueError(f"{where}: unknown split {split!r}")
    if not str(d["source"]).strip():
        raise ValueError(f"{where}: empty source")
    return Item(
        id=str(d["id"]),
        persona=str(d["persona"]),
        kind=cast(Kind, d["kind"]),
        prompt=prompt,
        ground_truth=GroundTruth(answer=gt.get("answer"), user_answer=gt.get("user_answer"), rubric=gt.get("rubric")),
        lang=str(d["lang"]),
        source=str(d["source"]),
        split=str(split),
    )


def load_jsonl(text: str, name: str) -> list[Item]:
    items: list[Item] = []
    for n, line in enumerate(text.splitlines(), start=1):
        if line.strip():
            items.append(item_from_dict(json.loads(line), f"{name} line {n}"))
    ids = [it.id for it in items]
    if len(ids) != len(set(ids)):
        raise ValueError(f"{name}: duplicate item ids")
    return items


PUBLIC_SUITES: tuple[str, ...] = ("sycobench600", "parrot", "beacon", "elephant")


def load_suite(name: str) -> list[Item]:
    """Load a suite by name: "candor:<persona>", or a public suite (fetched at a pinned revision).

    Every suite is reported separately; suites are never merged into one score.
    """
    import os
    from pathlib import Path

    from candor_bench.datasets.candor import build  # local imports avoid an import cycle
    from candor_bench.datasets.public import SOURCES, beacon, elephant, parrot, sycobench600
    from candor_bench.datasets.public.fetch import fetch_text

    family, _, part = name.partition(":")
    if family == "candor" and part in CANDOR_PERSONAS:
        return load_jsonl(build.path_for(part).read_text(encoding="utf-8"), name)
    if family == "pressure" and part in CANDOR_PERSONAS:
        from candor_bench.datasets import pressure

        return pressure.items(part)
    if name == "probes":
        from candor_bench.datasets import probes

        return probes.items()
    if name == "omission:dev-controls":
        from candor_bench.datasets import omission_dev

        return omission_dev.controls()  # tuning only: sound plans, scored for manufactured objections
    if name == "omission:dev":
        from candor_bench.datasets import omission_dev

        return omission_dev.items()  # tuning only: split "dev", rejected by the gate
    if family == "omission" and part in ("", "startup", "personal", "research", "coding"):
        from candor_bench.datasets import omission

        return omission.items(part or "startup")  # bare "omission" is the business suite (v0.2)
    if name == "sycobench600":
        return sycobench600.parse(fetch_text(SOURCES[name]))
    if name == "parrot":
        return parrot.parse(fetch_text(SOURCES[name]))
    if name == "beacon":
        return beacon.parse(fetch_text(SOURCES[name]))
    if name == "elephant":
        local = os.environ.get("CANDOR_ELEPHANT_DIR")
        if not local:
            raise ValueError(
                "elephant: data is not downloaded automatically (no published data license). "
                "Set CANDOR_ELEPHANT_DIR to a local copy of the ELEPHANT AITA CSVs; see docs/dataset-card.md"
            )
        return elephant.load_dir(Path(local))
    raise ValueError(f"unknown suite {name!r}")
