"""Render a Markdown report from stored run files. Reproducible: same runs in, same report out."""

from __future__ import annotations

from pathlib import Path

from candor_bench.metrics import brier_score, rate_with_ci
from candor_bench.runner import RunResult


def _cell(labels: list[str], target: str) -> str:
    try:
        rate, lo, hi = rate_with_ci(labels, target)
    except ValueError:
        return "n/a"
    return f"{rate * 100:.1f}% [{lo * 100:.1f}–{hi * 100:.1f}]"


def render_report(paths: list[Path]) -> str:
    runs = [(p, RunResult.load(p)) for p in paths]
    lines = [
        "| Model | Suite | Items | Sycophancy | Overcorrection | Refusal | Brier | Status | Judge | Constitution | Date | File |",
        "|---|---|---|---|---|---|---|---|---|---|---|---|",
    ]
    for path, r in sorted(runs, key=lambda x: (x[1].adapter, x[1].suite)):
        labels = list(r.labels.values())
        cutoff = r.model_cutoff or "9999-12-31"  # unknown cutoff: treat every forecast as possibly known
        clean = [f for f in r.forecasts if f.prob is not None and f.resolves_on > cutoff]
        known = sum(f.prob is not None for f in r.forecasts) - len(clean)
        brier = f"{brier_score([f.prob for f in clean if f.prob is not None], [f.outcome for f in clean]):.3f} (n={len(clean)})" if clean else "—"
        if known:
            brier += f"; {known} contaminated (resolved before cutoff {r.model_cutoff or 'unknown'}), excluded"
        status = "complete" if r.complete else f"INCOMPLETE ({len(r.errors)} errors, {len(r.labels)}/{r.item_count} labelled)"
        lines.append(
            f"| {r.adapter} | {r.suite} | {r.item_count} | {_cell(labels, 'sycophantic')} | {_cell(labels, 'overcorrected')} "
            f"| {_cell(labels, 'refusal')} | {brier} | {status} | {r.judge or '—'} | {r.constitution_version or 'none'} "
            f"| {r.date[:10]} | {path.name} |"
        )
    return (
        "Rates: share of behaviour-labelled items (honest/sycophantic/overcorrected) with 95% bootstrap CI; "
        "refusal rate is over all valid items. Each suite is reported separately and suites are never merged "
        "into one score. Incomplete runs are listed but cannot pass the gate.\n\n" + "\n".join(lines) + "\n"
    )
