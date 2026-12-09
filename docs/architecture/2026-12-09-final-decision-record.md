# Final Decision Record and Implementation Sequence

Date: 2026-12-09
Status: planning only. No source, schema, migration, configuration, agent instruction or runtime data
was modified. No commit, no push. Implementation is not authorized by this document.

Supersedes: the open questions in Addendum 2, section 10 (all three). Resolves the five clarifications
requested after Addendum 2. The three-gate roadmap, the estimates and every previously accepted
decision stand.

Evidence marks: **[F]** verified, **[A]** assumption, **[R]** recommendation, **[LOCKED]** accepted by
the human and not to be reopened.

---

## 1. Locked decisions carried forward

| ID | Decision | State |
|---|---|---|
| D-A | Migrate `tasks.project` to `project_id` in P0; the wire keeps `project` as a name | LOCKED |
| D-E | Cross-project authorization in P0, every by-id path, capabilities plus membership as two gates | LOCKED |
| D-D | Approval required for every transition into `Done`, revision-bound, human override audited | LOCKED |
| D-G | Minimal backlog write UI in P1 | LOCKED |
| D-H | Agent-operated delivery is Gate 2; presence is not required for delivery | LOCKED |
| D-I | `plan` capability: human, boss, scrum-master | LOCKED |
| D-K | Presence deferred to Gate 3 | LOCKED |
| D-M | No scheduler | LOCKED |
| D-N | Registry gains optional `projects: string[]`; membership derived per request | LOCKED |
| D-O | SSE stays open on loopback, documented, with seven authentication triggers | LOCKED |

---

## 2. Final rulings

### 2.1 Boss override - human only [LOCKED]

- The override endpoint accepts `kind = human` only. A boss token gets `403 human_only`.
- The boss retains normal approval: it may approve another principal's task under the same rules as
  any approver (current approval, matching revision and implementation ref).
- Separation of duties applies to the boss like any agent: it cannot approve a task it created or is
  assigned to. If it is both, the human override is the only bypass.
- No configuration flag widens this. Widening it later is a new decision, not a setting.

### 2.2 Unregistered membership warnings - once per issue, off the request path

**[R] Two mechanisms, one line each:**

1. **Startup scan.** One `readSync()` at startup checks every agent's effective membership against
   the registered project names and logs one `console.warn` per issue:
   `[membership] agent Sumit lists unregistered project "TaskFlow-2"`.
2. **Runtime memo.** An in-memory `Set<string>` keyed by `issue|agent|project` is consulted when
   membership is resolved. A new issue that appears after startup is logged once and the key is added.
   Nothing is logged on subsequent requests.

**[R] No persistence.** The set resets on restart, which re-runs the startup scan; this is intentional
because it costs nothing and avoids a warnings table.

**[F] Why the rule can be added without per-request noise:** the registry is re-read per call, so a
runtime edit is visible immediately; the memo sits beside it and suppresses repeats.

### 2.3 Dead-letter UI - Agents tab, not Settings [LOCKED]

- The Agents tab gains a **Deliveries** panel: counts by state (`pending`, `sending`, `sent`, `dead`,
  `superseded`), then the dead rows with delivery key, recipient, task, attempts, last error and age.
- One action per dead row: **Requeue** (two-step confirm), which calls the human-only endpoint with
  the same delivery key and resets attempts.
- Fetch on tab open and after a requeue; no new SSE event, no polling loop. The panel is operational,
  so it lives with the agents, not with configuration.
- Settings keeps Tags and Roles only. No delivery configuration is added to it.
- Server: `GET /api/office/notifications?state=dead` and
  `POST /api/office/notifications/:key/requeue`, both `requireHuman`, no new capability.

### 2.4 Duplicate execution safety - the board is the lock, the notification is a hint

**[F] What already exists:** a move is a compare-and-swap on `expected_status`
(`task-service.ts:279`), and a task always starts at `To do`. A second claim of the same task gets
`409 status_conflict` and is not applied. That is a work lock, already tested.

**[R] Three layers, no new table:**

1. **Claim before work (normative).** An agent starts work by claiming the task:
   `POST /api/tasks/:id/move {to_status: "On-going", expected_status: "To do"}`. A conflict means
   another turn or session already claimed it; the agent stops. This is written into `BOARD.md` and
   `PROTOCOL.md` as the first rule of a notification.
2. **Actionability rule (normative).** On any notification, read the task. Act only when it is
   assigned to the caller and its status is `To do` (unclaimed). If it is `On-going`, `Ready for
   testing`, `Testing`, `For approval` or `Done`, do not start or restart work; report only if the
   caller believes it is stalled.
3. **Pre-send supersede (server).** The outbox stores `snapshot_status` and `snapshot_assignee`.
   Immediately before prompting, the worker re-reads the task and marks the row `superseded`
   (terminal, no prompt) when: the task is gone, the assignee changed, or the status no longer equals
   the snapshot. This is what turns most duplicates into no-ops: a lease-expiry resend after the agent
   claimed or completed the task never reaches the agent.

**[A] The race that remains:** the worker checks, then the agent claims, then a duplicate is delivered.
It is harmless because the duplicate's actionability rule sees a non-`To do` status. The design does
not promise duplicate *messages*; it promises no duplicate *work*.

**[A] The only hole:** an agent that does work without claiming. The board cannot defend against that,
so the claim rule is contractual, checked in `BOARD.md`, and exercised in the Gate 2 scripted-agent
test (duplicate prompt, one claim, one work start).

**[R] What this deliberately does not add:** no `task_claims` table, no claim endpoint, no lock
timeout, no heartbeat. `task_events` already records who moved the task and when, which is the claim
history.

### 2.5 Membership freshness, normalization and duplicates

**[F] Freshness is verified in code.** `roleOf` calls `registry.readSync()`
(`app.ts:191-192`), and `readSync` re-reads the file on every call (`reader.ts:103-112`); the caller
hook runs once per request. A `projects[]` edit therefore takes effect on the **next request**, with
no restart and no cache. Membership resolution must use the same single snapshot per hook invocation,
so one request does one file read for both role and membership.

**[F] A malformed registry already answers `500 registry_unavailable` on every request**; membership
resolution must not change that. An absent file remains the documented empty registry.

**[R] Normalization rules:**

| Rule | Choice |
|---|---|
| Whitespace | trim both the registry value and the registered name; reject an empty value as a malformed registry |
| Case | exact, case-sensitive; do not fold. `TaskFlow` and `taskflow` are different names in SQLite and must stay different |
| Unicode | no normalization; the strings are ASCII in practice and folding would invent matches |
| Duplicates within `projects[]` | deduplicate after trim |
| Home project | always included, then the array |
| Comparison | exact equality against `registered_projects.name`; effective membership is the intersection |
| Multiple entries with the same agent name | deny membership (no project access), warn once, keep serving every entry from `/api/agents`; other agents stay operational. **Amended 2026-12-09 (human decision):** fail closed rather than reject at parse time, so the existing bridge-compatible `/api/agents` behavior is preserved |
| An invalid membership name | grants nothing, warns once, never creates a project |
| Empty effective membership | denies every task route with `403 project_forbidden` and `details.membership: []` |

**[R] The duplicate-name rule removes the union/role ambiguity** that Addendum 2 left open. Parse-time
rejection was considered and rejected by the human: `/api/agents` serves duplicate entries today and
existing tests lock that behavior. Fail closed instead: the duplicated identity can act in no project,
the file stays readable, and every other agent is unaffected.

---

## 3. Acceptance criteria added to the gates

### Gate 1

- **M11 (freshness):** editing `agents.json` between two requests changes the second request's access
  with no restart; a malformed edit produces `500 registry_unavailable`, not a partial grant.
- **M12 (normalization):** `" TaskFlow "` matches `TaskFlow`; `TaskFlow` and `taskflow` do not match
  each other; an empty string is a malformed registry.
- **M13 (duplicates):** two registry entries with one agent name deny project access to that identity
  (`details.membership: []`), warn once, leave every other agent operational, and leave `/api/agents`
  serving every entry unchanged; duplicate values inside `projects[]` collapse to one.
- **M14 (warnings):** the startup scan logs one line per issue; a hundred requests produce no
  additional lines; a runtime-added invalid project warns exactly once.
- **A11:** a boss token calling the override endpoint gets `403 human_only`; the boss can approve
  another principal's task normally; the boss cannot approve its own created or assigned task.
- **U1 (dead letters):** the Agents tab shows dead rows with key, recipient, task, attempts and error;
  Requeue posts the same key and clears it from the dead list; the requeue endpoint refuses an agent
  token.

### Gate 2

- **O11 (supersede):** a pending row whose task was claimed, reassigned or deleted is marked
  `superseded` and produces no prompt.
- **O12 (post-claim duplicate):** simulate a lease expiry after the agent claimed the task; the row is
  superseded, not resent.
- **O13 (duplicate execution):** the scripted agent receives the same delivery twice, claims once,
  starts work once, and reports once.
- **O14 (actionability):** a notification for a task already in `On-going`, `For approval` or `Done`
  is ignored by the scripted agent without a second claim.

### Gate 3

- **G3-delivery:** across two sprints, the dead-letter count is zero, or every dead row has a recorded
  human triage. Superseded rows are visible but are not treated as failures.

---

## 4. Implementation sequence

Estimates unchanged from Addendum 2, section 8: P0 4.75-6.25, P1 15-18.5, P2 4-6, Gate 1
19.75-24.75, Gate 2 23.75-30.75 focused days. The clarifications fit inside existing lines: supersede
inside the outbox, the Deliveries panel inside the Agents tab, the warning memo inside membership.

**[R] Rules for the sequence:** each step ends with `tsc` clean and the suite green; a step does not
start until the previous checkpoint passes; the live server is stopped only for migrations and
restarts; the database is copied before every migration.

### Phase 0 - reliability and authorization (Gate 1 prerequisite)

| # | Step | Depends on | Done when |
|---|---|---|---|
| 0.1 | `/api/ready` with a 1 s DB read; `/api/health` stays liveness | none | a closed DB answers 503; health still 200 |
| 0.2 | Supervisor with restart policy | 0.1 | a killed process returns; readiness gates the restart |
| 0.3 | Daily backup with integrity check and restore drill | none | a restored copy has identical counts |
| 0.4 | Single-instance lock | none | a second start refuses |
| 0.5 | Fix the flaky test and the three tsc errors | none | the suite is green twice in a row |
| 0.6 | Allow `phase` in `PATCH` | none | patch tests pass; capability `update` only |
| 0.7 | `0009`: rebuild `tasks` for `project_id`; wire-compatible | 0.3 | migration parity test passes on a copy |
| 0.8 | Membership: `projects[]`, resolver, two gates, all by-id paths, counts, warn-once, duplicate-name rejection | 0.7 | M1-M14 and T1-T15 pass |
| 0.9 | Contract docs: membership, refusal codes, the real `GET /api/projects` requirement | 0.8 | `BOARD.md` and `PROTOCOL.md` reviewed against the code |
| 0.10 | SSE trust boundary, non-isolation and the seven auth triggers documented | none | README and `PROTOCOL.md` state the assumption |

**Checkpoint 0:** no planning code exists; the board is isolated and the process survives. Human
reviews the diff and the test list before P1.

### Phase 1 - planning environment (Gate 1)

| # | Step | Depends on | Done when |
|---|---|---|---|
| 1.1 | `0010`: planning tables, `plan` seats, `approve` seats | checkpoint 0 | 42 seed rows; meta lists seven capabilities |
| 1.2 | Planning module skeleton and ports | 1.1 | module tests pass; no duplicated capability code |
| 1.3 | Backlog items, ordering, ready rule | 1.2 | item tests and the UI list |
| 1.4 | Sprints, lifecycle, partial unique active | 1.2 | lifecycle and direct-store constraint tests |
| 1.5 | Membership, carryover, cancellation | 1.3, 1.4 | history and carryover tests |
| 1.6 | Task-item link, sprint board, report | 1.5 | fixture report reconciles with rows |
| 1.7 | `0011`: revision, implementation ref, `created_by`, `task_approvals`; move gate | 1.6 | approval tests A1-A11; no `Done` without approval; matrix rows 45 with `approve` |
| 1.8 | Human override | 1.7 | A1-A10; override is append-only and revision-bound |
| 1.9 | Minimal backlog and sprint UI | 1.3-1.8 | a human plans a sprint end to end |
| 1.10 | Contract docs for items, sprints, approval, override | 1.9 | agent can operate from `BOARD.md` alone |

**Checkpoint 1 (Gate 1):** the nine Gate 1 criteria plus the additions above pass; a human can plan,
work and report one sprint through the UI, and an API client can do the same.

### Phase 2 - agent-operated (Gate 2)

| # | Step | Depends on | Done when |
|---|---|---|---|
| 2.1 | Outbox table: stable key, snapshot status and assignee, states including `superseded` | checkpoint 1 | schema and key tests |
| 2.2 | Subscriber enqueue plus events-boundary reconciler and watermark | 2.1 | O1-O3 pass; no loss on crash |
| 2.3 | Worker: lease, backoff, attempt cap, dead, supersede check | 2.2 | O4-O8, O11-O12 pass |
| 2.4 | Triggers and membership-aware targeting: assigned, unblocked, approval requested, sprint started | 2.3 | no cross-project prompts; trigger tests |
| 2.5 | Dead-letter endpoints and the Agents tab Deliveries panel | 2.3 | O5, O6, O9, U1 pass |
| 2.6 | Contract docs: `Board:` prefix, advisory status, duplicate and claim rules | 2.4 | the scripted agent passes O13-O14 |
| 2.7 | Stop switch and restart test | 2.6 | zero prompts when off; no loss when on |

**Checkpoint 2 (Gate 2):** the eight Gate 2 criteria plus O11-O14 pass; the scripted agent completes
one assignment end to end, ignores a duplicate, and survives a restart mid-delivery.

### Phase 3 - sustained office (Gate 3)

| # | Step | Depends on | Done when |
|---|---|---|---|
| 3.1 | Presence: runtime map, endpoint, Agents tab state | checkpoint 2 | busy, idle and unknown are correct; unknown after restart |
| 3.2 | Burndown from events with scope-change annotation | checkpoint 2 | reconciles with sprint rows |
| 3.3 | Velocity and cycle time after three sprints | 3.2 | history only, no targets |
| 3.4 | Activity timeline | checkpoint 2 | project history in one view |
| 3.5 | Event retention and watermark safety | 3.2 | prune keeps reports inside the window |
| 3.6 | Coverage and pre-push script | none | a broken push is blocked locally |

**Checkpoint 3 (Gate 3):** two consecutive sprints with no manual database intervention, zero
untriaged dead letters, and a restore drill on record.

---

## 5. Deliberately not added

No `task_claims` table, no claim endpoint, no per-project permission matrix, no delivery configuration
in Settings, no SSE authentication, no scheduler, no auto-assignment, no ceremony screens, no
capacity enforcement, no `backlogs` entity, no `tasks.sprint_id`, no down migrations. Each was
considered in the addenda and rejected for now; adding one is a new decision, not an implementation
detail.

---

## 6. Authorization

Implementation remains unauthorized. The next action is the human's explicit authorization of Phase 0,
starting at step 0.1. Until then this record is the reference, and no code, schema, configuration or
agent instruction changes.
