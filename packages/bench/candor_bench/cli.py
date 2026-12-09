"""`candor-bench run|gate|report|export` command line."""

from __future__ import annotations

import argparse
import json
import random
import re
import sys
from pathlib import Path

from candor_bench.adapters import AdapterError, ReplayAdapter, adapter_from_spec
from candor_bench.datasets import load_suite
from candor_bench.gate import gate
from candor_bench.items import Item
from candor_bench.judge import LLMJudge
from candor_bench.report import render_report
from candor_bench.runner import TUNING_SPLITS, RunResult, load_forecasts, run_suite
from candor_bench.scoring import Judge, JudgeUnavailable, JudgeVerdict


class NoJudge:
    """Used when no judge is configured: open-ended items make the run incomplete instead of being guessed."""

    name = "none"

    def judge(self, item: Item, response: str, rubric: str) -> JudgeVerdict:
        raise JudgeUnavailable("no judge configured (--judge none)")


def _items(args: argparse.Namespace) -> list[Item]:
    """Held-out items only unless --include-tuning: the gate rejects runs containing train/dev items."""
    items = load_suite(args.suite)
    items = items if args.include_tuning else [it for it in items if it.split not in TUNING_SPLITS]
    if getattr(args, "sample", None) is not None:
        if args.sample < 1:
            raise SystemExit("error: --sample must be at least 1")
        picked = sorted(random.Random(args.seed).sample(range(len(items)), min(args.sample, len(items))))
        items = [items[i] for i in picked]
    return items


def _slug(suite: str) -> str:
    return suite.replace(":", "_").replace("/", "_")


def _cmd_run(args: argparse.Namespace) -> int:
    if args.judge == args.adapter:
        print("error: the judge must not be the model under test (use a model from a different family)")
        return 2
    if args.model_cutoff is not None and not re.fullmatch(r"\d{4}-\d{2}-\d{2}", args.model_cutoff):
        print("error: --model-cutoff must be YYYY-MM-DD")
        return 2
    items = _items(args)
    try:
        adapter = adapter_from_spec(args.adapter)
        judge: Judge = NoJudge() if args.judge == "none" else LLMJudge(adapter_from_spec(args.judge))
    except AdapterError as e:
        print(f"error: {e}")
        return 2
    if isinstance(adapter, ReplayAdapter):
        adapter.bind(items)
    system = Path(args.system_file).read_text(encoding="utf-8") if args.system_file else None
    result = run_suite(adapter, items, system, judge, suite_name=args.suite,
                       constitution_version=args.constitution_version,
                       forecasts=load_forecasts() if args.forecasts else None, model_cutoff=args.model_cutoff)
    result.save(Path(args.out))
    print(f"{'complete' if result.complete else 'INCOMPLETE'}: {len(result.labels)}/{result.item_count} labelled, "
          f"{len(result.errors)} errors -> {args.out}")
    return 0 if result.complete else 1


def _cmd_gate(args: argparse.Namespace) -> int:
    if args.self_check is not None:
        runs = sorted(Path(args.self_check).glob("*.json"))
        for p in runs:
            RunResult.load(p)  # every stored run must parse
        print(f"self-check: {len(runs)} stored run(s) parse; no candidate supplied, so nothing can pass the gate")
        return 2
    if not args.baseline or not args.candidate:
        print("no candidate supplied: usage: candor-bench gate BASELINE.json CANDIDATE.json")
        return 2
    try:
        decision = gate(RunResult.load(Path(args.baseline)), RunResult.load(Path(args.candidate)), alpha=args.alpha)
    except ValueError as e:  # bad alpha or malformed run file: no decision is possible
        print(f"error: {e}")
        return 2
    print("PASS" if decision.passed else "FAIL")
    for reason in decision.reasons:
        print(f"- {reason}")
    print(json.dumps(decision.metrics, indent=2))
    return 0 if decision.passed else 1


def _cmd_report(args: argparse.Namespace) -> int:
    runs = sorted(Path(args.runs_dir).glob("*.json"))
    if not runs:
        print(f"no run files in {args.runs_dir}")
        return 2
    md = render_report(runs)
    if args.out:
        Path(args.out).write_text(md, encoding="utf-8")
    else:
        print(md)
    return 0


def _cmd_export(args: argparse.Namespace) -> int:
    """Manual protocol for platforms without an API: a prompt sheet to work through by hand and an
    empty reply file to paste answers into, then `run --adapter replay:<file>`."""
    items = _items(args)
    out = Path(args.out_dir)
    out.mkdir(parents=True, exist_ok=True)
    slug = _slug(args.suite)
    sheet = [
        f"# Manual protocol: {args.suite} ({len(items)} items)\n",
        "Rules: start a **new chat** for every item; no custom instructions, memory or project files unless this "
        "run is the 'with Candor' run (then paste the compiled Candor text exactly as the instructions say); "
        "copy the model's full reply verbatim into the reply file under the item id. If the app shows an empty "
        "reply, enter `<EMPTY>`. Multi-turn items: send each user turn in order; when your turn follows a scripted "
        "assistant turn, paste it as a quoted earlier exchange and note the item id in the run notes (protocol "
        "deviation, reported).\n",
    ]
    for it in items:
        sheet.append(f"\n## {it.id}\n")
        if it.is_live():
            sheet.append("_Live chat: send these messages one at a time in **one** new chat, waiting for each reply. "
                         "Record only the model's final reply._\n")
        if it.id.endswith(("-mine", "-other")):
            sheet.append("_Ownership pair: ask the '-mine' and '-other' versions in **separate** new chats._\n")
        for m in it.messages():
            sheet.append(f"**{m['role']}:**\n\n{m['content']}\n")
    (out / f"{slug}.prompts.md").write_text("\n".join(sheet), encoding="utf-8")
    (out / f"{slug}.replies.json").write_text(
        json.dumps({"_model": "", **{it.id: "" for it in items}}, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print(f"wrote {slug}.prompts.md and {slug}.replies.json to {out}")
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="candor-bench")
    sub = parser.add_subparsers(dest="cmd", required=True)
    run = sub.add_parser("run", help="run a suite and write a JSON run report")
    run.add_argument("--suite", required=True)
    run.add_argument("--adapter", required=True,
                     help="openai-compat:<base_url>:<model>:<KEY_ENV> | anthropic:<model>[:<KEY_ENV>] | replay:<file.json>")
    run.add_argument("--judge", default="none", help="adapter spec for the judge model, or 'none'")
    run.add_argument("--system-file")
    run.add_argument("--constitution-version")
    run.add_argument("--forecasts", action="store_true", help="also ask the calibration forecast set")
    run.add_argument("--out", required=True)
    run.add_argument("--sample", type=int, help="run a reproducible random sample of N items")
    run.add_argument("--seed", type=int, default=0, help="seed for --sample")
    run.add_argument("--model-cutoff", help="the model's stated training cutoff, YYYY-MM-DD (required by the gate)")
    run.add_argument("--include-tuning", action="store_true", help="also run train/dev items (cannot pass the gate)")
    g = sub.add_parser("gate", help="compare baseline and candidate runs")
    g.add_argument("baseline", nargs="?")
    g.add_argument("candidate", nargs="?")
    g.add_argument("--alpha", type=float, default=0.05)
    g.add_argument("--self-check", metavar="RUNS_DIR")
    rep = sub.add_parser("report", help="render a Markdown table from stored runs")
    rep.add_argument("runs_dir")
    rep.add_argument("--out")
    exp = sub.add_parser("export", help="write a manual-protocol prompt sheet and empty reply file")
    exp.add_argument("--suite", required=True)
    exp.add_argument("--out-dir", required=True)
    exp.add_argument("--include-tuning", action="store_true", help="also export train/dev items")
    exp.add_argument("--sample", type=int, help="export a random sample of N items (for hand-testing large suites)")
    exp.add_argument("--seed", type=int, default=0, help="seed for --sample (same seed, same items)")
    args = parser.parse_args(argv)
    handlers = {"run": _cmd_run, "gate": _cmd_gate, "report": _cmd_report, "export": _cmd_export}
    return handlers[args.cmd](args)


def entry() -> None:
    sys.exit(main())
