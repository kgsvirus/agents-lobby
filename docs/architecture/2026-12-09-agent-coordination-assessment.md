# Agent Coordination Assessment

Date: 2026-12-09
Mode: read-only investigation. No application code, schema, migration, agent instruction, configuration
or runtime change. This file is the only artifact.

Scope: whether Agents-Lobby can safely support multiple agents collaborating on the same project
without conflicting work or acting on outdated information.

Evidence marks: **[F]** verified in the current code or database, **[A]** inference, **[R]**
recommendation, **[DECISION]** requires the human.

## 1. Executive summary

**[F]** Agents-Lobby is a message relay, a project registry and a task board. It is not a
coordination system. It has an activity *event log*, but no concept of an agent's current work, no
presence, no acknowledgement, no resource ownership and no review record. The only application-level
"work state" is a task's `On-going` status and its `assignee` column; neither proves that an agent is
actually working, and neither is pushed to anyone.

**[F]** The 19-message incident is not an anomaly; it is the design. A boss-addressed prompt is
accepted into OpenCode's queue when the boss is busy; the lobby archives it at enqueue time and has
no read receipt. The boss's edits are file changes, not messages, so agents keep working from the
version they last read. Two reviewers signed different file states in the same minutes, and the plan
flipped 403 -> 409 -> 404 while the reviewers quoted their last read. The application could not
detect any of it.

**[A]** The missing capability is real, but it is not "presence" as a UI feature. It is three thin
layers: **delivery** (accepted vs seen), **claim** (who is working, with a stale bound), and
**artifact identity** (which version a review or sign-off refers to). A self-reported status field
would be the easy, wrong answer: it is stale, spoofable and unverifiable.

**[R]** Do not build a new orchestration engine. Add coordination in the phases where it is paid
for: protocol and version discipline now, delivery/claim in Phase 2, presence/reporting in Phase 3.
Resource locking at the application layer cannot enforce file writes and would give false safety;
git worktrees and declared scope are the real mechanisms.

## 2. Existing capabilities and evidence

| Capability | Classification | Evidence |
|---|---|---|
| Agent presence / availability | **Not implemented** | No presence endpoint; `GET /api/agents` returns only `{name, project, role?}` (`server/src/modules/agents/domain/agent.ts:25-41`). `agent.status_changed` is declared in the event schema (`shared/schemas/events.ts:10-13`) and **never published**. The only "typing" is an in-memory chat line. |
| Working / idle state | **Partially implemented, not exposed** | OpenCode events are mapped to `thinking`, `typing`, `working`, `done` (`integrations/opencode/events.ts:44,91-96`); the typing tracker holds it in memory with a 15 min TTL (`chat/application/typing-tracker.ts:5-58`). It feeds the chat typing line only; no agent or API can read it. `ChatService` keeps a per-session last-activity map for boss turn buffering (`chat-service.ts:118-120,225-252`), not for agents. |
| Current agent assignments | **Partially implemented** | `tasks.assignee` + `status` (`tasks/domain/task.ts:3-20`); assignment is a PATCH field gated by `assign` (`task-service.ts:345,372-378`). There is no per-agent assignment list, no notification and no "started at". |
| Task ownership / responsibility | **Partial** | Assignee, plus creator for delete (`task-service.ts:238-244`); `task_events` records `assigned` and `moved`. Backlog items and sprints do not exist yet (Phase 1). No owner on a document or resource. |
| Work-in-progress visibility | **Partial** | `On-going` is a task status; the board shows cards by status (`web/src/components/FlowBoard.tsx`). No `started_at`, no lease, no last-activity per task, no agent working state. |
| File / resource ownership | **Not implemented** | No file locks, no resource table. The only lock is the database single-instance lock (`infrastructure/lock/single-instance.ts`), which protects the SQLite writer, not project files. Agents share one OS user and filesystem. |
| Activity history and events | **Implemented, not exposed as a feed** | One `events` table and SSE stream (`api/routes/events.ts`), plus per-task `task_events` (`schema.ts`); no retention/pruning. The dashboard consumes task events for refetch, but there is no activity timeline. `GET /api/last-activity` is chat-derived (`chat-service.ts:163-167`). |
| Agent-to-agent coordination | **Implemented as messages only** | `/send` with the role allowlist, one recipient for peers, `msg_` idempotency, delivery state (`chat-service.ts:634-730`). No structured coordination, no ack, no task-aware routing. |
| Work handoffs | **Not implemented** | Reassignment is a PATCH `assignee`; it writes an `assigned` event (`task-service.ts:372-378`) and notifies nobody. No handoff record, no "ready for next step" state. |
| Review / approval states | **Partial** | `For approval` is a status; there is no approval row until Phase 1 migration 0011 (the plan adds `task_approvals`). No reviewer assignment, no review-ready event. QA sign-off today is chat text, not a record tied to a revision. |
| Visibility into ongoing changes | **Partial for tasks, absent for artifacts** | Task changes are events; documents and plans have no version record. File mtime is the only signal. |

**[F]** The database has no `agent_status`, `assignment`, `presence` or `resource` table; the 11 tables
are chat, registry, projects, tasks, events and settings (`schema.ts`). Nothing persists an agent's
working state.

## 3. Current architecture: how the six states are represented

| State | Representation | Persisted? | Inferred? |
|---|---|---|---|
| An agent is working on a task | Task `On-going` + `assignee`; OpenCode activity in memory for the typing line | Task fields yes; work state no | `On-going` is a declared status, not proof of work |
| An agent receives a new assignment | A PATCH/create writes `assignee` and an `assigned` event; no prompt | Event yes | The agent learns only if a human/boss messages it (Phase 2 adds notification) |
| Start / complete work | `move` with `expected_status`; `moved` event | Yes | Start = move to `On-going`; complete = move to `Done` (after Phase 1, approval required) |
| An agent is blocked | `unsatisfiedGates` computed at a forward move; `blocked_by` in list/detail; refusal `409 blocked_by_dependency` | Only the refusal/comment; no blocked state | Blocking is calculated, not stored; no notification |
| Hand work to another agent | PATCH `assignee` | `assigned` event | No handoff record or notification |
| Modify shared project resources | Nothing in the app; filesystem is shared | No | Only detectable from git or the agent's own report |
| Submit work for QA | Move to `For approval` | `moved` event | No reviewer assignment, no review-ready signal; Phase 1 approval record is planned |

**[F]** The task board is the only shared work state. It is a good compare-and-swap primitive: a
forward move uses `expected_status` and refuses a stale one with `409 status_conflict`
(`task-service.ts:279-296`). That protects the task *record*; it does not protect an agent's
understanding, a document, or a file.

## 4. Coordination risks (scenarios A-F)

**A. Boss and Sumit modify the same architecture document.** The app cannot prevent it: there is no
file lock, and agents can write files with shell tools. It cannot detect it either, unless one of them
reports it. Git worktrees and branches are the only real isolation, and they are a protocol rule in
the agent briefs, not an application control. The 403/409/404 churn is a live example of two parties
editing and reviewing while the artifact moved.

**B. Boss changes a migration while Nia reviews the previous version.** The app has no artifact
version and no approval record for a document. Nia's sign-off is chat text, not a row bound to a
revision or commit. It cannot tell that her review is stale. Phase 1 `task_approvals` binds a task to
a revision; it does not cover a plan file.

**C. Jap and Sumit independently work on the same planning requirement.** Backlog items and sprints
do not exist yet. Tasks have an assignee, but no "claimed by" lease, no notification, and no
requirement that a task be claimed before work. Two agents can start the same work and only discover
it on the board.

**D. An agent continues on an outdated assignment after the task changed.** A prompt is a snapshot;
the agent's context does not update. `expected_status` stops a stale *move*, not stale *work*. The
agent can do the old work and only fail at the write. There is no revision in the prompt to compare.

**E. Work is finished but nobody knows it is ready for review.** The move to `For approval` writes an
event and an SSE frame; no reviewer is assigned and no notification is sent. A human watching the
board may notice; an agent does not.

**F. The boss has a large incoming queue while agents keep working.** Verified mechanics: the prompt
port sends `delivery: "queue"` (`integrations/opencode/prompts.ts:31-40`); OpenCode queues it behind
the current turn, and the lobby archives the boss-addressed inbound at enqueue time
(`chat-service.ts:181-207`). There is no read receipt. The boss's edits are file changes. Agents cannot
tell whether the boss is idle, reading, editing or blocked. This is exactly the 19-message incident.

## 5. Missing capabilities, and which are actually needed

| Capability | Needed? | Why |
|---|---|---|
| Delivery acknowledgement (accepted vs seen) | **Yes, Phase 2** | Without it, "sent" is ambiguous; the boss queue and peer reports have no completion signal |
| Claim / lease with a stale bound | **Yes, Phase 2** | "Working" must be tied to a task and expire; otherwise a dead agent holds work forever |
| Observed activity (OpenCode turn state) | **Yes, Phase 2**, for stale detection | It is the only trustworthy activity source; self-reported status is not |
| Assignment / blocker / review-ready notifications | **Yes, Phase 2** | Without them, the board changes silently |
| Handoff record | **Yes, Phase 2** | Reassignment needs an actor, a reason and a notification |
| Artifact version + review record | **Yes, Phase 1 protocol**, small | A review must name the version it reviewed; no new subsystem |
| Presence UI (idle/working/reviewing/blocked) | **Phase 3** | Observability, not delivery; nice, not required for safety |
| Activity feed / timeline | **Phase 3** | Reporting; events already exist |
| File / resource locks | **No** | Application locks cannot stop shell writes; false safety. Use git worktrees and declared scope |
| Self-reported agent status | **No as the primary source** | Spoofable and stale; may be a display hint only, never authority |
| Full orchestration engine | **No** | Not needed for the observed failures; the board + a thin outbox cover them |

## 6. Recommended architecture

**[R] Three layers, each with a different trust level.**

1. **Delivery layer (Phase 2).** An outbox with a stable key, at-least-once delivery, a
   `pending/sending/sent/dead` state and a read/ack record. The existing Phase 2 design already has
   the outbox and dedupe; add an explicit `ack` or `seen` transition for boss-addressed reports. The
   guarantee is at-least-once; the agent's actionability rule prevents duplicate work.

2. **Claim layer (Phase 2).** A task is claimed by moving it to `On-going` with `expected_status`
   (already a compare-and-swap) and carries `assignee`, `started_at` and last observed activity. A
   claim older than a threshold with no observed activity is **stale**, not auto-reassigned; it is
   surfaced for a human/boss decision. A handoff is a reassignment with an actor, reason and
   notification. Do not invent a second claim mechanism beside the board.

3. **Artifact layer (Phase 1 protocol, no code).** Every shared document carries a version line
   (`Plan version: vX`, commit hash or content hash). A review or sign-off names the version. The
   owner is the only writer; reviewers re-read before signing. This is a protocol, not a table. If it
   later needs enforcement, it is a review record bound to the artifact hash, not a file lock.

**[R] Trust classes must stay separate:**

- **Agent-reported** (a message saying "working"): advisory only; may be wrong or spoofed.
- **Application-observed** (OpenCode activity, SSE, timestamps): evidence of a turn, not of task
  progress.
- **Task state** (`On-going`, `For approval`, `Done`): the board's claim; can be stale.
- **QA-verified** (an approval row bound to a revision): the only completion a reviewer signed.

Do not display one as another. A "working" badge built from a self-report is a lie waiting to happen;
a "Done" task is not QA-approved unless the approval row exists.

## 7. Phase placement

| Phase | Coordination work | Why |
|---|---|---|
| Phase 1 (human-managed) | Board claim semantics (`On-going` = claimed), assignee, `task_events`, Phase 1 `task_approvals`; artifact version convention and sign-off discipline in the plan/protocol | No new subsystem; these are the minimum for a human to run a Scrum loop with agents |
| Phase 2 (agent-operated) | **Gate:** delivery outbox with ack/dedupe, assignment/blocker/handoff/review-ready triggers, stale-claim detection using observed activity, claim/revision in the notification body | Autonomous execution without these repeats the 19-message incident at scale |
| Phase 3 (operational intelligence) | Presence UI (observed), activity feed, review dashboard, resource-conflict warnings, metrics | Observability and reporting; useful after the delivery/claim foundation |

**[R] The Phase 2 gate is mandatory, not optional.** Before agents execute autonomously, four things
must exist: (1) delivery with acknowledged state, (2) a claim with a stale bound, (3) notifications
for assignment/block/review-ready, (4) a revision or version in the notification so an agent can tell
its work is stale. Presence *UI* can wait for Phase 3; observed activity for stale detection cannot.

## 8. Dependencies and implementation considerations

- Phase 1 `task_approvals` (0011) is the prerequisite for QA-verified completion; without it, "Done"
  is a status, not an approval.
- Phase 2 outbox depends on event ids and the evidence log; the existing `events` table is the source.
- Stale detection depends on the OpenCode activity stream and a per-session last-activity map; the
  chat module already has a private one for boss turns, and the adapter exposes the phases.
- Artifact versioning is a repository convention: the plan/architecture docs get a version line and
  reviewers quote it. No database table, no lock.
- Resource isolation is already a protocol: agent briefs require git worktrees for feature work. The
  lobby should surface the worktree/branch in the assignment, not try to lock files.
- The event table has no retention; an activity feed in Phase 3 needs a retention policy and an index
  strategy before it grows.
- Presence must be a port, not an OpenCode assumption, if a second runtime is ever added.

## 9. Risks and trade-offs

- **Observed vs reported:** observed activity is trustworthy but OpenCode-specific; self-reported is
  universal but weak. Use observed for stale detection, reported only as a hint.
- **Stale thresholds:** a build or long reasoning turn can be silent. A 15-minute stale window is the
  current chat fallback; a claim must be longer than the longest legitimate silence or it will flag
  working agents.
- **Notification cost:** every trigger is a prompt; the Phase 2 trigger list must stay narrow and
  deduplicated. Presence polling would be worse.
- **False safety of locks:** a file lock in the lobby cannot stop an agent's shell from writing the
  file. Do not build it; use git/worktrees and declared scope.
- **Overloading task state:** `On-going` is a claim, not a progress meter. Adding "reviewing" or
  "blocked" to the same status line risks the parallel-lane problem the gate code already records.
- **Queue semantics:** `delivery: "queue"` is deliberate; switching to steer for every message would
  interrupt work. A per-message choice (human steer, agent reports queue) is a Phase 2 design point.
- **Single session per agent:** presence is per session; an agent that dies leaves a claim. Stale
  detection is the only safe response; auto-reassignment is an orchestration decision.

## 10. Decisions requiring human approval

| # | Decision | Recommendation |
|---|---|---|
| D1 | Treat coordination as a first-class capability | Yes, as the three thin layers above; no orchestration engine |
| D2 | Presence source | Application-observed activity, not self-reported status |
| D3 | Phase 2 gate | Require delivery ack, claim/lease, stale detection and revisioned notifications before autonomous execution |
| D4 | Resource ownership | Declared scope + git worktrees/branches; no file locks |
| D5 | Artifact versioning | Version line/hash per document; reviews name the version; no table |
| D6 | QA sign-off for non-task artifacts | A review record bound to the artifact version (task or doc note), not chat text |
| D7 | Boss-busy visibility now | Protocol discipline (single writer, version, freeze); no code before Phase 2 |
| D8 | Presence UI | Phase 3; observed activity for stale detection in Phase 2 |
| D9 | Activity feed | Phase 3, after retention/index design |
| D10 | Minimal boss status in `/api/agents` | Do not add a fake status now; it would be self-reported and stale |

## 11. Answers to the original question

**Is the current architecture safe for multiple agents on one project?** It is safe for *serialized,
human-mediated* work: one writer, explicit messages, a shared board with compare-and-swap moves. It is
not safe for *autonomous concurrent* work: it cannot tell who is working, cannot guarantee a message
was seen, cannot bind a review to a version, and cannot enforce file ownership. The failures are
already visible in the 19-message/plan-version incident.

**Does it need a first-class coordination capability?** Yes, but a small one: delivery, claim, artifact
identity. Presence and reporting are observability on top. The wrong build is a generic agent-status
field or a file-lock system; the right build is an outbox with acknowledgement, a claim with a stale
bound, and a version on every reviewed artifact.
