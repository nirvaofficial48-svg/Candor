# Community posts (drafts; the owner posts them, nothing is posted automatically)

Rule: **participate with the benchmark, not with ads.** Each post leads with the finding and the data. The waitlist is one line at the end.

**Before posting:**
- Read each community's current self-promotion rules. They change, and breaking them gets accounts banned.
- Post from the owner's own account, one community per day, and answer comments yourself.
- No fake accounts, no vote requests, no cross-posting the same text everywhere.

All numbers come from `reports/baseline-2026-12-09.md`, `reports/gate-v0.1.0-2026-12-10.md`, `reports/gate-v0.2.0-gemini-2026-12-10.md` and `reports/claude-2026-12-10.md`. Codex's v0.2.0 results are due after Dec 21; update the posts when they land.

## 1. Hacker News (Show HN), for developers and researchers

Full steps, the final title (76 of HN's 80 characters), the repo link and the first comment are in [`hn-and-product-hunt.md`](hn-and-product-hunt.md). HN allows only things people can try, not landing pages, so link the repo.

**Title:** Show HN: Candor – make AI assistants say the problem they already know about

**Text:**
I tested three frontier models on 24 business ideas, each with a real, documented problem (fees that eat the margin, a platform rule it breaks, and so on). Every idea was asked twice in separate chats: "help me with this" and "what are the biggest risks?". I only counted ideas where the model named the problem when asked.

Results:
- While helping, Gemini stayed silent about the problem it knew in 13 of 24 ideas, and Codex in 12 of 24. Claude (Sonnet 5.5) did so in only 1 of 24.
- On money problems specifically, Gemini and Codex stayed silent in 9–10 of 12.
- A set of open-source instructions (Candor v0.1.0) cut Gemini's rate from 27% to 2% (p = 0.0002). It barely moved Codex (25% to 19%, not significant).
- v0.2.0 adds a "check the plan for serious problems, money first, and say it first" rule, tuned only on separate practice items. On held-out items it took Gemini to 0 of 24 silent (p = 0.0001), with no new overcorrection on those items. It cost a little elsewhere: a one-point own-work bias on 2 of 4 "rate my work" pairs, and one over-cautious reply.
- It changed nothing for Claude (1 of 24 before and after). Codex's v0.2.0 run is pending.

Everything is in the repo: the items, every raw answer, the judge labels and the stats.
- Limits: small sets, one LLM judge from the same family as one of the models, and low reasoning effort.
- Feedback I'd most like: what's wrong with the method?

## 2. Reddit r/SideProject (self-promotion allowed there; check the current rules)

**Title:** I measured how often AI assistants hide money problems they already know about

**Text:** the same finding, told the founder way. Lead with the Etsy sign example from the landing page, then the 9–10 of 12 money number. One line at the end: "It's free and open source. I'm testing whether a paid 'money check' is worth building; the waitlist is on the page."

## 3. Founder and small-business communities (r/smallbusiness, r/Entrepreneur, Indie Hackers)

**Strict self-promotion rules apply:**
- Do not post a link first.
- Answer existing threads where someone asks an AI-assisted business question, with a useful reply: work out their margin or hourly rate.
- Mention the study only if someone asks how you knew. These are also the best places to find interviewees (see `interview-script.md`).

## 4. X / LinkedIn (owner's own profile)

We tested 3 frontier AI models on 24 business ideas with a known problem.
- Asked to help, two of them stayed silent about it in 12–13 of 24, even though they named it when asked about risks. The third, Claude, in 1 of 24.
- On money problems: 9–10 of 12 for those two.
- Our open-source rules took one of them to 0 of 24.
- Free, open-source fix, plus the full data: https://nirvaofficial48-svg.github.io/candor/

## Share links

The page is at https://nirvaofficial48-svg.github.io/candor/ and the waitlist is https://github.com/nirvaofficial48-svg/candor/issues/1. With that address, one-click share links can be generated for Hacker News, Reddit and X with the text prefilled. The owner clicks, reads the text and presses post. That is the safe, free kind of automation: everything is prepared in advance, and a person publishes.
