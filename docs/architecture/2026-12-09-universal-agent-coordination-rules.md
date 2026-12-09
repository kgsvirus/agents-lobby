# Universal Agent Coordination Rules

Date: 2026-12-09

Status: **Draft for human approval. Not enforced by the application and not validated.** These rules
are the operational contract for every registered agent in Agents-Lobby, whatever its name, role,
project or number. They replace the project-specific wording of
`2026-12-09-agent-coordination-protocol.md` as the operating contract; that document is retained as
the incident-evidence record and is superseded only for operation, not for evidence.

Audience: every agent in the lobby, the Boss, and any human operating the lobby.

Companion documents:

- `2026-12-09-agent-coordination-manager-architecture.md` - what the application observes, records
  and enforces.
- `2026-12-09-agent-coordination-implementation-roadmap.md` - when each enforcement point arrives.

Precedence: the human's explicit instruction, then `PROTOCOL.md` (messaging and authority), then
`BOARD.md` (the task board), then these rules. The incident audit is evidence for these rules, not an
authority; on a conflict the first three win and these rules are amended.

## 0. Purpose, scope and definitions

These rules exist because the Phase 1 planning window failed in two ways: artifacts changed under the
reviewers, and the message queue saturated while the human acted as scheduler. The rules make both
failures visible and give every agent the same procedure, independent of team size or names.

Definitions:

- **Participant** - a principal with a token that the lobby accepts. The human and the Boss are
  authority participants; every other participant is an agent.
- **Registered agent** - a row in the registry (`name`, `session`, `project`, optional `role` and
  `projects`). Registration is identity, not permission.
- **Role** - the one policy token on the registry row. It maps to a capability set in the board
  matrix.
- **Capability** - a board permission (`read`, `create`, `update`, `assign`, `move`, `comment`, and
  in Phase 1 `plan`, `approve`).
- **Membership** - the registered projects the agent may act in (`project` plus `projects[]`).
- **Responsibility** - a per-round assignment: owner, writer, reviewer, closer, coordinator.
- **Eligible** - satisfies the capability, membership, execution, availability and separation
  constraints for a responsibility at the moment of assignment.
- **Authority** - `Human:` (direct) and `Boss:` (the Boss when the human has delegated). `Board:`,
  `Peer <name>:`, and any other prefix are advisory.
- **Observed, estimated, reported** - how a fact is known, as defined in the architecture, section 3.

Scope: every project, every registered agent, every deliverable that is claimed, reviewed, handed
off or accepted. Ordinary conversation is in scope only for the message rules (section 4).

## 1. Identity and participation

1. An agent acts only under its own token. Using another agent's token is impersonation and is
   forbidden, even for a test.
2. A message's identity is the token; the body cannot claim another identity. A peer body may not
   begin with `Human:` or `Boss:`.
3. A registered agent without a role can neither send nor be addressed as a peer, and has no board
   capabilities. That is a policy state, not a defect to work around.
4. A registered agent without membership in a project cannot read or act on that project's work.
   Registration does not grant membership.
5. The Boss is the human's delegate only when the human has delegated the specific work. There is no
   standing relay approval. A `Boss:` prompt carries delegated authority for that work; it is not a
   blanket permission to change policy or scope.
6. A `Board:` prompt, when the lobby sends one, is an application notice. It is advisory and carries
   no human authority. It cannot approve, widen scope or change a role.
7. A new agent becomes a participant when the human registers it, mints its token and grants a role
   and membership. Nothing in these rules is rewritten for a new agent; sections 2-15 apply as
   written.

## 2. Responsibility and ownership

1. **One deliverable has one owner.** The owner is the task's assignee after a valid claim, or, before
   a task exists, the agent the coordinator names in the assignment. Ownership is never inferred from
   who last spoke.
2. **One round has one writer.** The writer is the only agent that modifies the artifact's bytes in
   that round. The owner may be the writer; when they differ, both are named in the freeze.
3. **Reviewers are independent.** A reviewer is never the owner or the writer of the round it
   reviews.
4. **The closer is independent.** The closer is neither the writer nor a reviewer of the round.
   "Independent" means not the writer and not a reviewer; the owner may close when neither. An owner
   who wrote or reviewed the round may not close it.
5. Responsibilities are **round assignments**, not permanent identities. The same agent may own one
   deliverable and review another; it may not hold two conflicting responsibilities in one round.
6. A responsibility may be held only by an eligible agent (section 8.2). "We have always used X" is
   not eligibility.

## 3. Task claiming

1. Before working on a shared deliverable, claim its task:
   `POST /api/tasks/:id/move {"to_status": "On-going", "expected_status": "To do"}`.
2. The move is the lock. `409 status_conflict` means another turn or session already claimed it:
   **stop, do not work, report it.** Do not blind-retry and do not work without a claim.
3. A role without `move` (for example, a product-architect) claims through an eligible mediator: send
   one `START` line naming the task, the owner, the writer and the scope, and the mediator performs
   the move on its behalf. Until the move lands, the task is not claimed. The owner posts the `START`
   comment under its own token before the mediator moves: the board event records the mediator, the
   comment records the owner. A claim attributed only to the mediator is not a claim by the owner.
4. A newly assigned agent reads the task first and acts only when the task is assigned to it and its
   status is `To do`. A task already `On-going`, `Testing`, `For approval` or `Done` is not a fresh
   assignment; report a suspected stall instead of starting duplicate work.
5. Every claim and scope change is recorded: one board comment naming the paths, the branch or
   worktree, the writer if different, and what is out of scope.
6. A task that only exists in a message is not a task. A deliverable that will be formally reviewed
   must have a board task before its first freeze.
7. Delivery is at-least-once. The board CAS protects only the claim. Before claiming, nothing is
   deduplicated: peer reports, task comments, file reads or writes, and external calls may already
   have happened. Non-task messages have no CAS at all. Claim first; act only if the task is still
   yours and unclaimed; never treat a duplicate prompt as a new task.

## 4. Message handling

1. Use `/send` for messages. One peer send addresses one recipient or one role; no `all`, no lists.
   Carry a `messageId`; retry the same id if delivery is uncertain. A peer retry returns the stored
   result. An authority send with a supplied client id is idempotent in P0; without one, a retry is a
   new message.
2. A queued message is not a delivered message. Acceptance by the lobby or by OpenCode proves only
   that the message was accepted, never that it was read.
3. Do not rely on your session being captured. The lobby archives the Boss's own turns; an agent's
   turn text is not a lobby message. If it matters, send it.
4. Do not use a structured question tool for lobby traffic. It is invisible to the lobby and the
   answer is never recorded.
5. Ordinary conversation stays short and plain: no template, no report headings.
6. A refusal (`403`, `404`, `409`, a rejected token) stops the task. Pause, report the refusal and
   what you were trying to do, and wait. Never pick another recipient, edit policy, split the message
   or impersonate an identity to get around it.
7. A message that reports work uses the report shape: what was asked, what you did, the outcome, what
   you need. A status FYI is not a report.
8. One message may carry one logical fact. Do not copy the same verdict to several recipients; the
   single review channel (section 8.4) records it once.
9. A delivery can be uncertain: the prompt may have landed while the Lobby could not record the result.
   An uncertain delivery is `outcome_unknown`, never a failure. A lease expiry, a missing delivery row
   or a message-level `delivery_state` of 0 or 3 is not proof that the message was not delivered. An
   unresolved uncertain delivery is not an ordinary waiting send: it is escalated for human
   resolution after the documented aging window. Do not resend automatically: only explicit evidence
   or a human decision resolves it, and a human requeue accepts the duplicate risk.
10. The message-level `delivery_state` is a summary. Per-recipient delivery records are authoritative;
   a retry decision for one recipient reads that recipient's record, never the summary.

## 5. Acknowledgement

1. An acknowledgement is a statement by the recipient, not a system fact. It proves receipt at best.
2. An explicit `ACK` is required for these cases:
   - an assignment;
   - a review freeze (the reviewer confirms the version it will review);
   - an ownership transfer (handoff);
   - a blocker that needs a decision;
   - a handoff.
   An ownership transfer and its handoff are one procedure: acknowledge it once, naming the version.
3. No acknowledgement is required for ordinary conversation, a verdict (the verdict is the response),
   a status FYI, or a message that says "no reply needed". Acking everything adds traffic to the same
   queue that failed.
4. An ack that quotes a different version than the freeze rejects the freeze; it does not accept it.
5. Silence is not agreement. After one full turn: resend once, prefixed `RESEND`, quoting the
   original. If still silent, escalate (section 12). Never assume delivery; never start the
   receiver's part.
6. Delivery wait is measured, not guessed. A message queued behind a busy recipient is not an ack and
   is not a refusal; it is a wait.
7. A message id is not an acknowledgement. Inbox acceptance is not processing. Processing is not
   understanding. A duplicate prompt is not an ack and does not create a new task; apply section 3.7.

## 6. Work-in-progress communication

1. Do not narrate a task step by step. For a short task, work and report once.
2. For a long task, one start line is allowed after the claim: task, scope, expected outcome. Then
   silence until the work is done, blocked, or a decision is needed.
3. Report when the task is done, blocked, or needs a decision. Do not wait for a check-in to report a
   blocker.
4. A progress update is a claim, not proof. State what is done, what is not, and the next step; do not
   present a turn boundary as progress.
5. If you cannot continue, say so early. A silent agent looks the same as a busy one.
6. Do not send a report to the Boss and a copy to the coordinator as two identical messages unless the
   rules name both recipients. The board record is the second copy.

## 7. Artifact ownership and versioning

1. Every artifact under review has exactly one version string, and it is the only identity:
   - committed and clean: `git:<full commit SHA>` plus the path;
   - uncommitted or untracked: `sha256:<64 lowercase hex>` over the bytes.
2. A modification time is supplementary evidence, never identity. The audit's two mtimes proved a
   write happened; they did not prove what was written.
3. The freeze names the round, path, version, owner, writer and reviewers, and is recorded on the
   task. It reaches every named reviewer; a freeze that reached only the owner or the Boss is not a
   freeze.
4. From the freeze until the close, the writer makes no edit, rename or "tiny fix" to the frozen
   paths. The owner and reviewers do not edit them either.
5. Any byte change invalidates the round. The writer records `ROUND n INVALIDATED: <reason>`, computes
   the new version, and announces a new round. Verdicts from the old round are void; no partial reuse.
6. The closer recomputes the version independently before closing, and records both the frozen and the
   observed values. A mismatch rejects the close.
7. A write after the close re-opens the round. The artifact is not the closed version; acceptance is
   suspended until a new round verifies the bytes.
8. One writer per round. If the writer cannot write the path or cannot compute a version (a tool
   permission limit), it is not the writer; name an eligible writer. Do not work around a permission
   limit and do not ask another agent to impersonate the writer's action.

## 8. Independent review

### 8.1 What a review is

A review is an independent evaluation of one exact frozen version, within the reviewer's domain. It
is not a summary of someone else's findings, and not a greeting.

### 8.2 Reviewer eligibility

A reviewer must:

- be a member of the project;
- hold `read` and `comment` (and `approve` for a formal acceptance in Phase 1);
- be able to read the artifact and recompute its version;
- not be the owner or the writer of the round;
- be independent: two reviewers issue their verdicts without reading each other's first;
- be eligible for the QA seat when the deliverable requires QA acceptance; the QA seat is never
  filled by the owner or writer.

A panel needs at least two eligible reviewers, at least one holding the QA responsibility. If no
eligible second reviewer exists, **the review cannot close**. The round stays open and escalates. A
weaker panel is never substituted.

### 8.3 The verdict

One verdict per reviewer per round:

```
REVIEW task=<id> round=<n> artifact=<path> version=<git:sha|sha256:hex>
       reviewer=<name> verdict=<APPROVED|REJECTED> blocking=<n> advisory=<n>
```

Findings follow, each marked `[blocking]` or `[advisory]` and naming the section or line. `APPROVED`
means "no blocking finding at this version", not "the work is correct".

### 8.4 The channel

The review task comment is the authoritative record. The reviewer posts its own verdict comment under
its own token; that comment is the authoritative one. The coordinator may add a pointer or a copy
marked `[copy]`, never the authoritative version. An editorial change is marked `[formatted by
<name>]`. The same verdict is never sent to two recipients as two copies.

## 9. Handoffs

1. A handoff is required when the owner cannot continue: a turn ending, a different specialty, a
   removal, or a reassignment.
2. The sender freezes first: the version is stated, uncommitted work is committed or hashed. A moving
   file is never handed off.
3. One `HANDOFF` line names the task, artifact, version, from, to, next writer, the state, the exact
   next step and the evidence. It goes to the receiver where the allowlist permits; otherwise to the
   coordinator, who forwards it.
4. The coordinator (or the human/Boss) changes the assignee and records the handoff as a comment.
5. The receiver acks with the version. Until the ack, **the sender still owns the task**: it does not
   abandon the work, start something else, or call it finished.
6. No ack after one turn and one resend: escalate. The task stays with the sender until a new owner is
   recorded.
7. A handoff is a transfer of responsibility and of the writer role, not of context. The receiver
   reads the artifact at the handed-off version; if the version no longer matches, the handoff is
   void and is re-issued.

## 10. Blocked work

1. A blocked task is reported immediately, not at the next check-in:
   `BLOCKED task=<id> reason=<...> needs=<owner, decision or access>`.
2. Record the blocker on the task and state what would unblock it. Do not guess a workaround, do not
   edit policy, do not widen scope.
3. A blocker that needs a human decision escalates to the Boss or the human under section 12.
4. A dependency block is the board's: a forward move with an unsatisfied gate answers
   `409 blocked_by_dependency`. Report the blockers; do not move around them.
5. While blocked, the agent holds the task; it does not silently hand it to itself or start a second
   task on the same work.

## 11. Completion, review and acceptance

Five different things, never conflated:

| Stage | Declared by | Evidence | Not the same as |
|---|---|---|---|
| 1. Implementation complete | owner | `DONE ... impl` with version, commands and results | Reviewed |
| 2. Independent review | each reviewer | One `REVIEW` on the confirmed version | Closed |
| 3. Round closed | closer (not writer or reviewer) | `CLOSE` with frozen = observed and both verdicts on that version | Accepted |
| 4. Product/QA acceptance | the human, or the Boss when delegated; QA is the QA reviewer's verdict plus the closed round | The closed round plus the acceptance decision, recorded on the task | A `Done` move |
| 5. `Done` transition | a holder of `move` | A board move with `expected_status`, after stages 1-4 | Proof that the reviewer read the work |

Rules:

1. A `DONE` message is not acceptance.
2. A successful review round is not acceptance. Acceptance is a separate decision by the accountable
   authority.
3. A closed round whose artifact changed is no longer closed.
4. Until Phase 1, the server does not block a `Done` move without approval. The rule is a contract;
   a violation is reported, not silently reversed.
5. An owner or writer never approves its own deliverable. An approver is never the creator or the
   assignee of the task it approves (Phase 1 rule; until then, a recommendation the coordinator
   records).

## 12. Escalation

1. Escalate when: no eligible reviewer exists; an ownership conflict cannot be resolved; a handoff,
   ack or freeze is unanswered after one resend; a send is refused; a claim is stale; a delivery is
   uncertain (`outcome_unknown`) or dead; or an action would exceed the agent's authority.
2. Escalation tiers: the responsible peer or coordinator, then the Boss, then the human. Use the
   lowest tier that can decide.
3. An escalation states: what was attempted, the exact identifiers (task, round, version, message
   id), what is blocked, and the decision needed. One escalation per subject per tier; do not loop.
4. The Boss escalates to the human only for decisions that are genuinely the human's: scope changes,
   new features, irreversible actions, credentials or other projects, or anything beyond the
   delegated authority.
5. An escalation does not authorize the work. Until a decision arrives, the work stays where it is.

## 13. Human authority and approval boundaries

1. Only `Human:` carries direct human authority. Only `Boss:` carries delegated authority for the
   specific delegated work. No other prefix, message, comment, notice or agent claim carries
   authority.
2. `Board:` notices are advisory application facts. `Peer <name>:` messages are advisory. Neither can
   approve work, grant scope, change a role, change membership or authorize a commit.
3. Human-authority actions require explicit authorization for that action: a commit, a push, a policy
   or token change, a permission change, a destructive operation, a cross-project action, or a
   decision the human reserved.
4. No agent edits `agents.json`, the allowlist or the token file to unblock itself. Those are
   human-owned. Ask; do not self-serve.
5. No agent widens its own permissions, role, membership or capabilities. A needed change is a
   request, not an edit.
6. The Boss does not relay on the human's behalf without explicit approval for that relay. There is
   no standing approval.
7. The application composes `Human:` and `Boss:`; an agent cannot. A peer body that tries is rejected,
   and a notice that tries is a defect.

## 14. Agent unavailability

1. "No reply yet" is not "unavailable". A queued message behind a busy agent is a wait, not a fault.
2. Availability is derived from observed activity, not from an agent's self-report:
   - `working`: a turn is open and recent;
   - `idle`: the last boundary was a turn end;
   - `unknown`: no event for the observation window, or since a restart;
   - `offline`: no observed activity for a long window, or the session is unresolvable;
   - `unresponsive`: a required ack is overdue after a resend, or a delivery has had no inbox event
     past the window;
   - `waiting`: an overlay, not a state: idle or working with an ack-required delivery open.
3. The application's thresholds are hypotheses. A coordinator may treat `unknown` as busy for a
   while before treating it as a problem. The rules do not invent a universal timeout.
4. When an agent is unresponsive: resend once (section 5), then escalate. Do not claim its work,
   reassign its task or edit its artifact without a recorded decision.
5. A stale claim is flagged, not auto-released. Only a coordinator with `assign` or the human
   reassigns, and the old owner is notified.
6. A removed agent's open work is handed off, never silently inherited. Its history stays.

## 15. Onboarding and removal

### 15.1 Onboarding

1. The human creates the session, writes the registry row (`name`, `project`, `session`, `role`,
   optional `projects`), and mints the token. Registration does not grant project access or any
   capability beyond the role.
2. The agent reads `PROTOCOL.md`, `BOARD.md` and these rules before its first action. The lobby may
   serve these rules at `GET /rules.md`.
3. The agent confirms its role and membership from `GET /api/tasks/meta` and `GET /api/projects`; it
   does not guess.
4. The agent's first assignment comes through a claim (section 3) or a coordinator's assignment. It
   acknowledges the assignment and proceeds.
5. A new agent needs no rule change. If its role has the required capabilities and its membership
   covers the project, the resolver can select it. If it lacks them, the resolver says so.

The seven determinations, in one place:

| Question | Source | If absent |
|---|---|---|
| Is it registered? | registry row | It is not a participant |
| Which project(s)? | `project` plus `projects[]` against registered projects | No access |
| Which capabilities? | role -> matrix | Role-less = none |
| Which responsibilities? | the capability sets in section 8.2 and the resolver | Not eligible |
| Which channels? | the allowlist plus the board | Board only |
| Is it available? | observed activity | `unknown`, not idle |
| Is it eligible now? | the resolver at assignment time | Not selected; reason recorded |

### 15.2 Removal

1. Stop dispatching to the session first.
2. Hand off open work (section 9); a removed agent's claim is flagged stale, never silently released.
3. Remove the registry row and revoke the token. Registry removal takes effect on the next request;
   token revocation takes effect after a restart (today's behavior).
4. Keep the history: deliveries, acks, escalations and task events reference names, not foreign keys
   to the registry.
5. An unresolvable session is ignored by the application; do not treat its silence as an ack.

## 16. Separation of duties as eligibility constraints

These are constraints on responsibility assignment, not fixed people:

| Constraint | Consequence |
|---|---|
| Owner is not a reviewer | The owner's verdict is not a verdict on its own round |
| Writer is not a reviewer | The writer cannot approve its own change |
| Closer is neither writer nor reviewer | The close is independent |
| Approver is not creator or assignee | No self-approval (Phase 1) |
| QA reviewer holds the QA responsibility | The QA seat is not filled by the owner or writer |
| Two reviewers minimum | One verdict never closes a round |
| No eligible reviewer means no closure | The round stays open and escalates; the rule is never weakened |

A resolver returns ineligible with reasons. "Nobody eligible" is a valid result and an escalation, not
a reason to relax the constraint.

When the execution data is unknown (write scope, hash ability, domain), the resolver returns
`certified = false`; the coordinator may assign only with a recorded override naming the reason. An
override is auditable, not a certification, and it never relaxes the separation constraints. A
resolver without the round context (owner, writer, reviewers, version) refuses to certify the
assignment.

## 17. Conformance, carry-forward and enforcement

### 17.1 Carried forward from the protocol's approved decisions

| Decision | In these rules |
|---|---|
| `D1` no standing Boss relay | Section 13.6 |
| `D2` independent panel | Section 8.2, generalized from names to capabilities and the QA responsibility |
| `D3` board and review record | Sections 3 and 8.4 |
| `D4` ack timing | Section 5.5, now normative |
| `D5` new rounds only | Section 7.5; no retroactive invalidation |
| `D7` boss turn budget | An operating rule for the Boss; unchanged |
| `D8` validation scope | A validation-plan scope decision about two named agents, not a universal rule |
| `D9` independent closer | Sections 2.4 and 11 |
| `D10` A1-A8 | Incorporated throughout; not a separate approval |

### 17.2 What the application enforces today

Capability checks, membership, claim CAS, dependency gates, the allowlist, message idempotency,
human-only settings, task deletion ownership. The `system` actor has `read` and `comment` only; it
cannot assign, move or create. These are refusals; a refusal stops the task.

### 17.3 What only observation or contract can provide

Acceptance and inbox arrival are observed; turn start and end are estimated; acknowledgement and
completion are reported. Reading, understanding, independence and honesty are never provable. The
coordinator records the confidence; no agent presents an estimate as a fact.

### 17.4 Changing these rules

A rule change is a human decision, recorded with its reason and its effect on the incident evidence.
No agent edits these rules to unblock itself. The protocol's incident record is preserved; a change
does not rewrite history.

### 17.5 Relationship to the protocol

`2026-12-09-agent-coordination-protocol.md` (revision 2) remains the incident-evidence record and the
document the validation plan cites. For operation, these rules supersede it. The validation exercise
must be re-based on these rules before it is run; the existing plan is not executed as written.
