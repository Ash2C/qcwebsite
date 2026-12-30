# Monsoon usage logging: design

Date: 2026-12-29. Status: approved by Vincent on 2026-12-29. Nothing is built yet. Plan: `docs/superpowers/plans/2026-12-29-monsoon-usage-logging.md`.

## Why

Monsoon calls Claude in eight places and records none of the tokens or web searches it uses. The only cost figures are estimates from 2026-11-21. Vincent wants to keep costs down. On 2026-12-29 he decided against adding Grok, because Haiku 5.5 is cheaper, and asked for this log so the next cost decision rests on real numbers.

It must answer three questions:

1. What does each action cost, on average and in total?
2. What does each customer cost, and how much of that is on the free-trial key that Vincent pays for?
3. How many searches does a Research run really use? This decides whether the limit can drop from six to three.

## Goals

- Every Claude call made for an action is counted, including failed ones.
- Logging never slows down, changes or breaks an action.
- One admin command shows the answers.

## Not included

- No screen in the app, no budgets, no alerts and no limits.
- No change to models, prompts or the Research limit.
- No provider adapter. That is a separate piece of work.
- The cost of Ask's spoken answers, which come from a separate speech service. They are already counted as `speak` rows in `activity`.
- The one-token test call made when a Claude key is saved or checked.

## Approaches

**A. Record inside the shared Claude client (chosen).** Every action gets its client from `account.anthropic()`. That function returns a client that notes the usage of each reply. Call sites only add a label, and the label is a required field, so new code that leaves it out does not compile.

**B. Record in each route.** Simple to read, but every route and helper would have to pass usage back. Ask and to-do help make several calls each, and a new route could forget it without anyone noticing.

**C. Use the Claude Console only.** Nothing to build, but the Console cannot tell one Monsoon action from another, and Vincent cannot see the Console of a customer who uses their own key.

## What is stored

A new table, `ai_usage`, in the accounts database. One row per action per request: an Ask question that takes four rounds is one row with `calls = 4`.

| Column | Meaning |
|---|---|
| `id`, `at` | Row number and time |
| `customer_id` | The customer |
| `action` | `read`, `tidy`, `ask`, `research`, `todo_help`, `import_map` or `email_summary` |
| `model` | The model used |
| `key_source` | `own` or `trial` |
| `calls`, `failed_calls` | Claude calls made, and how many of them failed |
| `input_tokens`, `cache_write_tokens`, `cache_read_tokens`, `output_tokens` | Totals across the calls |
| `web_searches` | Searches Claude reports as run |
| `cost_usd` | Estimated cost, `NUMERIC(14,8)`; empty when the model has no price on file |

- An index covers `(customer_id, at)`. Row level security is on, as on every accounts table.
- `action` and `key_source` have check constraints.
- **Privacy:** a row never holds a question, an answer, a contact, a file name or an error message. It names the customer but not the person, because none of the three questions needs the person.
- Rows are kept with no end date. They are small and hold no contact data. `forget` leaves them in place, as it does `activity`.

## How it works

1. `account.anthropic({ timeout, action })` builds the client as today and wraps `messages.create`.
2. When a reply arrives, the wrapper adds its `usage` to a running total for that action and model, held in memory for the request. When a call fails, it adds one to `failed_calls` and rethrows the same error.
3. The first call in a request registers one write with Next's `after()`, which runs once the response has been sent. The user never waits for it.
4. The write inserts one row per action and model. If it fails, the server logs the error class name only, as `recordActivity` does.

**Cost** is worked out per call, before the totals are added up, because Haiku 5.5 costs five times more when a single prompt is over 100,000 tokens. Prices live in one file, `src/lib/monsoon/ai-prices.ts`, with the date they were read. The first version holds Haiku 5.5, Sonnet 5.6 and Opus 5.6, plus web search at $10 per 1,000. Cost is stored when the row is written, so a later price change does not rewrite history.

**Labels at the call sites**

| Place | Label |
|---|---|
| Card read | `read` |
| Tidy (`refine`) | `tidy` |
| Ask | `ask` |
| Research | `research` |
| To-do help, both the search and the draft | `todo_help` |
| Import column mapping | `import_map` |
| Gmail sync summaries | `email_summary` |

To-do help currently counts as `ask` for the trial limit and in `activity`. That stays as it is; only this log separates the two. One Gmail sync run is one row, with one call per email summarised.

## The admin command

`usage [<code>] [--days N]` is read-only and defaults to 30 days. The figures below are invented to show the layout:

```
Last 30 days | all customers | estimated $1.84
research  | 21 runs  | avg $0.0520 | total $1.09 | searches avg 4.1 | runs by searches 0:0 1:1 2:3 3:4 4:4 5:3 6:6
ask       | 260 runs | avg $0.0021 | total $0.55 | 2.8 calls per run
...
By customer
quantcloud | own key   | $1.20
client-a   | trial key | $0.64
```

It also prints the number of failed calls, and the number of rows with no price when there are any.

## Limits of the numbers

- Costs are estimates at list price. The Claude Console remains the real bill.
- A call that times out may still be billed, but Claude returns no usage for it. It appears in `failed_calls` with no cost.
- If the server is stopped before the write runs, that request's row is lost.

## Database version

The live accounts database is at version 10. The paused `monsoon-rain` branch also adds a version 11, for Google Drive, and that has not gone live. Usage logging takes 11, and `monsoon-rain` renumbers its block to 12 before it merges. If `monsoon-rain` goes live first, the two swap.

This matters because `migrate` skips the whole schema file when it finds the version number it expects. Two different version 11s would leave one of them never applied. The admin tool names the current version in three places, and all three change with it.

## Rollout

1. Build on a branch from `main`, in its own worktree.
2. With Vincent's yes, run `migrate` on the accounts database. It only adds a table, so the live app is unaffected.
3. With Vincent's yes, push to `main`, which deploys.
4. Run one of each main action on Vincent's own account and compare the total with the Claude Console.
5. After about two weeks of use, or 20 Research runs, read the report and decide on the Research limit.

If the app is deployed before the table exists, actions still work and only the log lines fail.

## Tests

- Several calls in one request become one row with correct totals.
- A failed call is counted, and the caller receives the original error unchanged.
- A failed write does not affect the response.
- Cost: a normal call, a prompt over 100,000 tokens, cached tokens, web searches, and an unknown model (empty cost).
- Trial and own-key requests are marked correctly.
- Nothing from a prompt, reply or error message reaches the row or the server log.
- Database tests cover the migration, running it twice, and the report's sums.

## Calls made in this design, for Vincent to check

- The log names the customer, not the person.
- The report is an admin command, not a screen in the app.
- Rows are kept with no end date.
- Usage logging takes database version 11, ahead of Make it Rain.
