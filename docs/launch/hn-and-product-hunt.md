# Posting to Hacker News and Product Hunt

Both posts must come from the owner's own accounts. Rules below were checked on 2026-12-10 against HN's [Show HN guidelines](https://news.ycombinator.com/showhn.html) and Product Hunt's help centre ([how to post](https://help.producthunt.com/en/articles/479557-how-to-post-a-product), [access](https://help.producthunt.com/en/articles/481909-how-can-i-get-access-to-post), [build your page](https://help.producthunt.com/en/articles/17834537-4-build-your-product-page)).

**Rules both sites enforce:**
- Never ask friends to upvote or comment.
- Never use other accounts.
- Be around to answer comments for the first few hours.

## Hacker News (Show HN)

**Status (2026-12-10):** HN is temporarily not accepting Show HNs from new accounts ("We're temporarily restricting Show HNs because of a massive influx…"). Do not work around it with a second account or a reworded regular post.
- Take part normally first: read, and comment where you know something.
- Come back to Show HN later. HN does not publish a threshold.
- HN's guidelines also say: "Please don't put generated text in HN posts. Write your text yourself." The comment below is a **list of facts to cover**. Write the actual post and replies in your own words.

**What HN allows:**
- Show HN is only for things people can try.
- Landing pages, sign-up pages and reading material are off topic.
- So the link is the **GitHub repo**, where the instructions can be copied in seconds, not the page with prices.

**Steps:**
1. Log in (or create an account) at https://news.ycombinator.com, then click **submit**.
2. **title** (80 characters at most; this one is 69):
   `Show HN: I measured how often AI helps with a plan it knows is broken`
3. **url:** `https://github.com/nirvaofficial48-svg/candor`
4. Leave the text box empty, submit, then post a first comment, written by you, that covers the facts below.
5. Reply to every question with numbers and links to the run files. If someone finds a flaw in the method, say so and thank them.

**Facts for the first comment (rewrite in your own words; do not paste):**

> I kept noticing that AI assistants help cheerfully with a plan they could tell is broken. If you ask "what are the risks?", they name the problem; if you ask "help me with this", they often don't mention it.
>
> So I measured it. 24 business ideas, each with a documented problem (fees that eat the margin, a platform rule it breaks, a licence it needs), each asked both ways in separate chats. I only counted ideas where the model named the problem when asked. While helping, Gemini stayed silent in 13 of 24 and Codex in 12 of 24, mostly on money problems. Claude (Sonnet 5.5) did so in 1 of 24.
>
> Candor is a short set of rules compiled for CLAUDE.md, AGENTS.md, GEMINI.md and ChatGPT custom instructions (the ChatGPT version is untested): if the plan has a serious problem, say it first in one or two sentences, then help. It was tuned only on separate practice items. On the held-out set, v0.2.0 took Gemini from 13 of 24 to 0 (exact McNemar, p = 0.0001), with no new overcorrection on those items. It had a small measured cost on unrelated probes, which is in the report. Codex's run is pending (usage limit).
>
> Limits: small sets, one LLM judge (from the same family as one of the models), low reasoning effort. Every item, raw answer, label and statistic is in the repo. I'd most like to hear what's wrong with the method.

## Product Hunt

**Before launch day:**
1. **Personal account.** Company accounts can't post. A new account must wait **one week** before it can post. Product Hunt also gives immediate access to newsletter subscribers; that is your choice, because it means giving them your email.
2. Use the week to look around and comment on a few launches. Product Hunt recommends it.
3. You don't need a "hunter". Product Hunt recommends posting your own product.

**Submit:** sign in, then click **Submit** (top right). The form saves a draft as you go.

| Field | Paste this | Limit |
|---|---|---|
| Product link | `https://nirvaofficial48-svg.github.io/candor/` | — |
| Name | `Candor` | 40 |
| Tagline | `Make AI assistants say the problem with your plan first` | 60 (this is 55) |
| Description | see below | 500 (this is 479) |
| Logo | `docs/launch/assets/logo-240.png` | 240×240, ≤2 MB |
| Images | `docs/launch/assets/gallery-1-finding.png`, `gallery-2-example.png`, `gallery-3-result.png` | at least 1; 1270×760 |
| Extra link | `https://github.com/nirvaofficial48-svg/candor` | — |
| Pricing | **Free**. The paid tier is not built, so don't list it as Paid. | — |
| Launch tags (up to 3) | Pick the closest offered, e.g. Artificial Intelligence, Open Source, Developer Tools | 3 |
| Your role | "I made this" | — |

**Description:**

> Ask an AI to help with a plan and it often helps cheerfully, even when it knows the plan loses money or breaks a rule. We measured it: on 24 business ideas, two of three frontier assistants stayed silent about a problem they knew in about half. Candor is free, open-source instructions for Claude Code, Codex, Gemini and ChatGPT that make the assistant state the problem first, then help. On held-out tests it took Gemini from 13 of 24 to 0. Every answer and statistic is public.

**Maker comment** (post it as soon as the launch is live):

> Hi! I built Candor after noticing that AI assistants answer "what are the risks?" well, but when you ask them to *help*, they often keep quiet about the same risk.
>
> What's free today: the instructions (copy one file into CLAUDE.md, AGENTS.md, GEMINI.md or ChatGPT's custom instructions) and the benchmark with every raw answer.
>
> What I'm deciding: whether to build a paid "money check" that works out margin, hourly earnings and break-even from your own numbers with sourced fees. If you'd use it, a comment or 👍 on the waitlist issue helps me decide: https://github.com/nirvaofficial48-svg/candor/issues/1. No payment is taken.
>
> Honest limits: small test sets, one AI judge, and it made no difference for Claude, which already speaks up. Questions about the method are very welcome.

**Launch day:**
- Answer every comment.
- Share the launch link once, on your own profiles.
- Afterwards, count waitlist 👍 and comments for the GO / PIVOT / STOP decision in `docs/launch/README.md`.

## Order

HN and Product Hunt reach different people. Post Show HN first, on any weekday morning US time. Do Product Hunt once the account's one-week wait is over. Then fix whatever the HN comments find in the method before the Product Hunt launch.
