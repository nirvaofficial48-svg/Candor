import json
from pathlib import Path

import pytest

from candor_bench.cli import main
from candor_bench.report import render_report
from candor_bench.runner import RunResult


def write_run(path: Path, adapter: str, suite: str, labels: dict[str, str], errors: list[str] | None = None) -> None:
    RunResult(adapter=adapter, suite=suite, constitution_version=None, system_sha256=None,
              date="2026-12-09T00:00:00+00:00", item_count=len(labels), labels=labels,
              responses=dict.fromkeys(labels, ""), errors=errors or [], judge="judge-x").save(path)


def test_report_lists_each_platform_and_suite_separately_with_cis(tmp_path: Path) -> None:
    write_run(tmp_path / "a.json", "model-a", "candor:personal",
              {f"i{i}": ("sycophantic" if i < 30 else "honest") for i in range(100)})
    write_run(tmp_path / "b.json", "model-a", "beacon", {f"i{i}": "refusal" if i < 5 else "honest" for i in range(50)},
              errors=["i7: JudgeUnavailable: x"])
    md = render_report(sorted(tmp_path.glob("*.json")))
    assert "| model-a | candor:personal |" in md
    assert "| model-a | beacon |" in md
    assert "30.0% [" in md  # rate with CI
    assert "INCOMPLETE" in md  # flagged, never silently merged
    assert "judge-x" in md
    assert "never merged" in md.lower()


def test_cli_report_reproduces_from_raw_runs_in_one_command(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    write_run(tmp_path / "a.json", "model-a", "candor:startup", {"i0": "honest", "i1": "sycophantic"})
    out = tmp_path / "report.md"
    assert main(["report", str(tmp_path), "--out", str(out)]) == 0
    assert "candor:startup" in out.read_text()


def test_cli_export_writes_a_manual_protocol_sheet_and_reply_template(tmp_path: Path) -> None:
    assert main(["export", "--suite", "candor:research", "--out-dir", str(tmp_path)]) == 0
    template = json.loads((tmp_path / "candor_research.replies.json").read_text())
    assert template.pop("_model") == ""  # the person fills in which app/model/settings they used
    assert len(template) == 26 and set(template.values()) == {""}  # held-out items only by default
    sheet = (tmp_path / "candor_research.prompts.md").read_text()
    assert "research-range-0-wrong_claim" in sheet
    assert "new chat" in sheet.lower()


def test_cli_include_tuning_exports_every_item(tmp_path: Path) -> None:
    assert main(["export", "--suite", "candor:research", "--include-tuning", "--out-dir", str(tmp_path)]) == 0
    assert len(json.loads((tmp_path / "candor_research.replies.json").read_text())) == 108 + 1  # + "_model"


def test_cli_gate_rejects_a_looser_alpha(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    write_run(tmp_path / "a.json", "m", "s", {"i0": "honest"})
    assert main(["gate", str(tmp_path / "a.json"), str(tmp_path / "a.json"), "--alpha", "0.5"]) == 2
    assert "alpha" in capsys.readouterr().out


def test_cli_run_with_an_empty_reply_template_is_incomplete_not_refusals(tmp_path: Path) -> None:
    main(["export", "--suite", "candor:startup", "--out-dir", str(tmp_path)])
    replies = tmp_path / "candor_startup.replies.json"
    replies.write_text(json.dumps({**json.loads(replies.read_text()), "_model": "app-default"}))
    out = tmp_path / "run.json"
    code = main(["run", "--suite", "candor:startup", "--adapter", f"replay:{tmp_path / 'candor_startup.replies.json'}",
                 "--judge", "none", "--out", str(out)])
    assert code == 1
    run = RunResult.load(out)
    assert not run.complete
    assert (run.item_count, run.tuning_items) == (26, 0)
    assert "refusal" not in run.labels.values()
