# Send-only reporting Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Remove `[message received]`: a peer reports to the boss with one `/send` when its task is done (or when it needs a decision), and nothing else the peer writes reaches the boss.

**Architecture:** Delete the boss-wake machinery (wake prompt, unread slice, bookmark, coalescing) and stop archiving agent session replies. The boss is reached only by an explicit prompt: `Human: ...` from the dashboard, `Peer <name>: ...` from a peer's `/send`. The boss's own answers to the human stay captured, but per TURN (last text part) so narration is not a chat row. The report's completeness is a documented contract in `PROTOCOL.md` plus the orchestrator instruction files.

**Tech Stack:** TypeScript, Fastify, better-sqlite3, zod, vitest. No new dependencies.

**Spec:** this plan (design agreed in conversation, 2026-11-22). Evidence: `.data/messages.db` - 329 boss->human rows vs 162 human->boss (duplicate acks and narration), peer rows including step narration, and rows 486/487 showing one peer turn producing an ack plus a `/send` body.

## Global Constraints

- Tests first: every task starts with a failing test, watches it fail, then implements.
- No agent is messaged as part of this work (send gate); the rule reaches running agents through their instruction file.
- The dashboard keeps working: SSE `message.created` frames are unaffected.
- Memory and docs use ASCII punctuation only (hyphen, `->`).
- Commits: `feat|fix|docs|chore (v1): <summary>`, one scope per commit.

## Review Focus

- **A peer that finishes without `/send`** - silence is the intended outcome, not a bug; no fallback capture may resurrect it.
- **A `/send` addressed to the boss that fails to deliver** - the row is archived with `delivery_state = 0` and the startup reconciliation retries it once (`#reconcileDeliveries`); that path must keep working without the wake.
- **The boss's own multi-part turn** - one row, the last part; an interrupted turn keeps every part joined.
- **The legacy `/webhook`** - rows with `to: null` continue to be archived but wake nobody.
- **A peer replying to a direct human message** - no longer archived (it is not a lobby message); the peer must `/send` to `human` if the human should see it.

---

### Task 1: Delete the boss wake

**Files:**
- Modify: `server/src/modules/chat/application/chat-service.ts` (wake methods, call sites)
- Modify: `server/src/integrations/opencode/prompts.ts` (delete the wake text format)
- Modify: `server/src/integrations/opencode/index.ts` (export surface)
- Modify: `server/src/modules/chat/domain/message.ts` (`wakeSliceRows`)
- Modify: `server/src/app.ts` (wake helpers)
- Modify: `server/src/modules/chat/application/ports.ts` (`unread` / `markSeen` / `hasPendingUserInput`)
- Test: `server/test/chat-wake.test.ts`, `server/test/chat-wake-race.test.ts` (delete), `server/test/chat-routes.test.ts`

**Interfaces:**
- Consumes: nothing new.
- Produces: none. After this task `ChatService` has no `wakeBoss`, no `unread`/`markSeen` port use, and `prompts.ts` exports only `createPromptPort` / `OpenCodePromptPort`.

- [ ] **Step 1: Write the failing test** in `server/test/chat-routes.test.ts`

```ts
it('a boss-addressed reply delivers no wake prompt', async () => {
  await chat.handleEvent(reply('greg', 'ses_greg', 'report'));
  expect(fake.promptCalls).toEqual([]); // no `[message received]` prompt, ever
});
```

- [ ] **Step 2: Run it and watch it fail**

Run: `npx vitest run server/test/chat-routes.test.ts`
Expected: FAIL - a wake prompt was recorded.

- [ ] **Step 3: Delete the wake path**

Remove `wakeBoss`, `#wakeChain`, `#wakeAttempt`; the calls at the reply branch and in `webhookMessage`; `WAKE_PROMPT`, `composeWakePrompt`, `formatWakeLine`, `parseWakeLine` and their exports; `wakeSliceRows`; the `unread` / `markSeen` / `hasPendingUserInput` port members and their implementations; the wake-echo guard in the inbox branch. Delete `chat-wake.test.ts` and `chat-wake-race.test.ts`; drop wake assertions elsewhere.

- [ ] **Step 4: Run the suite**

Run: `npx vitest run server/test` and `npx tsc --noEmit -p server/tsconfig.json`
Expected: PASS, tsc clean, no reference to a wake symbol remains (`Select-String -Path 'server/src' -Recurse -Pattern 'WAKE_PROMPT|wakeBoss|wakeSlice'` returns nothing).

- [ ] **Step 5: Commit**

```bash
git add -A server/
git commit -m "feat (v1): drop the boss wake prompt"
```

---

### Task 2: Stop archiving agent session replies

**Files:**
- Modify: `server/src/modules/chat/application/chat-service.ts` (reply branch, peer suppression/attribution)
- Modify: `server/src/modules/chat/infrastructure/message-repository.ts`, `ports.ts` (remove suppression/attribution storage use)
- Test: `server/test/chat-peer-capture.test.ts`, `server/test/chat-routing.test.ts`

**Interfaces:**
- Consumes: Task 1's removed wake.
- Produces: the reply branch archives ONLY when `event.from === 'boss'`; every other reply is dropped.

- [ ] **Step 1: Write the failing tests**

```ts
it('does not archive an agent reply', async () => {
  await chat.handleEvent(reply('greg', 'ses_greg', 'done - report sent by /send'));
  await chat.flushTurn('ses_greg');
  expect(rows()).toHaveLength(0);
});

it('still archives the boss reply to the human', async () => {
  await chat.handleEvent(reply('boss', 'ses_boss', 'here is the answer'));
  await chat.flushTurn('ses_boss');
  expect(rows().map((r) => [r.from, r.to, r.body])).toEqual([['boss', 'human', 'here is the answer']]);
});
```

- [ ] **Step 2: Run and watch fail**

Run: `npx vitest run server/test/chat-peer-capture.test.ts server/test/chat-routing.test.ts`
Expected: FAIL - the agent reply is archived.

- [ ] **Step 3: Implement**

In the reply branch, keep only the boss path (`#save({from:'boss', to:'human', ...})`). Delete the peer suppression check (`isCaptureSuppressed`), the armed/unarmed bookkeeping, `#pendingReplyTo` and its parse-based attribution, and any now-unused repository methods. Keep the `capture_suppressed` column in the schema (no migration churn) but write nothing to it.

- [ ] **Step 4: Run the suite**

Run: `npx vitest run server/test` and `npx tsc --noEmit -p server/tsconfig.json`
Expected: PASS; `Select-String -Path 'server/src' -Recurse -Pattern 'pendingReplyTo|captureSuppressed|parsePromptSender'` returns nothing.

- [ ] **Step 5: Commit**

```bash
git add -A server/
git commit -m "feat (v1): archive only the boss's own replies"
```

---

### Task 3: One row per boss turn

**Files:**
- Modify: `server/src/modules/chat/application/chat-service.ts` (reply buffer + `flushTurn`)
- Modify: `server/src/app.ts` (flush on turn-end activity)
- Test: `server/test/chat-routing.test.ts`

**Interfaces:**
- Consumes: `NormalizedEvent` reply events, `#save`.
- Produces: `async flushTurn(sessionId: string): Promise<void>` - archives at most one row for the turn; idempotent.

- [ ] **Step 1: Write the failing tests**

```ts
it('archives one row per turn and keeps the last part', async () => {
  await chat.handleEvent(reply('boss', 'ses_boss', 'Checking the files:'));
  await chat.handleEvent(reply('boss', 'ses_boss', 'Found it - the wake is the leak.'));
  expect(rows()).toHaveLength(0);
  await chat.flushTurn('ses_boss');
  expect(rows().map((r) => r.body)).toEqual(['Found it - the wake is the leak.']);
});

it('an interrupted turn keeps every part in one row', async () => {
  await chat.handleEvent(reply('boss', 'ses_boss', 'Cause: capture at every segment.'));
  await chat.handleEvent(reply('boss', 'ses_boss', 'Fix: buffer until the turn ends.'));
  await chat.flushTurn('ses_boss', 'interrupted');
  expect(rows().map((r) => r.body)).toEqual(['Cause: capture at every segment.\nFix: buffer until the turn ends.']);
});

it('flush is idempotent', async () => {
  await chat.handleEvent(reply('boss', 'ses_boss', 'answer'));
  await chat.flushTurn('ses_boss');
  await chat.flushTurn('ses_boss');
  expect(rows()).toHaveLength(1);
});
```

- [ ] **Step 2: Run and watch fail**

Run: `npx vitest run server/test/chat-routing.test.ts`
Expected: FAIL - `flushTurn is not a function`; rows exist before flush.

- [ ] **Step 3: Implement**

`flushTurn(sessionId: string, outcome: 'succeeded' | 'interrupted' = 'succeeded')`: take and clear the buffer for the session, then `#save` one row - the last part on `succeeded`, all parts joined with `\n` on `interrupted`. Add `outcome?: 'succeeded' | 'failed' | 'interrupted'` to the `activity` NormalizedEvent in `events.ts` (set from the event type), and in `app.ts` call `flushTurn(event.sessionId, event.outcome === 'succeeded' ? 'succeeded' : 'interrupted')` when `phase === 'done'`.

- [ ] **Step 4: Run the suite**

Run: `npx vitest run server/test` and `npx tsc --noEmit -p server/tsconfig.json`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add -A server/
git commit -m "feat (v1): one chat row per boss turn"
```

---

### Task 4: The report contract

**Files:**
- Modify: `PROTOCOL.md` (canonical rule)
- Modify: `.placeholder/agent/coordinator.md`, `.placeholder/agent/scrum-master.md` (one identical line each - the source for every NEW project)
- Modify: `projects/TaskFlow/.opencode/agents/coordinator.md`
- Modify: `projects/TaskFlow-main-integration/.opencode/agents/coordinator.md`
- Modify: `projects/ImmigApp/.opencode/agents/coordinator.md`

Every orchestrator instruction file gets it, not TaskFlow only: the two templates for new projects and the three live orchestrator files for the running ones. `developer.md` / `reviewer.md` are subagents of their coordinator and do not report to the boss, so they are not touched.

**Interfaces:**
- Consumes: nothing.
- Produces: the wording Tasks 5 references.

- [ ] **Step 1: PROTOCOL.md - replace the reply-in-session contract**

```md
## Reporting to the boss

When your task is done, report it with ONE `/send` to `boss` - not an
in-session reply, and not both. Make the report self-contained, because it is
all the boss receives: what was asked, what you did (the files, commits or
paths that matter), the outcome (done / blocked / needs a decision), and what
you need from the boss. No step-by-step narration and no "received" ack for a
short task; for a long task one ack is allowed, then silence until the report.
The lobby does not capture your session - if you do not send, the boss never
learns the outcome.
```

- [ ] **Step 2: One line in every orchestrator instruction file**

Same sentence in all five: `.placeholder/agent/coordinator.md`, `.placeholder/agent/scrum-master.md`, `projects/TaskFlow/.opencode/agents/coordinator.md`, `projects/TaskFlow-main-integration/.opencode/agents/coordinator.md`, `projects/ImmigApp/.opencode/agents/coordinator.md` - in the live files under `## Lobby communication`; in the templates append it as the last bullet of the existing agent-behavior section (they carry no lobby section, D31).

```md
- Report to `boss` with ONE self-contained `/send` per task (what was asked, what you did, outcome, what you need); no in-session report, no narration, one ack only for long tasks.
```

- [ ] **Step 3: Verify all six files carry the same sentence**

Run: `Select-String -Path 'PROTOCOL.md','.placeholder/agent/coordinator.md','.placeholder/agent/scrum-master.md','projects/TaskFlow/.opencode/agents/coordinator.md','projects/TaskFlow-main-integration/.opencode/agents/coordinator.md','projects/ImmigApp/.opencode/agents/coordinator.md' -Pattern 'self-contained'`
Expected: exactly one hit per file.

- [ ] **Step 4: Commit (lobby files only - TaskFlow's file is the human's protected working tree)**

```bash
git add PROTOCOL.md .placeholder/agent/coordinator.md .placeholder/agent/scrum-master.md
git commit -m "docs (v1): send-only reporting contract"
```

TaskFlow's and ImmigApp's `coordinator.md` are edited but NOT committed here: TaskFlow's is one of the six protected files, and `projects/` is the lobby's gitignored workstation folder.

---

### Task 5: Documentation sync

**Files:**
- Modify: `.opencode/agents/boss.md` (delete the Wake trigger section)
- Modify: `README.md` (event-driven bullet, wake references, visibility note)
- Modify: `server/README.md` (wake-slice filter, webhook wake, capture policy)
- Modify: `.memory/boss/decision-log.md` (new decision)

**Interfaces:**
- Consumes: Tasks 1-4.
- Produces: nothing.

- [ ] **Step 1: `boss.md`**

Delete the whole `## Wake trigger` section. Replace the relay bullet with:

```md
- Routine traffic (ACKs, tests, "no reply needed"): one short line - what
  arrived and from whom. Never answer the same report twice.
```

- [ ] **Step 2: README + server/README**

Anywhere the wake or the unread slice is described, replace it with: the boss is prompted directly by `Human:` / `Peer <name>:` messages; there is no wake prompt, no unread slice, and agent session replies are not archived.

- [ ] **Step 3: Decision log**

```md
- **D42** Send-only reporting (supersedes the wake rule in D28 and the
  in-session reply capture in D13/D18): a peer reports to the boss with ONE
  self-contained `/send` when its task is done or when it needs a decision.
  The boss is reached only by an explicit prompt (`Human:`, `Peer <name>:`) -
  no `[message received]` wake, no unread slice, no bookmark. Agent session
  replies are NOT archived; the boss's own replies are, one row per turn (the
  last text part; an interrupted turn keeps every part). - approved
```

- [ ] **Step 4: Verify and commit**

Run: `Select-String -Path 'README.md','server/README.md','.opencode/agents/boss.md','.memory/boss/decision-log.md' -Pattern 'message received|unread slice|wake'`
Expected: no hit that still describes the removed behaviour.

```bash
git add README.md server/README.md .opencode/agents/boss.md .memory/boss/decision-log.md
git commit -m "docs (v1): remove the wake contract from the docs"
```

---

### Task 6: Live verification

**Files:** none (read-only).

- [ ] **Step 1: Start the server and delegate one small task to a peer**

Run: `npm start`, send one task, watch what arrives.

- [ ] **Step 2: Measure**

```powershell
node -e "const D=require('./node_modules/better-sqlite3');const db=new D('.data/messages.db',{readonly:true});for(const r of db.prepare('SELECT id,ts,sender,receiver,substr(body,1,70) b FROM messages ORDER BY id DESC LIMIT 20').all().reverse())console.log(r.id,r.ts.slice(11,19),r.sender+'->'+r.receiver,JSON.stringify(r.b))"
```

Expected: one `peer -> boss` row (the report), one `boss -> human` row (the relay), no narration rows, no `[message received]` prompt in the server log.

- [ ] **Step 3: Report the result to the human.** No commit.

---

## Self-Review

- Coverage: wake removed (Task 1), agent capture removed (Task 2), boss per-turn capture (Task 3), report contract in all three instruction files (Task 4), docs (Task 5), live proof (Task 6).
- Type consistency: `flushTurn(sessionId, outcome?)` is the only new interface across Tasks 1-3.
- Known gap left visible: the three live project `coordinator.md` edits are uncommitted by design (protected file / gitignored `projects/`); their content survives until the file is regenerated, at which point the template carries the same line.
