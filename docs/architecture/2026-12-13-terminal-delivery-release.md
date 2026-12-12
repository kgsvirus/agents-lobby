# Terminal-delivery correction - release record

Date: 2026-12-13 07:12 +08
Release commit: `7ba3403` (tree `6210a4f`), fast-forward from `720ceb9`.

## Defect

The scan found that delivery to a **Done** task was accepted
(`task_deliveries` id 2, task 6, created 2026-12-12T22:27:46Z), the prompt was
queued, and the Coordination panel listed Done tasks in its delivery picker.

## Correction

- **[code]** The delivery insert is now conditional:
  `INSERT INTO task_deliveries ... SELECT ... WHERE EXISTS (SELECT 1 FROM tasks
  WHERE id = ? AND status <> 'Done')`. A task completion is ordered either before
  the insert (0 rows; 409 `task_terminal`) or after it (the delivery was valid
  when created). The service keeps the fast pre-check and maps a 0-row insert to
  `task_terminal` (or `task_not_found` when the task vanished).
- **[code]** The UI filters `status !== 'Done'` from the picker and shows the API
  refusal when a selected task became terminal after the list loaded.
- Tests: delivery to an active task still accepted; Done refused with no row and
  no prompt; the store-level conditional insert refuses a Done task; the panel
  excludes a Done task from the fixture and surfaces `task_terminal`. The UI
  test is load-bearing (removing the filter fails it).

No migration, no capability change, no authorization change.

## TaskFlow path normalization

`registered_projects` id 2 stored the legacy relative path `projects\TaskFlow`.
It was updated once, in place, while the runtime was stopped, to
`E:\DEVELOPMENT\AI\PROJECTS\Agents-Lobby\projects\TaskFlow`. Project identity,
id, membership, tasks and reports are unchanged. No current code path can write
a relative path (registration requires an exact match against the offered,
absolute paths); a characterization test pins that behaviour.

## Deployment

1. Supervisor disabled and stopped; no listener or node process.
2. Fresh backup: `.archives/terminal-fix-deploy/dev-pre-terminal-fix-20261213T071046.db`
   (8,445,952 bytes, sha256
   `760676097cf42d63e32d601021bfff1735efb5cc7167e5d012973fcc9782e026`),
   18 migrations, integrity ok, FK 0.
3. Path update applied while stopped; integrity ok, FK 0.
4. Checkout `7ba3403`, `web/out` rebuilt (`Exporting (2/2)`), supervisor started.
5. Verified: ready/health 200; 18 migrations; `deliver` to Done task 6 returns
   **409** with no new delivery row (still 2); projects list shows absolute paths;
   reporting and portfolio agree; tasks 2, approvals 2, sprint 1, review 1,
   retrospective 1, analytics unchanged.

## Rollback

- Code: previous commit `720ceb9`; no migration difference; the normalized path
  is compatible with both versions (the path is metadata; no filesystem
  resolution depends on it today).
- Database: the only write outside the app is the one-row path update; the
  pre-deploy backup is the recovery point. Restoring it would also roll back any
  later writes, so prefer a code rollback unless data damage is found.
