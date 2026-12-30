# Monsoon Usage Logging Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Record the tokens, web searches and estimated cost of every Monsoon AI action, and show them in one admin command.

**Architecture:** `account.anthropic()` returns a client whose `messages.create` notes each reply in a per-request recorder. The recorder writes one row per action and model to a new `ai_usage` table, using Next's `after()` once the response is sent. `usage` in the admin tool reads the table.

**Tech Stack:** TypeScript, Next 15.5 (`after` from `next/server`), `@anthropic-ai/sdk` 1.8, `pg`, vitest.

**Spec:** `docs/superpowers/specs/2026-12-29-monsoon-usage-logging-design.md`

## Global Constraints

- Logging never slows down, changes or breaks an action. The caller gets the original reply or the original error.
- A row never holds a question, an answer, a contact, a person, a file name or an error message. Server log lines carry the error class name only.
- Actions, exactly: `read`, `tidy`, `ask`, `research`, `todo_help`, `import_map`, `email_summary`. Key sources: `own`, `trial`.
- Accounts database version is **11**. Do not touch the `monsoon-rain` branch.
- No change to models, prompts, search limits, `beginAi` kinds or `activity` rows.
- No new dependencies.
- Work in a worktree at `.worktrees/monsoon-usage`, on branch `monsoon-usage` from `main`. Do not push, merge, or run `migrate` on the live database.
- Database tests skip themselves when the local test database is missing. Check the output says they ran, and use a time limit on test runs.

## Review Focus

1. `after()` is called outside a request (a script or a test) and throws: the Claude reply still reaches the caller. Pinned in Task 1.
2. A reply has no `usage`, or null token fields: they count as 0 and nothing throws. Pinned in Task 1.
3. One Gmail sync run makes many calls: one row, not one per email. Pinned in Task 1.
4. The table does not exist yet (deployed before `migrate`): the action works and one log line appears. Pinned in Task 2.
5. The report meets rows with no price, or an action whose calls all failed: it prints them without `NaN` or `null`. Pinned in Task 4.

## Files

| File | Responsibility |
|---|---|
| Create `src/lib/monsoon/ai-prices.ts` | Prices and the cost of one call |
| Create `src/lib/monsoon/ai-usage.ts` | The recorder: wraps a client, totals usage, schedules one write |
| Modify `src/lib/monsoon/accounts/schema.sql` | Version 11: `ai_usage` |
| Modify `src/lib/monsoon/accounts/store.ts` | `recordAiUsage` |
| Modify `src/lib/monsoon/accounts/account.ts` | `anthropic({ timeout, action })` uses the recorder |
| Modify the seven call-site files (Task 3) | Add the label |
| Modify `scripts/monsoon/admin-commands.ts` | Version numbers; `usage` command |

---

### Task 1: Prices and the recorder

**Files:**
- Create: `src/lib/monsoon/ai-prices.ts`, `src/lib/monsoon/ai-usage.ts`
- Test: `src/lib/monsoon/ai-prices.test.ts`, `src/lib/monsoon/ai-usage.test.ts`

**Interfaces, produced:**

```ts
// ai-prices.ts
export type CallUsage = { input: number; cacheWrite: number; cacheRead: number; output: number; webSearches: number };
/** Estimated US dollars for ONE call; null when the model has no price on file. */
export function callCost(model: string, u: CallUsage): number | null;

// ai-usage.ts
export type AiAction = "read" | "tidy" | "ask" | "research" | "todo_help" | "import_map" | "email_summary";
export type KeySource = "own" | "trial";
export type AiUsageRow = CallUsage & {
  action: AiAction; model: string; keySource: KeySource;
  calls: number; failedCalls: number; costUsd: number | null;
};
export type AiRecorder = { wrap(client: Anthropic, action: AiAction, keySource: KeySource): Anthropic };
export function aiRecorder(
  write: (rows: AiUsageRow[]) => Promise<void>,
  schedule?: (task: () => Promise<void>) => void, // default: Next's after()
): AiRecorder;
```

Prices per million tokens, read 2026-12-29 (put the date and https://platform.claude.com/docs/en/about-claude/pricing in a comment). Cache writes are the 5-minute price.

| Model | Input | Cache write | Cache read | Output |
|---|---|---|---|---|
| `claude-haiku-5-5`, prompt up to 100,000 tokens | 0.10 | 0.125 | 0.01 | 0.50 |
| `claude-haiku-5-5`, prompt over 100,000 tokens | 0.50 | 0.625 | 0.05 | 2.50 |
| `claude-sonnet-5-6` | 2 | 2.50 | 0.10 | 10 |
| `claude-opus-5-6` | 4 | 5 | 0.20 | 20 |

Prompt length is `input + cacheWrite + cacheRead`. Web search is $10 per 1,000 on every model.

- [ ] **Step 1: Write the failing price tests**

```ts
const u = (o: Partial<CallUsage> = {}): CallUsage => ({ input: 0, cacheWrite: 0, cacheRead: 0, output: 0, webSearches: 0, ...o });

it("prices a normal Haiku call", () => expect(callCost("claude-haiku-5-5", u({ input: 10_000, output: 2_000 }))).toBeCloseTo(0.002, 10));
it("keeps the lower price at exactly 100,000 prompt tokens", () => expect(callCost("claude-haiku-5-5", u({ input: 100_000 }))).toBeCloseTo(0.01, 10));
it("uses the higher price above it, counting cached tokens", () =>
  expect(callCost("claude-haiku-5-5", u({ input: 1_000, cacheRead: 100_000, output: 1_000 }))).toBeCloseTo(0.0005 + 0.005 + 0.0025, 10));
it("prices cache writes and reads", () =>
  expect(callCost("claude-sonnet-5-6", u({ cacheWrite: 1_000_000, cacheRead: 1_000_000 }))).toBeCloseTo(2.6, 10));
it("adds web searches", () => expect(callCost("claude-haiku-5-5", u({ webSearches: 6 }))).toBeCloseTo(0.06, 10));
it("has no price for an unknown model", () => expect(callCost("claude-new-9", u({ input: 5 }))).toBeNull());
```

- [ ] **Step 2: Write the failing recorder tests**

Use a fake client `{ messages: { create } }`, a `write` spy, and a `schedule` that stores its task so the test can run it.

| Test name | Assertions |
|---|---|
| `several calls become one row` | Two `ask` calls, usage `{ input_tokens: 100, output_tokens: 10, cache_creation_input_tokens: 5, cache_read_input_tokens: 7, server_tool_use: { web_search_requests: 2 } }` each. `schedule` called once. After the task runs, `write` was called once with one row: `calls: 2, failedCalls: 0, input: 200, output: 20, cacheWrite: 10, cacheRead: 14, webSearches: 4` |
| `the reply and arguments pass through unchanged` | The result is the same object `create` returned; `create` received the same params and options objects |
| `a failed call is counted and its error rethrown` | Rejects with the same error object; row has `calls: 1, failedCalls: 1, costUsd: 0` |
| `two actions share one write` | A search client and a draft client wrapped as `todo_help`, plus one as `ask`: one `write`, two rows, `todo_help` with `calls: 2` |
| `missing usage counts as zero` | Reply without `usage`, and one with `cache_read_input_tokens: null, server_tool_use: null`: no throw, zeros |
| `cost is worked out per call` | Two Haiku calls of 60,000 input tokens: `costUsd` close to `0.012`, not the higher price |
| `an unpriced model has no cost` | `costUsd: null` |
| `a scheduler that throws does not lose the reply` | `schedule` throws `new Error("secret text")`: the reply still arrives; `console.error` was called and its text lacks `secret text` |
| `a failed write is swallowed` | `write` rejects with `new Error("secret text")`: the task resolves; the log line has the class name only |
| `nothing from the prompt or reply reaches the row` | Params contain `PROMPT-X`, reply text `REPLY-Y`: `JSON.stringify` of the rows contains neither |
| `no calls, no write` | Wrapping alone never calls `schedule` |

- [ ] **Step 3: Run both and see them fail**

Run: `npx vitest run src/lib/monsoon/ai-prices.test.ts src/lib/monsoon/ai-usage.test.ts`
Expected: FAIL, modules not found.

- [ ] **Step 4: Implement both files**

- `wrap` replaces `client.messages.create` on the instance it is given and returns that instance. Keep the original bound to `client.messages`.
- `model` in the row is `params.model`, the requested name.
- Rows are keyed by action, model and key source. `calls` includes failed calls.
- `costUsd` starts at 0 and adds `callCost` for each successful call. It becomes null, and stays null, once a call has no price.
- Schedule on the first call, before awaiting Claude, inside a `try`.
- Log lines: `monsoon: recordAiUsage failed (<class name>)`.

- [ ] **Step 5: Run them again**

Same command. Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add src/lib/monsoon/ai-prices.ts src/lib/monsoon/ai-prices.test.ts src/lib/monsoon/ai-usage.ts src/lib/monsoon/ai-usage.test.ts
git commit -m "feat(monsoon): prices and per-request recorder for AI usage"
```

### Task 2: The table, version 11, and the write

**Files:**
- Modify: `src/lib/monsoon/accounts/schema.sql` (append), `src/lib/monsoon/accounts/store.ts`, `scripts/monsoon/admin-commands.ts` (the `migrate` case)
- Test: `src/lib/monsoon/accounts/schema.db.test.ts`, `src/lib/monsoon/accounts/store.db.test.ts`, `src/lib/monsoon/connector/store.db.test.ts`, `scripts/monsoon/admin.db.test.ts`

**Interfaces:**
- Consumes: `AiUsageRow` from Task 1.
- Produces: `recordAiUsage(customerId: string, rows: AiUsageRow[]): Promise<void>` in `store.ts`. It throws on failure; the recorder is what swallows and logs.

- [ ] **Step 1: Move the existing version checks to 11**

In the four test files, change every check that the current version is 10, and the `version 10` texts, to 11. The list in `schema.db.test.ts:36` gains `11`. Leave checks that are about version 10's own content.

- [ ] **Step 2: Write the failing new tests**

| File | Test name | Assertions |
|---|---|---|
| `schema.db.test.ts` | `version 11 adds ai_usage with row level security` | Table exists; `relrowsecurity` is true; the file runs twice without error; an unknown `action` and an unknown `key_source` each fail with code `23514` |
| `store.db.test.ts` | `recordAiUsage writes one line per row` | Two rows in, two rows in the table, every column equal to its input; a null cost stays null; `cost_usd` of `0.00000001` survives |
| `store.db.test.ts` | `recordAiUsage rejects when the table is missing` | After `DROP TABLE ai_usage`, rejects with code `42P01`; restore the table afterwards |
| `admin.db.test.ts` | `migrate brings a version 10 database up to version 11, keeping its rows` | Same pattern as the version 8 test at line 125: drop `ai_usage` and marker 11, keep one `activity` row, migrate, row still there, table back |

- [ ] **Step 3: Run and see them fail**

Run: `npx vitest run src/lib/monsoon/accounts/schema.db.test.ts src/lib/monsoon/accounts/store.db.test.ts src/lib/monsoon/connector/store.db.test.ts scripts/monsoon/admin.db.test.ts`
Expected: FAIL on the version numbers and the missing table; no suite skipped.

- [ ] **Step 4: Append version 11 to `schema.sql`**

```sql
-- Version 11: AI usage. One row per action and model per request, written after the response is sent:
-- counts, an estimated cost and which key paid. It never holds a question, an answer, a contact, a
-- person or an error message. cost_usd is NULL when the model had no price on file.
CREATE TABLE IF NOT EXISTS ai_usage (
  id BIGSERIAL PRIMARY KEY,
  at TIMESTAMPTZ NOT NULL DEFAULT now(),
  customer_id UUID NOT NULL REFERENCES customers(id),
  action TEXT NOT NULL CHECK (action IN ('read', 'tidy', 'ask', 'research', 'todo_help', 'import_map', 'email_summary')),
  model TEXT NOT NULL,
  key_source TEXT NOT NULL CHECK (key_source IN ('own', 'trial')),
  calls INT NOT NULL,
  failed_calls INT NOT NULL,
  input_tokens BIGINT NOT NULL,
  cache_write_tokens BIGINT NOT NULL,
  cache_read_tokens BIGINT NOT NULL,
  output_tokens BIGINT NOT NULL,
  web_searches INT NOT NULL,
  cost_usd NUMERIC(14,8) NULL
);
CREATE INDEX IF NOT EXISTS ai_usage_customer_at ON ai_usage (customer_id, at);
ALTER TABLE ai_usage ENABLE ROW LEVEL SECURITY;

INSERT INTO accounts_migrations (version) VALUES (11) ON CONFLICT DO NOTHING;
```

- [ ] **Step 5: Implement `recordAiUsage` and update `migrate`**

`recordAiUsage` sends one multi-row `INSERT` through `withAccountsQuick`, and does nothing for an empty list. In `migrate`, change the three `10`s to `11`.

- [ ] **Step 6: Run again**

Same command. Expected: PASS, none skipped.

- [ ] **Step 7: Commit**

```bash
git add src/lib/monsoon/accounts src/lib/monsoon/connector/store.db.test.ts scripts/monsoon
git commit -m "feat(monsoon): ai_usage table (accounts version 11)"
```

### Task 3: Record every call

**Files:**
- Modify: `src/lib/monsoon/accounts/account.ts`, `src/lib/monsoon/testing/account.ts`, and the call sites below
- Test: `src/lib/monsoon/accounts/trial.db.test.ts`, `src/lib/monsoon/accounts/account.db.test.ts`, `src/lib/monsoon/testing/account.test.ts`, the route tests, `src/lib/monsoon/gmail/sync.test.ts`

**Interfaces:**
- Consumes: `aiRecorder`, `AiAction` (Task 1); `recordAiUsage` (Task 2).
- Produces: `Account.anthropic(opts: { timeout: number; action: AiAction }): Anthropic`.

| Call site | `action` |
|---|---|
| `src/app/api/monsoon/read/route.ts:57` | `read` |
| `src/app/api/monsoon/refine/route.ts:55` | `tidy` |
| `src/app/api/monsoon/ask/route.ts:303` | `ask` |
| `src/app/api/monsoon/research/route.ts:82` | `research` |
| `src/app/api/monsoon/todos/help/route.ts:66` and `:100` | `todo_help` |
| `src/app/api/monsoon/import/map/route.ts:46` | `import_map` |
| `src/lib/monsoon/gmail/sync.ts:237` | `email_summary` |

- [ ] **Step 1: Write the failing tests**

In `account.db.test.ts` and `trial.db.test.ts`, mock `next/server` so `after` stores its task, and stub `Anthropic.Messages.prototype.create` (or the global `fetch`, if the wrapper needs a real reply) with a reply carrying usage.

| File | Test name | Assertions |
|---|---|---|
| `account.db.test.ts` | `a call with the customer's own key is recorded as own` | After the task runs: one `ai_usage` row with this customer, `action = 'read'`, `key_source = 'own'` |
| `account.db.test.ts` | `two clients from one account make one write` | `after` called once for two `anthropic()` calls with `todo_help`; one row, `calls = 2` |
| `trial.db.test.ts` | `a call on the trial key is recorded as trial` | `key_source = 'trial'` |
| `account.db.test.ts` | `a missing table does not break the call` | With `ai_usage` dropped, the reply arrives and the task resolves; restore the table afterwards |

In each route test and in `sync.test.ts`, assert the label that call site passes, using the table above. To-do help asserts both of its calls.

- [ ] **Step 2: Run and see them fail**

Run: `npx vitest run src/lib/monsoon src/app/api/monsoon`
Expected: FAIL in the new tests only.

- [ ] **Step 3: Implement**

`buildAccount` makes one recorder: `aiRecorder((rows) => recordAiUsage(customer.id, rows))`. `anthropic()` wraps the client in both of its branches, `trial` in the trial branch and `own` in the other. `timeout`, `maxRetries` and the errors thrown stay as they are. Add the label at each call site, in `fakeAccount`, and in existing tests that call `anthropic({ timeout })`.

- [ ] **Step 4: Run the tests, the type check and the build**

Run: `npx vitest run src/lib/monsoon src/app/api/monsoon`, then `npx tsc --noEmit`, then `npm run build`
Expected: all pass. Then remove one label and run `npx tsc --noEmit` to see it fail, and put it back.

- [ ] **Step 5: Commit**

```bash
git add src
git commit -m "feat(monsoon): record AI usage for every action"
```

### Task 4: The `usage` report

**Files:**
- Modify: `scripts/monsoon/admin-commands.ts` (the `USAGE` list, after `ask-review`; a new `case "usage"`)
- Test: `scripts/monsoon/admin.db.test.ts`

**Interfaces:**
- Consumes: the `ai_usage` table.
- Produces: `usage [<code>] [--days <1-365>]`, default 30, read-only.

Output, in this order:

```
Last 30 days | all customers | estimated $1.84
research | 21 runs | avg $0.0520 | total $1.09 | 1.0 calls per run | searches avg 4.1 | runs by searches 0:0 1:1 2:3 3:4 4:4 5:3 6:6
ask | 260 runs | avg $0.0021 | total $0.55 | 2.8 calls per run
By customer
quantcloud | own key | $1.20
client-a | trial key | $0.64
```

- A run is one row. Actions and customers are sorted by total cost, highest first.
- Averages are over rows that have a cost. An action with none prints `avg n/a`.
- Per-run averages use 4 decimals and totals use 2.
- The search parts appear on the `research` line only. Counts above 6 are added to the `6` bucket.
- `| N failed calls` is added to an action's line when N is above 0.
- `N rows have no price on file.` is the last line when N is above 0.
- With a code, the first line names it in place of `all customers`, and only its rows count.
- With no rows: `No AI usage in the last 30 days.`

- [ ] **Step 1: Write the failing tests**

| Test name | Assertions |
|---|---|
| `usage totals each action and customer` | Seed two customers and three actions, `own` and `trial`; compare the full output with the exact expected lines |
| `usage shows how many searches research runs used` | Seed runs with 0, 3, 3 and 6 searches: line contains `searches avg 3.0` and `0:1 1:0 2:0 3:2 4:0 5:0 6:1` |
| `usage for one customer leaves the others out` | Other code absent; total matches |
| `usage ignores rows older than the window` | A row 31 days old is excluded by default and included with `--days 40` |
| `usage copes with failed calls and unpriced rows` | An action whose only row has `cost_usd` null prints `avg n/a`; `2 failed calls` appears; last line is `1 rows have no price on file.`; output has no `NaN` or `null` |
| `usage says so when there is nothing` | Exact text above |
| `usage refuses a bad --days or an unknown customer` | `--days 0`, `--days 366`, `--days x` and an unknown code each exit 1 with one line |

- [ ] **Step 2: Run and see them fail**

Run: `npx vitest run scripts/monsoon/admin.db.test.ts -t usage`
Expected: FAIL, unknown command.

- [ ] **Step 3: Implement the command**

Follow `ask-review` for structure and `gmail sync` for `--days` validation; the message is `--days must be a whole number from 1 to 365`. Use the existing `customer(code)` helper for the code. Cast sums to `float8` in SQL, because `pg` returns `NUMERIC` as text.

- [ ] **Step 4: Run everything**

Run: `npm test`, then `npx tsc --noEmit`
Expected: PASS. Compare any failure with a run on `main` before calling it unrelated.

- [ ] **Step 5: Commit**

```bash
git add scripts/monsoon
git commit -m "feat(monsoon): usage report in the admin tool"
```

---

## After the build (each step waits for Vincent's yes)

1. Run `migrate` on the live accounts database. It adds one table.
2. Merge to `main` and push, which deploys.
3. Run one of each main action on Vincent's account, run `usage quantcloud --days 1`, and compare with the Claude Console.
4. Record in the `monsoon-rain` ledger that its database block must become version 12, and that its new Claude calls (`src/app/api/monsoon/rain/work/route.ts`, `src/lib/monsoon/rain/route-steps.ts`) need an action label. A new label also needs adding to the `ai_usage` check.
5. After two weeks or 20 Research runs, read the report and decide on the search limit.
