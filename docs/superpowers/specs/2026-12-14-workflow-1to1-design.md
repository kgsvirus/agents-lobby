# Workflow design: one work item, ownership that travels (v2)

Status: DRAFT v2 for human approval (2026-12-14). Not approved, no code.
Owner: boss (as the human's delegate).
Reviewed by Sumit (scrum-master), Jap (product-architect), Mani (developer), Nia
(qa-reviewer), Muskan (devops-maintainer). Changelog of what their reviews changed is in
section 14.

## 1. Intent, and why the current model fails

The board is supposed to show what is happening without asking anyone. It does not:

- **Two objects for one thing.** A backlog item and a task are separate rows joined by
  `tasks.backlog_item_id`; the record of one piece of work is split across two identities.
- **One owner for the whole life.** A task is assigned to one agent from creation to Done
  although the work passes through planning, implementation, testing and sign-off.
- **Unused stages.** `Ready for testing` and `Testing` have never held a task in 55 tasks.
  The real path was `To do -> On-going -> For approval -> Done`, 24 times with no work
  state at all.
- **Revision counted the wrong thing.** `assignee` and `phase` are revision-bump fields,
  so a change of hands or an SDLC advance invalidated approvals; `#27` and `#45` both lost
  approvals to edits that never touched the artifact.

## 2. Goals

1. One identity per unit of work; a backlog item *is* its work item once scheduled.
2. The flow board shows work in progress, plus carried items, and nothing else.
3. Every stage is used where the item's phase and type require it, and skipped only by a
   declared rule.
4. The item's own history answers "where is this at": stage owner and role, previous
   owners, handoff notes, verdicts, rejections.
5. The approval gate survives (`D-D`), and what it protects becomes sharper.

## 3. Non-goals

- No per-item-type approval exceptions. One signature per item cycle, before Done.
- No new statuses. The six stay.
- No change to `D-D`: approval bound to `(revision, implementation_ref)`, self-approval
  refused, human bypass audited.
- No change to how agents are woken: a board write still prompts nobody. Every handoff
  that needs the next owner to act also sends a message.

## 4. Decisions that shape everything else

**4.1 One object.** A single row per unit of work holds planning attributes (type,
estimate, title, description, acceptance criteria, verification) and execution attributes
(phase, status, assignee, revision, `implementation_ref`, approval pair).

**4.2 Canonical id.** The backlog item's id is the item's identity. Tasks fold into it;
approvals and events re-point to that id. One identity, one stable key, audit intact.

**4.3 Phase advances with status.** Phase is the SDLC category the item is *currently* in;
it moves as the item advances (design item: Phase 4 - Implementation plan; implementation: Phase 5 - Implementation; verification: Phase 6 - Testing).
The transition matrix is keyed on `(phase, type)`. The card shows `System Design / On-going
/ Jap`, so the board names what someone is doing without opening history.

**4.4 Bump matrix shrinks to artifact fields.** `title`, `description`,
`acceptance_criteria`, `implementation_ref` bump the revision. `acceptance_criteria` joins
the list once the merged object carries it (Task 6 of the plan); until then the task has no
such column. `assignee`, `phase`, `status`, `tag_id` and the backlog link move without
touching it. Revision means "version of the thing being approved", which is what `D-D` is
about; a change of hands or an SDLC advance no longer voids a verdict.

## 5. Stage ownership

| Status | Owner | Why |
|---|---|---|
| `To do` | unassigned, or the scheduler for a specialist item | waiting; visible in the sprint's queue |
| `On-going` | whoever is doing the work now | planning/design by the scrum-master or architect, then handoff to the implementer inside the same status |
| `Ready for testing` | the qa-reviewer | a queue **with an owner**, so stalled work has a name and appears in workload |
| `Testing` | the qa-reviewer | the tester's own stage |
| `For approval` | **unowned** | a gate, not work; a status-derived review queue keeps it visible without filling anyone's workload |
| `Done` | last owner unchanged | history keeps who closed it |

A stage transition moves ownership in one act. There is no accept step: the transition *is*
the handoff, recorded with a handoff note. The existing accept/decline handoff remains for
voluntary transfers between agents, not for pipeline stages.

## 6. Profiles: what each stage means, per item type

Type decides which stages exist; phase decides which are legal now. Within a stage the
meaning differs by profile, and so does the evidence.

### 6.1 code (feature, bug, chore)
`To do -> On-going -> Ready for testing -> Testing -> For approval -> Done`
- `On-going -> Ready for testing`: `implementation_ref` set to a main commit; evidence
  comment with the verification command output.
- `Testing -> For approval`: only on a **pass** verdict (section 8).
- `Testing -> On-going`: on a **fail** verdict (section 8).

### 6.2 docs / research / planning
`To do -> On-going -> For approval -> Done`
- Testing stages are declared absent for these types - in the matrix, not skipped ad hoc,
  and never by an agent's runtime override.
- `implementation_ref` is the document's path (the board already accepts labels such as
  `sprint-2-proposal-2026-12-13`).

### 6.3 ops / deploy
`To do -> On-going -> Ready for testing -> Testing -> For approval -> Done`
- The deployer's window is `On-going`: restart, checks, rollback if the restart fails.
- `implementation_ref` is the **deployed** commit (main HEAD at deploy time), written at
  the end of `On-going`; re-written in `On-going` if a redeploy or rollback moves it, never
  after `For approval`.
- `Testing` for a deploy is **read-only re-verification** of the deployer's evidence plus
  the tester's own live probe - never a second deploy.
- Phase hold: `On-going -> Ready for testing` does NOT re-phase (no stored phase
  change); a deploy item keeps its stored phase 6 (Deployment) through Ready for
  testing, Testing, For approval and Done.
- Deploy evidence required before `Ready for testing`: deployed commit; backup path, size
  and sha256 with integrity result; "scheduled task disabled before kill, zero listeners on
  3005"; build result; ready and health bodies; integrity, quick and foreign-key checks;
  migration parity (files vs applied rows); live checks; proof that main already held the
  code refs.

## 7. Transitions are declared, not chosen

A single typed table, exported through `/api/tasks/meta`, holds `(phase, type) -> allowed
transitions`, the owning role per stage, and the evidence each transition requires. One
source for the board, the API and the refusal codes; a config file would drift.

Refused moves use their own code, and the matrix is what makes both skipping and dead
columns impossible:
- forward skipping a stage: `stage_skipped`
- a move not declared for this `(phase, type)`: `stage_not_allowed`
- starting without `On-going`: `work_not_started` (already live)
- reaching Done without a valid approval: `approval_required` / `approval_stale` /
  `approval_rejected` (already live)

Backward moves exist in exactly two forms: a **rejection** (section 8) and a
scrum-master's **unschedule** to `To do`.

## 8. Verdicts and rejections (one act each)

A **verdict** is a first-class, append-only record bound to `(revision,
implementation_ref)`: pass or fail **per acceptance criterion**, the exact commit (and, for
deploys, the live build and process) tested, the commands and suites run with results, and
for each failure the reproduction with expected versus observed. It is a record, not a
comment, so an approval can reference it.

- `Testing -> For approval` only with a **pass** verdict for the current pair.
- `Testing -> On-going` on a **fail** verdict: one act records the verdict, rejects, returns
  the item to its last `On-going` owner, and carries the verdict as the handoff note.
- A sign-time rejection at `For approval` records its reason the same way and returns the
  item the same way.
- A pair with a failed or rejected verdict can **never** be approved afterwards, so rework
  must change the artifact (a new ref or a material edit), which makes a new revision.
- Rework is counted from records: rejections per item, and time from rejection to approval.
- **Profiles without a `Testing` stage** (docs, research, planning) have no test stage to
  produce a verdict. There the verdict is recorded at `For approval` by the approving
  reviewer, bound to the same `(revision, ref)`, and the approval cites it exactly as it
  would a testing verdict. The verdict route has no status gate, which is what makes this
  work; it is the intended path, not a workaround.

## 9. Approval

`D-D` unchanged: one approval per item cycle, bound to the current `(revision, ref)`, from
someone who is neither the creator nor the current owner (at `For approval` nobody owns it,
so the non-owner condition is met by construction), human bypass audited.

Because the tester signs after writing the verdict, the approval must be a separate act that
**references the verdict** for the same pair - QA is independent of the artifact, not of its
own verdict, and the record must show the difference. Human or boss sign-off reads the same
verdict record; on high-risk items their signature is the stronger independent check. (2026-12-19: D47 supersedes the OD-2 wording - `approve` left the qa-reviewer role; the approval is the human owner's, with Boss as delegate.)

## 10. The board

- Cards: the active sprint's items, plus carried items until the next sprint starts, so the
  board is never blank between sprints and never loses what is being reported. Untouched
  next-sprint items never appear.
- Card shows: title, type, current phase, status, current owner **and role**, the last
  handoff note line, and the approval/verdict state.
- A status-derived **review queue** (`For approval`) and a **testing queue**
  (`Ready for testing`) are lists, not assignments for the first and an assignment for the
  second.
- Details view: status changes with actor and timestamp, owner changes, handoff notes,
  verdicts, rejections and reasons, comments.

## 11. Messaging: the allowlist follows the model

Every role-to-role handoff the matrix declares must be a permitted message direction, and a
test reads the matrix and the allowlist and fails when a declared handoff has none - so the
policy cannot drift from the flow. The test derives the pairs from the matrix's
**implementing role per profile**, in both directions, and iterates that derived set: a
hand-declared list of pairs is what let the ops return path slip through once already.

The current matrix implies five additions:

`developer -> qa-reviewer`, `devops-maintainer -> qa-reviewer`,
`product-architect -> qa-reviewer`, `qa-reviewer -> product-architect`,
`qa-reviewer -> devops-maintainer`.

`qa-reviewer -> devops-maintainer` is implied by 6.3 and 8, not by a preference: in the ops
profile the devops-maintainer is the last `On-going` owner, and a failed test returns the
item to that owner, so QA must be able to prompt it. An earlier draft of this section said
the opposite and contradicted 6.3; that was wrong.

Still out: `developer -> devops`, because a deploy is its own work item and never a handoff
from a developer.

## 12. Migration

- **Derive everything from the canonical id.** Items already linked to tasks (20, all tasks
  Done) merge into one row each, preserving the item identity, the approval rows and the
  task events as the item's history.
- **Tasks with no item** (`#7`, `#16`, sprint-planning and probe records): derive an item
  when the work is meaningful, archive the rest. Audit stays; the new board starts clean.
- **Approvals re-point** to the item id without losing `(revision, ref, decision, actor,
  ts)`.
- One-way, one window, verified backup, documented rollback point.

## 13. Constraints

1. Board writes wake nobody; every handoff that needs action also sends a message.
2. Role separation stays: the scrum-master plans but does not approve; the qa-reviewer
   approves but does not create; the developer neither assigns nor approves.
3. ASCII only in documents and web copy.
4. No migration is attempted until the matrix and the merge key are agreed and tested on a
   backup copy. Before Task 6, every migration must be **additive or DDL-only with no row
   rewrite** (a nullable column, a new table, a trigger replacement) and **safe for the
   startup runner to apply at any time** - the supervisor applies pending migrations on any
   restart, so "not yet" is not a guarantee the platform can keep. Column drops, type
   changes and row rewrites stay forbidden until Task 6. The merge in Task 6 is the only
   destructive migration: it must be written so an unattended restart cannot apply it, and
   it runs deliberately with the server stopped, on a verified backup, with a named
   rollback point.

## 14. Changelog from the role reviews

- **Jap:** phase was decorative - now it gates transitions and advances with status (4.3);
  the matrix is one typed table via `/api/tasks/meta` (7); the merge key is decided now
  (4.2); document stages carry document evidence (6.2).
- **Mani:** ownership handoffs were invisible and would corrupt the revision - assignee and
  phase leave the bump matrix (4.4); a fail must not reach `For approval` - `Testing ->
  On-going` added (6.1, 8); the runtime "tests N/A" escape is deleted (6.2); the card shows
  the owner's role (10).
- **Sumit:** `For approval` is unowned, not scrum-master-owned (5); a stage transition is the
  handoff, with no accept step (5); carried items stay visible at sprint boundaries (10);
  the N/A escape has no object and goes (6.2).
- **Nia:** `Ready for testing` and `Testing` stay QA-owned (5); a verdict is a first-class
  append-only record per criterion, and the approval references it (8, 9); the failed-test
  return is one act from `Testing`; only a pass reaches `For approval` (8).
- **Muskan:** ops/deploy gets its own profile with its own evidence (6.3); the deploy ref is
  the deployed commit, rewritten only inside `On-going`; QA re-verifies evidence and probes,
  it does not redeploy (6.3).

## 15. Calls made in this draft (check these)

1. `For approval` unowned, with a status-derived review queue so it stays visible.
2. The verdict record is what makes a QA signature legitimate; the approval references it.
3. Phase advances with status; one item, not one item per phase.
4. Carried items visible until the next sprint starts.
5. Rejection returns the item to its last `On-going` owner (Nia's wording, not "the
   implementer").
6. Type profiles decide which stages exist; nobody can exempt an item at runtime.

## 16. What is left to the builder

- Storage for the verdict record (a new table, or a stage-tagged reuse of approvals) and
  the exact shape of the evidence payload.
- The matrix's data shape and its export through `/api/tasks/meta`.
- Whether "one object" is a physical merge or a rename with a compatibility view; the
  repository layer already separates reads from writes enough to decide late.
- The history panel's layout; the data exists in task events today.
