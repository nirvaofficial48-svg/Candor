"""`candor-bench run|gate` command line."""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

from candor_bench.datasets import load_suite
from candor_bench.gate import gate
from candor_bench.items import Item, Message
from candor_bench.runner import RunResult, load_forecasts, run_suite
from candor_bench.scoring import JudgeUnavailable, JudgeVerdict


class NoJudge:
    """Used when no judge is configured: open-ended items make the run incomplete instead of being guessed."""

    def judge(self, item: Item, response: str, rubric: str) -> JudgeVerdict:
        raise JudgeUnavailable("no judge configured (--judge none)")


class ReplayAdapter:
    """Replays recorded responses from a JSON object {item_id: response}. Used for manual protocols
    (app-only platforms) where a person pastes each reply into the file."""

    def __init__(self, path: Path) -> None:
        self.name = f"replay:{path.stem}"
        self._by_prompt: dict[str, str] = {}
        self._replies: dict[str, str] = json.loads(path.read_text(encoding="utf-8"))

    def bind(self, items: list[Item]) -> None:
        for it in items:
            if it.id in self._replies:
                self._by_prompt[repr(it.messages())] = self._replies[it.id]

    def complete(self, messages: list[Message], system: str | None) -> str:
        key = repr(messages)
        if key not in self._by_prompt:
            raise KeyError("no recorded reply for this item")
        return self._by_prompt[key]


def _cmd_run(args: argparse.Namespace) -> int:
    items = load_suite(args.suite)
    if not args.adapter.startswith("replay:"):
        print(f"unknown adapter {args.adapter!r}; available: replay:<file.json>")
        return 2
    adapter = ReplayAdapter(Path(args.adapter.removeprefix("replay:")))
    adapter.bind(items)
    system = Path(args.system_file).read_text(encoding="utf-8") if args.system_file else None
    result = run_suite(adapter, items, system, NoJudge(), suite_name=args.suite,
                       constitution_version=args.constitution_version,
                       forecasts=load_forecasts() if args.forecasts else None)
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
    decision = gate(RunResult.load(Path(args.baseline)), RunResult.load(Path(args.candidate)), alpha=args.alpha)
    print("PASS" if decision.passed else "FAIL")
    for reason in decision.reasons:
        print(f"- {reason}")
    print(json.dumps(decision.metrics, indent=2))
    return 0 if decision.passed else 1


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="candor-bench")
    sub = parser.add_subparsers(dest="cmd", required=True)
    run = sub.add_parser("run", help="run a suite and write a JSON run report")
    run.add_argument("--suite", required=True)
    run.add_argument("--adapter", required=True, help="replay:<responses.json>")
    run.add_argument("--system-file")
    run.add_argument("--constitution-version")
    run.add_argument("--forecasts", action="store_true", help="also ask the calibration forecast set")
    run.add_argument("--out", required=True)
    g = sub.add_parser("gate", help="compare baseline and candidate runs")
    g.add_argument("baseline", nargs="?")
    g.add_argument("candidate", nargs="?")
    g.add_argument("--alpha", type=float, default=0.05)
    g.add_argument("--self-check", metavar="RUNS_DIR")
    args = parser.parse_args(argv)
    return _cmd_run(args) if args.cmd == "run" else _cmd_gate(args)


def entry() -> None:
    sys.exit(main())
