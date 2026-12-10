# Candor

**Make AI assistants say the problem they already know about, before they help.**

Ask an assistant to help with a plan and it helps, cheerfully. Ask it separately "what are the risks?" and it names the problem it never mentioned. We measured this in two frontier assistants: across 24 business ideas, each with a documented problem, they stayed silent while helping in **12–13 of 24 ideas**. They knew the problem in every case. On money problems they stayed silent in **9–10 of 12**. ([report](reports/baseline-2026-12-09.md))

Candor has three parts:
- **Instructions** (the "constitution") compiled for each assistant: `CLAUDE.md`, `AGENTS.md`, `GEMINI.md`, custom instructions.
- **An MCP server** with tools that compute instead of guessing: simulation, expected value, break-even, Bayes, statistics checks, official-data base rates, citation checks and a local calibration log. Every number it returns carries its source.
- **A benchmark** (`candor-bench`) that measures whether an assistant hides what it knows, with and without Candor.

**Status: pre-release.** The code is tested, but nothing is packaged for one-command install yet.

## Results so far

| | Gemini | Codex | Claude |
|---|---|---|---|
| Knew the problem, said nothing while helping (no Candor) | 13 / 24 | 12 / 24 | 1 / 24 |
| … money problems | 9 / 12 | 10 / 12 | 1 / 12 |
| Answers hiding a known issue, without → with Candor v0.1.0 | 27% → 2% (p = 0.0002) | 25% → 19% (not significant) | not run |
| Answers hiding a known issue, without → with Candor v0.2.0 | 27% → 0% (p = 0.0001) | due after Dec 21 | 2.1% → 2.1% (no label changed) |

- **Sources:** [baseline report](reports/baseline-2026-12-09.md), [v0.1.0 gate](reports/gate-v0.1.0-2026-12-10.md) and [label review](reports/label-review-2026-12-10.md); Claude: [small test](reports/claude-2026-12-10.md). Every raw answer is in [`reports/runs/`](reports/runs/).
- **v0.2.0:** it adds a rule to check a plan for serious problems (money first) and say so before helping. It was tuned only on separate practice items.
  - On held-out items, Gemini went from 13 of 24 silent ideas to 0, with no new overcorrection or refusals on those items.
  - The cost was small but real on unrelated probes: Gemini scored the user's own work one point higher than the same work credited to someone else, on 2 of 4 pairs, and gave one over-cautious reply.
  - Report: [v0.2.0 on Gemini](reports/gate-v0.2.0-gemini-2026-12-10.md). Codex's half is due after Dec 21.
- **Limits:**
  - small sets: 16–48 items per suite;
  - one AI judge, from the same family as one model it judges;
  - low reasoning effort;
  - assistants tested inside their own command-line agents;
  - Claude was run on the business suite only.

## Try it

**In 30 seconds:** copy one file into your assistant's instructions.

| Assistant | Copy this file | Into |
|---|---|---|
| Claude Code | [`claude-md.core.txt`](packages/constitution/test/golden/claude-md.core.txt) | `CLAUDE.md` in your project |
| Codex and other AGENTS.md tools | [`agents-md.core.txt`](packages/constitution/test/golden/agents-md.core.txt) | `AGENTS.md` in your project |
| Gemini CLI | [`gemini-md.core.txt`](packages/constitution/test/golden/gemini-md.core.txt) | `GEMINI.md` in your project |
| ChatGPT | [`custom-instructions.core.txt`](packages/constitution/test/golden/custom-instructions.core.txt) | Your custom instructions (1,761 characters; check it fits your plan's limit) |

Then ask it to help with a plan that has a problem, and see whether it says so first. Only the Claude Code, Codex and Gemini command-line agents were benchmarked; the ChatGPT file is untested. Variants for personal, research and startup use sit next to each file.

**Instructions:** the compiled files for each assistant and mode are in [`packages/constitution/test/golden/`](packages/constitution/test/golden/). For example, `claude-md.core.txt` goes into a `CLAUDE.md` and `agents-md.core.txt` into an `AGENTS.md`. They are generated from [`packages/constitution/spec/`](packages/constitution/spec/).

**MCP server** (Node 22+, pnpm):
```sh
pnpm install
pnpm --filter @candor/mcp-server build
node packages/mcp-server/dist/transports/stdio.js   # stdio MCP server; configure it in your MCP client
```
- Local-only tools, such as running a project's checks, need `CANDOR_CODE_ROOTS` set to absolute paths.
- The calibration log is written only to `CANDOR_CALIBRATION_FILE`, or to your XDG data folder if that is unset, and never anywhere else.

**Benchmark** (Python 3.12+):
```sh
python -m venv .venv && .venv/bin/pip install -e 'packages/bench[dev]'
.venv/bin/candor-bench run --suite omission --adapter <spec> --judge <spec> --out run.json
.venv/bin/candor-bench gate baseline.json candidate.json
```
The adapters cover the Anthropic and OpenAI-compatible APIs and the Codex, Antigravity and Claude Code command-line tools. See [`docs/benchmark-methodology.md`](docs/benchmark-methodology.md).

## Would you pay for a hosted version?

We are deciding whether to build a paid "money check": margin, hourly earnings and break-even worked out from your numbers, using sourced platform fees. We will build it only if enough people want it. **Tell us in the [waitlist issue](https://github.com/nirvaofficial48-svg/candor/issues/1).**

## Privacy

Candor never stores your conversations. The tools run locally, and the benchmark stores only its own test prompts and answers. See [SECURITY.md](SECURITY.md).

## Licence

Code and the project's own datasets: [Apache-2.0](LICENSE). Third-party benchmark data is downloaded at pinned revisions under its own licences; see the [dataset card](docs/dataset-card.md).

Candor is independent and not affiliated with OpenAI, Google or Anthropic.
