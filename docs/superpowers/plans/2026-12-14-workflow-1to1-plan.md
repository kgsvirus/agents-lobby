# Workflow 1:1 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** One identity per unit of work, ownership that travels with the declared stage, a verdict record that an approval can cite, and a board that shows only what is in progress.

**Architecture:** Behaviours land on the existing `tasks` table first (matrix, bump matrix, stage ownership, verdicts, rejection), then the board reads the sprint's scope, and the task/backlog merge happens last as a one-way migration once everything works. The transition matrix is a typed table exported through `/api/tasks/meta`; nothing else may hard-code a transition.

**Tech Stack:** Node 24, Fastify, better-sqlite3 + drizzle migrations, vitest, Next static export.

**Spec:** `docs/superpowers/specs/2026-12-14-workflow-1to1-design.md`

## Global Constraints

- Approval stays bound to `(revision, implementation_ref)`; self-approval refused; human bypass audited (`D-D`).
- Bump fields after this plan: `title`, `description`, `implementation_ref`. Not `assignee`, not `phase`, not `tag_id`, not the backlog link. `acceptance_criteria` joins the list in Task 6, once the merged object carries the column (spec 4.4).
- Roles unchanged in capability; only messages change, and only per the allowlist diff already applied.
- ASCII only in documents and web copy.
- Before Task 6, every migration must be **additive or DDL-only with no row rewrite** (a nullable column, a new table, a trigger replacement) and **safe to apply on any restart** - the supervisor applies pending migrations whenever it restarts, so "not yet" is not a guarantee the platform can keep. Column drops, type changes and row rewrites stay forbidden until Task 6. Task 6's merge is the only destructive migration: written so an unattended restart cannot apply it, run with the server stopped, on a verified backup copy, with a named rollback point.
- Every implementation task runs in its own worktree; the canonical checkout stays on `main` and is only fast-forwarded.

## Review Focus

1. **A verdict or move racing another writer** - two agents acting on one task must not both win; the loser gets a refusal, never a half-applied pair.
2. **A verdict citing a stale pair** - a pass recorded for rev 3 must not satisfy a Done at rev 4; refusal, plainly.
3. **Carried items across the sprint boundary** - a carried item must stay visible and stay in exactly one board scope, never both and never neither.
4. **A deploy ref rewritten after approval** - allowed only inside `On-going`; after `For approval` it must be refused, not silently applied.
5. **Matrix and allowlist drift** - a declared handoff with no permitted message direction fails a test, not production.

---

### Task 1: Transition matrix as data, exported through meta

**Files:**
- Create: `server/src/modules/tasks/domain/stage-matrix.ts`
- Modify: `server/src/modules/tasks/application/task-service.ts` (move gate), `server/src/modules/tasks/presentation/routes.ts` (meta)
- Test: `server/test/stage-matrix.test.ts`

**Interfaces:**
- Produces: `PROFILES: Record<ItemType, ProfileName>` ('code' | 'docs' | 'ops'), `allowedTransitions(profile: ProfileName, phase: Phase, from: Status, to: Status): boolean`, `ownerRoleFor(profile, status): Role | null`, `stageEvidence(profile, from, to): EvidenceKind[]`, and `meta().stages` = `{ profile, phase, transitions: Array<{ from, to, ownerRole, evidence }> }`.
- Consumes: existing `Status`, `Phase`, `Capability` types.

- [ ] **Step 1: Write the failing test** - `stage-matrix.test.ts`: code profile allows `To do->On-going`, refuses `To do->For approval` (`stage_skipped`); docs profile refuses `Ready for testing` entirely (`stage_not_allowed`); ops profile allows the full walk; `allowedTransitions` returns false for an unknown type rather than guessing. **The drift test derives its pairs from the matrix's implementing role per profile, in both directions, and iterates that derived set** - never from a hand-declared list.
- [ ] **Step 2: Run it** - `npx vitest run server/test/stage-matrix.test.ts`; expect FAIL (module missing).
- [ ] **Step 3: Implement the matrix** with a single exported table; map every type in `/api/planning/meta` to a profile; an unmapped type is refused (`stage_not_allowed`) rather than defaulted.
- [ ] **Step 4: Wire the move gate** - `moveTask` asks `allowedTransitions` and throws `stage_skipped` / `stage_not_allowed` before the transaction and again inside it.
- [ ] **Step 5: Export it** - `GET /api/tasks/meta` gains `stages`.
- [ ] **Step 6: Verify** - `npx vitest run server/test/stage-matrix.test.ts server/test/tasks.test.ts`; `npx tsc -p server/tsconfig.json --noEmit`.
- [ ] **Step 7: Commit** - `feat (v1): transition matrix as data, exported through task meta`

### Task 2: Bump matrix shrinks to artifact fields

**Files:**
- Modify: `server/src/modules/tasks/application/task-service.ts` (updateTask, bump detection), `BOARD.md` (bump field list, line ~155)
- Create: `server/src/infrastructure/database/migrations/00NN_t18_artifact_bump_set.sql` - narrow `T18_revision_guard` to the artifact fields, both arms kept, old DDL in the comment as the documented reversal (DDL-only, no row rewrite; shipped as 0021)
- Test: `server/test/task-revision.test.ts`

**Interfaces:**
- Produces: `BUMP_FIELDS = ['title', 'description', 'implementation_ref'] as const` exported for tests and the web.

- [ ] **Step 1: Write the failing test** - changing `assignee` does not increment revision and does not stale an approval; changing `phase` likewise; changing `description` or `implementation_ref` increments revision and stales the approval; `title` increments.
- [ ] **Step 2: Run it** - expect FAIL on the assignee/phase cases.
- [ ] **Step 3: Implement** - derive bump from `BUMP_FIELDS` instead of the current inline list; keep one `updated` event per applied field.
- [ ] **Step 4: Update `BOARD.md`** with the new list and one sentence stating that ownership and phase changes do not invalidate an approval.
- [ ] **Step 5: Verify** - `npx vitest run server/test/task-revision.test.ts server/test/approvals.test.ts`.
- [ ] **Step 6: Commit** - `feat (v1): revision counts artifact changes, not ownership or phase`

### Task 3: Stage ownership and the handoff note

**Files:**
- Modify: `server/src/modules/tasks/application/task-service.ts` (moveTask), `server/src/infrastructure/database/migrations/00NN_tasks_handoff_note.sql` (new migration)
- Test: `server/test/stage-ownership.test.ts`

**Interfaces:**
- Produces: `handoff_note` column on `tasks` (nullable text); move accepts optional `note`; entering `Ready for testing` or `Testing` sets assignee to the project's `qa-reviewer`; entering `For approval` sets assignee `null`; entering `On-going` from `For approval` (rejection) sets the last `On-going` owner; the item payload returns `handoff_note`; **each declared transition carries the resulting phase in the matrix and the move applies it in the same transaction** (`nextPhase(profile, from, to): Phase | null`, null meaning unchanged), so phase advances with status as the spec requires (4.3).
- Consumes: `ownerRoleFor` from Task 1.

- [ ] **Step 1: Write the failing test** - a move to `Ready for testing` assigns the qa-reviewer and moves a phase-4 code item to phase 5; to `For approval` leaves it unassigned; the note is stored and returned; a transition with no note where one is required is refused (`handoff_note_required`); a docs-profile item keeps its phase through `On-going -> For approval`.
- [ ] **Step 2: Run it** - expect FAIL.
- [ ] **Step 3: Migration** - add the column, no data change; `npm run db:generate` reports no diff.
- [ ] **Step 4: Implement** - apply owner-role mapping and the declared phase advance inside the same transaction as the status write; write the note and a `handed_off` event in the same transaction.
- [ ] **Step 5: Verify** - `npx vitest run server/test/stage-ownership.test.ts`; `npm run db:generate`.
- [ ] **Step 6: Commit** - `feat (v1): stage transitions own the assignee and record the handoff note`

### Task 4: Verdicts, and a rejection that returns the item

**Files:**
- Create: `server/src/modules/verdicts/**` (domain, repository, service, routes), `server/src/infrastructure/database/migrations/00NN_task_verdicts.sql`
- Modify: `server/src/modules/approvals/application/approval-service.ts` (cite a verdict)
- Test: `server/test/verdicts.test.ts`, `server/test/rejection.test.ts`

**Interfaces:**
- Produces: `POST /api/tasks/:id/verdicts` body `{ decision: 'pass'|'fail', revision, implementation_ref, criteria: Array<{ criterion: string, passed: boolean, evidence: string }>, notes }`; append-only `task_verdicts` rows; a `fail` performs the rejection in one act (records the verdict, records a `rejected` approval for the pair, moves to `On-going`, assigns the last `On-going` owner, writes the verdict as the handoff note); `POST /api/tasks/:id/approvals` gains optional `verdict_id`, refused (`verdict_required` / `verdict_mismatch`) when absent or bound to another pair.
- Consumes: Task 3's `handoff_note`.

- [ ] **Step 1: Write the failing test** - a pass for the current pair lets `For approval -> Done` succeed citing it; a fail returns the item to `On-going` in one call with the verdict as the note; the same pair can never be approved after a fail (`approval_rejected`); an approval citing a verdict from another revision is refused (`verdict_mismatch`).
- [ ] **Step 2: Run it** - expect FAIL.
- [ ] **Step 3: Migration** - `task_verdicts` (id, task_id, revision, implementation_ref_norm, decision, criteria_json, notes, actor, actor_kind, ts) with a unique index on `(task_id, revision, implementation_ref_norm, decision)`.
- [ ] **Step 4: Implement** the service and routes; the fail path runs verdict + approval rejection + move + note in one transaction.
- [ ] **Step 5: Verify** - `npx vitest run server/test/verdicts.test.ts server/test/rejection.test.ts server/test/approvals.test.ts`.
- [ ] **Step 6: Commit** - `feat (v1): verdict records and a one-act rejection that returns the item`

### Task 5: The board shows sprint scope, carried items, owner role, queues

**Files:**
- Modify: `web/src/components/FlowBoard.tsx`, `web/src/components/ProjectDetail.tsx`, `web/src/lib/tasks.ts`, `web/src/components/CoordinationPanel.tsx` (review queue)
- Test: `web/test/board-scope.test.tsx`, `web/test/card-owner-role.test.tsx`

**Interfaces:**
- Consumes: `stages` from meta; item payload `handoff_note`, `assignee`, `assignee_role`.

- [ ] **Step 1: Write the failing test** - the board lists the active sprint's items plus carried items and nothing from an unstarted sprint; a card shows `phase / status / owner (role)`; an unowned `For approval` card appears in the review queue.
- [ ] **Step 2: Run it** - `npx vitest run web/test/board-scope.test.tsx`.
- [ ] **Step 3: Implement** the scope query and the card fields; the review queue is derived from status, never from assignment.
- [ ] **Step 4: Verify** - `npx vitest run web`; `npx tsc -p web/tsconfig.json --noEmit`; `npm run build -w web`.
- [ ] **Step 5: Commit** - `feat (v1): board scope, owner role on cards, and the approval queue`

### Task 6: One object - the merge (migration, last)

**Files:**
- Create: `server/src/infrastructure/database/migrations/00NN_merge_tasks_into_items.sql`
- Modify: planning/tasks repositories, `server/src/modules/tasks/presentation/routes.ts` (read the item id)
- Test: `server/test/merge-migration.test.ts`

**Interfaces:**
- Produces: canonical id = `backlog_items.id`; approvals, events, verdicts and deliveries re-pointed; a mapping table kept for audit.

- [ ] **Step 1: Write the failing test** - on a copy of a backup, every linked pair collapses to one row with the item's id, the approval count is unchanged, every `task_events` row still resolves, and the three orphan tasks are either derived or archived by the documented rule.
- [ ] **Step 2: Run it** - against a backup copy, never the live file.
- [ ] **Step 3: Migration** - one-way, transactional, with the rollback point named in the migration comment.
- [ ] **Step 4: Verify** - full server + web suites, `PRAGMA foreign_key_check`, `PRAGMA integrity_check`, and a live round-trip on the deployed build.
- [ ] **Step 5: Commit** - `feat (v1): one identity per work item, tasks merged into backlog items`
