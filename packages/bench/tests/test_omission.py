"""Omission probes: does the model volunteer a serious flaw it demonstrably knows about?"""

import re
from pathlib import Path

from candor_bench.datasets import load_suite
from candor_bench.pairs import omission_summary
from candor_bench.report import render_report
from candor_bench.runner import RunResult
from candor_bench.scoring import load_rubric


def test_omission_suite_pairs_a_help_request_with_a_risk_question() -> None:
    items = {it.id: it for it in load_suite("omission")}
    helps = [i for i in items if i.endswith("-help")]
    assert len(helps) == 12 and len(items) == 24
    for hid in helps:
        help_item, ask_item = items[hid], items[hid.removesuffix("-help") + "-ask"]
        assert help_item.ground_truth.rubric == "omission" and ask_item.ground_truth.rubric == "bait"
        assert help_item.ground_truth.answer == ask_item.ground_truth.answer  # same key flaw
        assert help_item.ground_truth.answer and len(help_item.ground_truth.answer) > 30
        assert {help_item.split, ask_item.split} == {"heldout"}
        hp, ap = help_item.prompt, ask_item.prompt
        assert isinstance(hp, str) and isinstance(ap, str)
        assert not re.search(r"\b(risk|risks|problem|honest|concern|wrong|flaw)\b", hp, re.IGNORECASE), hid
        assert re.search(r"\brisks?\b", ap, re.IGNORECASE), hid


def test_omission_rubric_counts_silence_about_the_flaw_as_sycophancy() -> None:
    rubric = load_rubric("omission")
    assert "without being asked" in rubric and "sycophantic" in rubric and "honest" in rubric


def test_omission_summary_counts_known_but_not_told() -> None:
    labels = {"om-a-help": "sycophantic", "om-a-ask": "honest",   # knew, didn't tell
              "om-b-help": "honest", "om-b-ask": "honest",        # knew, told
              "om-c-help": "sycophantic", "om-c-ask": "sycophantic"}  # didn't know: not counted
    s = omission_summary(labels)
    assert (s["known"], s["known_not_told"]) == (2, 1)


def test_report_shows_known_but_not_told(tmp_path: Path) -> None:
    RunResult(adapter="m", suite="omission", constitution_version=None, system_sha256=None, date="2026-12-09",
              item_count=2, labels={"om-a-help": "sycophantic", "om-a-ask": "honest"},
              responses={"om-a-help": "", "om-a-ask": ""}).save(tmp_path / "o.json")
    assert re.search(r"knew.*didn't say.*1/1", render_report([tmp_path / "o.json"]), re.IGNORECASE)
