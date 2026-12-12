# P0.4 - 0010 Commit Manifest and Execution Plan

Date: 2026-12-10

Status: **PREPARATION ONLY. NOTHING COMMITTED OR APPLIED.**

Scope: the first authorised repository operation - committing the `0010` coordination-foundation migration and
the files it depends on. Prepared from a read-only inspection of the worktree at `dc0a240e`.

## 1. Files in the commit (five)

| # | File | Git state | Lines | SHA-256 |
|---|---|---|---|---|
| 1 | `server/src/infrastructure/database/migrations/0010_large_maelstrom.sql` | new (untracked) | 141 | `42e8f76c35b796df926a258bd4c6963fdccca51112860796a34e3f74e3cbd543` |
| 2 | `server/src/infrastructure/database/migrations/meta/0010_snapshot.json` | new (untracked) | 1512 | `866e97ceecea46b00b03e4dcd02eed8f056a3252046ab0a90ec75c102b6be242` |
| 3 | `server/src/infrastructure/database/migrations/meta/_journal.json` | modified | 83 | `9b3e33c92073db40eed2c7cec0e942c76dc0bc254bda0fbb50c644b038f00864` |
| 4 | `server/src/infrastructure/database/schema.ts` | modified | 367 | `add9483716266d015c6bc0cf6ff2bff337284f122be25116be9a05bf094dc6fe` |
| 5 | `server/src/modules/tasks/infrastructure/seed.ts` | modified | 36 | `43af752e337434ea7ca2e78d6ea15ae35ec4d43ed49f3b27c73681c7b115a248` |

**Note 1 - `seed.ts` is not optional.** It was changed in P0.1 from an empty-table check to a `hasHuman`
check (`seed.ts:24-32`), precisely because `0010` inserts the `system` role first
(`0010:141`). Without this change, a fresh database would see a non-empty `role_permissions` after the
migration and skip every other role, leaving only `system` permissions. The coupling is documented in the
source comment itself: "The coordination migration inserts `system` before this seed runs; an empty-table
check would skip every other role on a fresh database."

Nothing else is required for the migration to be valid, applicable and coherent.

## 2. Verification against the accepted P0.1 evidence

| Check | Evidence says | Current file | Result |
|---|---|---|---|
| Number / tag | `0010` / `0010_large_maelstrom` | same | match |
| Journal entries | 11 (10 before, 1 new) | 11, last entry `idx=10 tag=0010_large_maelstrom` | match |
| Previous migration | `0009_task_project_id` | journal `idx=9` | match |
| Tables created | 5 coordination tables | 5 `CREATE TABLE` | match |
| Indexes | the coordination index set | 11 `CREATE INDEX` | consistent |
| Role delta | +2 rows (`system`: read, comment) | `INSERT OR IGNORE ... ('system','read'),('system','comment')` | match |
| Schema parity | five coordination tables in `schema.ts` | 5 declarations (`:181, :265, :290, :320, :348`) | match |
| Apply mechanism | `runMigrations` at server startup | `app.ts:85` | match |
| Down migration | none; rollback is restore | no down file | match |
| P0.4 leakage | none | `cancelled_by` / `cancel_reason` occurrences in `0010` and `schema.ts`: **0** | pass |

**Discrepancy found, not a blocker.** The P0.1 migration evidence records SHA-256
`c1c21d90be89ff3da36bf0ea421c504633c6d9b61dec5c811ae3f24b2d007950`, and the current `0010` file hashes to
`42e8f76c...`. They are different objects: `c1c21d90` is the **backup database file** listed in the evidence's
section 2, not the SQL file. The P0.1 evidence therefore does **not** bind the migration file's hash, so
"matches the accepted P0.1 evidence" must rest on the structural checks above rather than on a recorded file
digest. That is a real gap in the evidence, worth knowing, and it does not indicate a changed file: the
journal, tag, table count, index count, role delta and the absence of P0.4 columns all match what P0.1
recorded.

## 3. Explicit exclusions

Everything else in the worktree stays uncommitted: the coordination module and its tests (P0.1 application
code, a follow-up commit), `app.ts` (P0.2/P0.3 wiring), the chat and events changes (P0.2), the correlation
work (P0.3), all P0.4 documents and any P0.4 code, the web changes, and `web/tsconfig.tsbuildinfo` (a build
artefact).

Reason: the commit must be one coherent, reversible unit. The migration plus the schema it defines plus the
seed that depends on it is the smallest such unit. Mixing P0.2/P0.3/P0.4 code would make the commit
un-reviewable and its rollback ambiguous.

## 4. Execution plan (for the owner's authorisation; not executed)

1. **Confirm the hashes** in section 1 against the worktree. Any difference stops the commit.
2. **Clean-checkout verification (blocking).** Create a temporary worktree at `dc0a240e`, copy in exactly the
   five files, and run the full suite there. This is the only way to know the suite stays green: the working
   worktree also contains P0.2/P0.3/P0.4 code, so a run in place proves nothing about this commit. If the old
   tests assert a fixed role count or table list, this step will find it.
3. **Stage explicitly**, one path at a time; never `git add -A`.
4. **Verify the staged set**: `git diff --cached --stat` shows exactly five files; `git diff --cached` contains
   no `cancelled_by`, no `cancel_reason`, no `message.delivery`, no `coordination.delivery_changed`.
5. **Commit** with a message in the project's format, proposed:
   `feat (v1): coordination foundation migration 0010`.
6. **Do not push.**
7. **Application is a separate authorisation and is coupled to startup.** `runMigrations` runs at server
   start (`app.ts:85`), so the migration applies the first time the new code starts. There is no separate
   apply step to schedule afterwards; the safety step is before that start:
   a. take a backup with the SQLite online backup API from a read-only connection, as P0.1 did;
   b. start on a **copy** of the canonical database, verify migration count 11, five tables present,
      `role_permissions` = 41 with `system` read/comment, `PRAGMA integrity_check` = ok, message counts unchanged;
   c. only then start against the canonical database.
8. **Rollback** is a restore from the step 7a backup. There is no down migration by design.
9. **Post-start verification**: `/api/ready` returns 200; the five tables exist; the role count is 41;
   no coordination behaviour runs yet because none of its code is committed.

## 5. Blockers and open questions

| # | Item | Status |
|---|---|---|
| 1 | Clean-checkout suite verification (step 2) has not been run; the mixed worktree cannot substitute | **Blocking for the commit**; needs a temporary worktree, which is a repository operation and therefore part of the authorisation |
| 2 | The P0.1 evidence does not bind the SQL file hash | Not blocking; structural checks pass, and the gap is recorded |
| 3 | Applying `0010` changes the canonical database for the first time in this programme | Not blocking; the backup-plus-copy procedure in step 7 is the control |
| 4 | `seed.ts` must ride with the migration or a fresh database seeds only `system` | Not blocking; it is in the manifest |

## 6. Exact next authorisation required

One instruction covering: (a) creating the temporary worktree and running the suite for step 2; (b) staging and
committing the five files with the proposed message; (c) the backup-plus-copy application rehearsal against a
copy of the canonical database. Pushing, deploying and starting against the canonical database remain separate
and unrequested.

## 7. Change history

- 2026-12-10: Initial manifest. Five files, structural verification against P0.1 evidence, one evidence gap,
  one blocking pre-check, apply-at-startup coupling documented.
