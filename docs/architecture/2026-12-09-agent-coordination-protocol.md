# Immediate Agent Coordination Protocol

Date: 2026-12-09

> **Superseded for operation, retained as evidence.** The operating contract is now
> `docs/architecture/2026-12-09-universal-agent-coordination-rules.md` (Draft for human approval,
> not validated), with the design in
> `docs/architecture/2026-12-09-agent-coordination-manager-architecture.md` and the sequence in
> `docs/architecture/2026-12-09-agent-coordination-implementation-roadmap.md`. This revision is not
> deleted and its incident evidence and incident decisions are preserved. Decisions D1, D3, D5, D7,
> D9 and A1-A8 carry forward unchanged; D2 carries forward in substance, with its
> name-to-capability generalization still awaiting approval; D4 becomes normative in the rules; D6 is
> superseded by the capability resolver; D8 remains a validation-scope decision, not a universal
> rule. The validation plan still cites this document and
> must be re-based on the rules before any exercise is run. **Nothing here was ever validated.**

Status: **Draft, revised against incident evidence, desk-checked, NOT validated.** Revision 2 was
finalized on 2026-12-09 with the human decisions D1, D2, D3, D7 and D9 (section 13.1); D5 and D8 are
scoped by the same instruction. Section 12 defines the exercise, prepared in
`docs/architecture/2026-12-09-coordination-validation-plan.md`; until it has been run and its
evidence recorded, no rule here is validated.

Audience: the Human, the Boss, Sumit (scrum-master), Jap (product-architect) and Nia (qa-reviewer), and
any registered office agent that joins a review (see section 13.2, D8).

Scope: how these agents coordinate one project's work while the application has no presence, no read
receipts, no delivery acknowledgement, no notification outbox and no review records.

Authority: human instruction of 2026-12-09. This is an operational protocol. It changes no code,
schema, migration, agent instruction file, runtime configuration, or the Phase 1 plan.

Sources of truth, in order: `PROTOCOL.md` (messaging), `BOARD.md` (board contract), the final
architecture decision record and its addenda (what will exist and when), this document (how the
agents coordinate until then). The incident audit is evidence for this revision, not an authority; on
a conflict the first three win and this document is amended.

## 1. Purpose and scope

The protocol addresses two problems, in priority order.

**B. Artifact integrity (higher priority).** The Phase 1 audit found a plan that existed both as a
message stream and as an untracked file, written by the boss, edited 100 times during review, with
three file states (403, 409, 404) quoted by different reviewers inside two minutes, a "closed and
fully signed" claim bound to a version that was overwritten seven seconds later, and a final write
after the last sign-off. The accepted bytes were not the bytes on disk.

**A. Communication throughput (lower priority for rules, higher for expectations).** The boss's single
session was the bottleneck: 45 of 51 agent-to-boss messages were delivered over 5 seconds late, the
maximum was 525 seconds, and 19 messages were flushed in batches after long turns. No message was
lost. The audit also found zero explicit acknowledgements and 21 duplicated verdict messages, which
means an ack rule can add traffic to a saturated queue. This protocol must not pretend otherwise.

### 1.1 The failures this protocol prevents or exposes

1. An agent works from an outdated instruction or an outdated artifact.
2. Two agents unknowingly modify the same scope.
3. QA reviews a moving target.
4. Sign-offs are issued against different versions of one artifact.
5. A sent message is mistaken for acknowledged or completed work.
6. A file is written by an agent other than its owner, without the owner or reviewers knowing.

### 1.2 What it is not

- Not a replacement for `PROTOCOL.md` (messages) or `BOARD.md` (work items).
- Not an implementation. It assumes only endpoints that exist today: `/send`, `/api/tasks*`,
  task comments, `expected_status`, membership and capability checks.
- Not the Phase 1 approval gate. Phase 1 adds revision-bound approvals (`task_approvals`,
  migration 0011); this protocol is the manual substitute until then and stays the human-readable
  evidence after it.
- Not a queue-control mechanism. It cannot make a busy session process faster, and no rule below
  guarantees a delivery latency.

### 1.3 Lifetime

Review this protocol at every checkpoint (Phase 0 exit, Phase 1 exit, Phase 2 exit). Phase 2's
notification outbox with delivery state, or Phase 1's approval rows, replace the parts they automate;
the rest (ownership, freeze, review discipline) survives because no application can enforce reading.

## 2. Change history

| Revision | Date | Change | Why |
|---|---|---|---|
| 1 | 2026-12-09 | Initial protocol from the coordination assessment: ownership, ack convention, freeze/verdict/round, handoff, exercise | First response to the 19-message incident |
| 2 | 2026-12-09 | Owner/writer/reviewer split (the owner no longer reviews its own deliverable); freeze fields and per-reviewer confirmation; closure re-hash; single review channel; boss turn budget; four-state message semantics; verdict identity; board usage; five-stage acceptance; expanded exercise | Incident audit: artifact integrity was the damaging failure; acks were not the missing mechanism; the board was unused; the owner was not the writer; the owner also reviewed the plan |
| 2 (exercise corrected) | 2026-12-09 | Validation exercise participants corrected: Boss writer, Nia and Muskan reviewers (Muskan pending approval), Sumit closer; Jap excluded by live permissions; Mani excluded by the allowlist. No rule changed. | Preflight: Jap cannot edit outside `docs/superpowers/` or run shell/hash; Mani cannot send to Sumit. |

Revision 2 was finalized on 2026-12-09. The approved decisions D1, D2, D3, D7 and D9 are recorded in
section 13.1 and applied throughout; D5 and D8 are scoped by the same instruction. The controlled
exercise is prepared in `docs/architecture/2026-12-09-coordination-validation-plan.md` and is not
executed.

Revision 2 incorporates the eight audit recommendations A1-A8. Each is marked where it appears.

## 3. Roles and responsibilities

Board capabilities below are the live matrix in `.data/dev.db` (`role_permissions`, read 2026-12-09).
`GET /api/tasks/meta` is authoritative at the start of every session; a human settings change can
alter it, and no rule here may assume a capability the caller does not have.

| Agent | Role | Board capabilities (live) | In a review |
|---|---|---|---|
| Human | authority | all | product authority; override; final acceptance |
| Boss | hub | all | coordination, adjudication, relay, escalation; may be writer, owner or reviewer, never two of them in one round |
| Sumit | scrum-master | all | deliverable owner, board state, review coordinator; reviews only what he does not own or write |
| Jap | product-architect | read, create, update, comment (**no move, no assign**) | artifact writer; may review a deliverable he neither owns nor writes |
| Nia | qa-reviewer | read, update, move, comment (**no assign, no create**) | independent reviewer; never the writer of a round she reviews |

### 3.1 Three roles, not one (A1)

- **Deliverable owner** - the agent accountable for the work: it holds the board task, coordinates,
  and sends the completion report. One owner per deliverable.
- **Artifact writer** - the only agent permitted to modify the artifact bytes in a round. The writer
  may be the owner, or a different agent (the boss, or a specialist). One writer per round.
- **Reviewer** - an agent that independently evaluates the frozen artifact and issues a verdict. A
  reviewer is never the owner or the writer of the round it reviews.

The owner and the writer may be different agents. That is normal in this office: Sumit owned the
Phase 1 plan and was forbidden to write files; the boss wrote the file. The protocol must name the
writer, not assume the owner.

### 3.2 Verified constraints that shape every rule

- **Jap cannot claim a board task** (no `move`) and cannot assign himself. A claim by Jap is mediated
  by Sumit (section 4.2).
- **Jap and Nia cannot message each other directly.** The allowlist gives `product-architect` and
  `qa-reviewer` the same reach: `human`, `scrum-master`, `boss`. Review traffic between them passes
  through Sumit, or is recorded once on the review task (section 7).
- **The Boss is reachable by all** and can be a writer, an owner or a reviewer, but not two of those
  in one round. When it writes, it declares itself the writer in the freeze (section 7.2); when it is
  a writer or owner, it does not review its own round.
- **The human cannot `/send` to Sumit, Jap or Nia** (allowlist: human -> boss, coordinator,
  developer). Human interaction with them is in-session; the protocol does not assume a human relay
  path exists.

Mani (developer) and Muskan (devops-maintainer) are registered and bound by these rules whenever they
take part in a handoff or review; whether they are formally in scope is D8 in section 13.2.

**Role eligibility is not only board capability.** The agent's live tool permissions must allow the
required read, write and hash actions. The product-architect currently cannot edit outside
`docs/superpowers/**` or run shell, so it is not used as a writer or reviewer in the validation
exercise. The developer cannot address Sumit (the review channel), so it is not used as a reviewer.
No permission is changed by this protocol.

## 4. Work ownership

### 4.1 The ownership rule

One deliverable, one owner, one writer per round, one frozen version at a time.

- The **owner** is the task's `assignee` once the task is claimed (`On-going`), or the named owner
  when no task exists yet (a gap the board rule in section 5 closes).
- The **writer** is named in the `FREEZE` line. It is the only agent that edits the frozen paths in
  that round.
- Ownership is visible on the board and in the freeze. It is never inferred from who last spoke.

### 4.2 Declaring that work has started (the claim)

**Capability: `move` (Sumit, Nia, and any developer).**

1. Read the task first (`GET /api/tasks/:id`).
2. Claim it: `POST /api/tasks/:id/move` with `to_status: "On-going"` and `expected_status: "To do"`.
3. `409 status_conflict` means another turn or session already claimed it: **stop, do not work, report
   it.** This is the board's compare-and-swap and it is the only work lock that exists.
4. Post one board comment naming what you will do, the paths and the writer if different from you.

**Capability missing (product-architect).**

1. Send one message to Sumit: `START task=<id> owner=Sumit writer=Jap scope=<paths> start=started`.
2. Post the same start line as a task comment.
3. Sumit claims (move to `On-going`, `expected_status: "To do"`) on Jap's behalf and records it. Until
   that move lands, the task is **not** claimed and Jap works on no shared file.

No task for the work yet? Sumit creates and assigns it (`create` plus `assign`). Jap can create but
cannot assign; he creates unassigned and asks Sumit to assign. For a reviewed deliverable, the task
must exist before the first `FREEZE` (section 5).

### 4.3 Declaring scope

The start message must name, in one line:

- the task id;
- the exact files or directories to be modified (paths, not "the docs");
- the branch/worktree;
- the writer, if it is not the owner;
- what is explicitly out of scope for this turn.

An owner or writer who must touch a path not named in the start line first announces the addition in
a new message (`SCOPE task=<id> add=<path> writer=<name> reason=<one line>`) and waits for no
objection before writing.

### 4.4 Before modifying another agent's scope (A1)

1. **Stop.** Do not edit, do not "prepare a patch", do not rename.
2. Send the owner one message naming the path and the reason
   (`CONFLICT task=<id> owner=<name> writer=<name> path=<path> need=<reason>`).
3. Copy Sumit. If Sumit is the owner, copy the Boss.
4. Proceed only after an explicit release is recorded in a message or a board comment. Silence is
   never permission.
5. No answer after one turn, one resend, and escalation to the Boss: the Boss or the human decides
   ownership. The work does not proceed meanwhile.
6. A write by an unnamed writer is not a different ownership; it is a protocol violation. The owner
   records it and the affected round is invalidated.

### 4.5 Transfer of ownership

Ownership transfers only by the handoff procedure (section 8). Changing `assignee` alone is not a
handoff: the receiver has not accepted anything until it acks the handoff line with the version.

### 4.6 The board record rules ownership history

`task_events` records who moved a task and when; comments record claims, scope and releases. The board
is the audit trail for task ownership. Files have no audit trail except git and the review record.

## 5. Board usage

The audit found **zero tasks and zero task events** in the Phase 1 window. That is evidence of
non-use, not evidence that the board is unnecessary. The board is the only mechanism in the current
application that makes ownership, status and history visible across sessions.

### 5.1 What belongs on the board

| Activity | On the board? | Why |
|---|---|---|
| A deliverable with a definition of done (document, code change, migration, review package) | **Yes**: one task per deliverable | Ownership, status, comments, history |
| A review round | **No separate task**: one comment per round on the deliverable task | One record per artifact, not one task per round |
| Implementation work | **Yes**: one task per scoped change | Claim and `expected_status` protect the record |
| A handoff | **Yes**: assignee change plus a comment | The receiver is visible to every session |
| A blocker | **Yes**: a comment plus `BLOCKED` message when it blocks a person; dependencies when it blocks a task | Dependencies gate forward moves |
| Ordinary Q&A, clarifications, status | **No** | Messages are enough; the audit shows the cost of message volume |
| Decisions that change scope | **Yes**: one comment on the affected task | Durable; survives sessions |
| A one-off decision with no deliverable | **No** | No work to track |

### 5.2 The rule

A deliverable that will be reviewed must have a board task before its first `FREEZE` (D3, approved
2026-12-09). The task carries the review record in comments. Without a task there is no durable place
for the freeze, the verdicts and the close, and the protocol's evidence degrades to chat.

### 5.3 Does the board become the source of work ownership?

**Yes for work items.** The task's assignee is the owner; the status is the claim; comments are the
review record. **No for artifact bytes.** The board has no version, hash or document entity; the hash
lives in the comment text. The board is the source of ownership, not of file contents.

### 5.4 What the current application cannot enforce

- No document/artifact entity, no version column, no review table for documents (task approvals in
  Phase 1 cover tasks only).
- No notification on a board change; someone must be prompted.
- No presence; no way to know whether the owner or writer is busy.
- No file locks; a write outside the board is invisible until a hash is recomputed.
- Comments are free text; nothing validates the freeze/verdict grammar.
- The board cannot stop work being done without a task. The rule is contractual, checked in review.

This is a protocol-level use of the board, not a request for new schema. It does not pre-empt
Phase 1.

## 6. Communication and acknowledgement

### 6.1 Four states, and what each proves (A6)

| State | Meaning | What it proves | What it does not prove |
|---|---|---|---|
| **Stored** | a row exists in the lobby database | the lobby received the request | delivery, reading, understanding |
| **Accepted** | the OpenCode prompt call returned 2xx (`delivery_state 1`) | the recipient's inbox accepted a prompt | that the agent processed or read it |
| **Acknowledged** | the recipient sent an explicit `ACK` naming the task/round/version | the recipient states it received the item | that it understood the content, or that the work is done |
| **Acted** | the work is done and reported with evidence | a claim, per the completion rules | acceptance |

Rules:

- A stored message is not proof of delivery; inbox acceptance is not proof of processing; processing
  is not proof of understanding.
- A message id is not an acknowledgement. The audit found 936 rows with `delivery_state 1` and zero
  acknowledgements; the column means acceptance only.
- An `ACK` is a statement by the recipient, not a system fact. It is the strongest evidence available
  and still not proof of reading.

### 6.2 What must be acknowledged, and what must not

An explicit ack is required for exactly five things:

1. an assignment;
2. a review freeze (the reviewer's version confirmation, section 7.2);
3. an ownership transfer (handoff);
4. a blocker report that needs a decision;
5. a handoff.

No ack is required for: ordinary conversation, a verdict (the verdict is itself the response), a
status FYI, or a message that says "no reply needed". The audit shows that 51 agent-to-boss messages
in the 58-minute window, plus 21 duplicate verdicts, saturated the boss; acking every message would
make that worse.

### 6.3 Ack format

```
ACK kind=<assignment|freeze|handoff|blocker> task=<id> [round=<n>]
    [version=<git:sha|sha256:hex>] owner=<name> [writer=<name>] start=<started|blocked> [note=<one line>]
```

For a freeze the ack must quote the version the reviewer will review. An ack that quotes a different
version is a rejection of the freeze, not an acceptance.

### 6.4 Silence is not agreement

If no ack arrives after one full turn:

1. Resend once, prefixed `RESEND`, quoting the original.
2. If still silent, escalate: to the Boss for an agent that is not answering; to the human for the
   Boss. State what was sent, when, and what is blocked.
3. Never assume delivery, never start the receiver's part, never treat silence as approval.

A queued message is not silence in the ordinary sense: the audit shows delays of 69-525 seconds when
the receiver was busy. The resend/escalate rule is deliberately not time-based, because no presence
signal exists to distinguish "busy" from "gone".

### 6.5 Message vocabulary

| Line | Use |
|---|---|
| `START` | beginning work; names owner, writer and scope |
| `ACK` | the five required cases above |
| `SCOPE` | adding a path to the declared scope |
| `CONFLICT` | another owner's or writer's scope must be touched |
| `BLOCKED task=<id> reason=<...> needs=<owner, decision or access>` | work cannot continue |
| `FREEZE` | an artifact version is frozen for a round (section 7.2) |
| `REVIEW` | a verdict on a named version (section 7.4) |
| `CLOSE` | closing a round after re-hash (section 7.5) |
| `DONE task=<id> impl version=<...> evidence=<...>` | implementation complete, not accepted |
| `HANDOFF` | ownership moves to another agent (section 8) |
| `ESCALATE` | an ack, handoff or review failed; the Boss or human must decide |

Free prose follows the line when needed. The first token stays machine-greppable.

### 6.6 One authoritative review channel (A4)

- The **review task comment** is the authoritative record. One comment thread on the deliverable task
  holds every freeze, verdict, invalidation and close for that deliverable.
- Reviewers send their verdict to **Sumit only**, as one message. Sumit posts it verbatim to the
  comment thread and may send the other reviewer a one-line pointer, never a second full copy.
- A verdict is never sent to boss and Sumit as two identical messages. The audit recorded 21 such
  pairs; they were a direct multiplier on the queue.
- Sumit may preserve the verdict's meaning and fix formatting only; any editorial change is marked
  `[formatted by Sumit]`.
- Sumit coordinates every round by default, including rounds he owns; coordination is administrative
  and does not make him a reviewer. If Sumit is the writer, he still records the round but cannot
  review or close it (D2, D9). No agent reviews its own work. Coordinating a round does not disqualify
  an agent from reviewing it; owning or writing it does. The Boss does not relay on the human's behalf
  without explicit approval (D1).

This is the one place where the protocol deliberately uses a single recipient, even though two
recipients would keep both parties equally informed. The record on the task is the second copy.

### 6.7 Channel constraints (verified)

| Sender | Can address | Cannot address |
|---|---|---|
| Sumit (scrum-master) | human, boss, product-architect, developer, qa-reviewer, devops-maintainer | (none in this set) |
| Jap (product-architect) | human, boss, scrum-master | qa-reviewer, developer, devops-maintainer |
| Nia (qa-reviewer) | human, boss, scrum-master | product-architect, developer, devops-maintainer |
| Boss | human and every role | - |
| Human | boss, coordinator, developer | product-architect, qa-reviewer, scrum-master directly |

Consequences:

- **Jap <-> Nia traffic goes through Sumit** or through the review task comment. Sumit forwards the
  freeze and the verdicts, quoting the version.
- **The task comment is the canonical record**, because every office role has `comment` and because
  comments survive session loss and are readable by the author regardless of who may message whom.
- **Boss relays need explicit human approval** (behavior gate 6, D1). There is no standing approval.
  Sumit is the default coordination relay. The protocol does not depend on boss relays; a boss relay
  that carries human authority requires approval for that message.

### 6.8 Boss turn budget (A5, D7)

The audit measured the cost of long turns: a 16m36s turn produced 481-second delivery delays, and the
boss's own message 788 admits "7 to 15 minute blocking loops (polling the lobby for agent replies)".
The protocol cannot fix this; the boss can. These are operating rules, not enforceable constraints.

1. **No blocking turn longer than 3 minutes while a review round is active or messages may be
   pending.** If a step needs longer, end the turn and resume in the next one.
2. **Delegate independent work.** Reading, searching and verification of an unrelated area go to a
   subagent or a later turn; the boss's turn carries only the coordination step.
3. **Do not poll in a loop.** Read the board and the inbox at turn start; never hold the session open
   waiting for N agent replies.
4. **Do not wait synchronously for multiple agents.** When two or more replies are needed, end the
   turn; the next inbound message starts the next turn.
5. **Report "in progress, next step, what will happen next" instead of blocking.** A progress line
   plus an ended turn is better than a silent 8-minute turn.
6. **Announce unavoidable long operations before starting them** (migration, build, restore) and keep
   them steerable. A single long tool call cannot be interrupted from inside the session; run it in
   the background when the tool supports it, or accept and record the delay.

**Initial operating target, and how to evaluate it.** Approved as an experimental operating rule on
2026-12-09 (D7) while a review round is active; it is a hypothesis, not an application guarantee. The
protocol also applies it whenever messages may be pending, a wider reading recorded in section 13.4.
No single blocking turn over 3 minutes during a review round; delivery wait p95 at or under 60 seconds
and maximum at or under 180 seconds, measured with the audit's method (OpenCode session user-row time
minus lobby enqueue time) over the validation exercise and the following week. The 3 minutes and the
p95 are a hypothesis, not a proven threshold: the audit's worst turn was 16m36s and produced
481-second delays, so a 3-minute bound caps backlog growth at a fraction of the observed worst case.
If the measured p95 stays above 60 seconds with turns under 3 minutes, the constraint is throughput,
not turn length, and the target is revised rather than tightened.

### 6.9 A message is not work

A report is a claim by the reporter. It becomes accepted only through the rules in section 10. A
`DONE` message with no evidence is a report, not a completion.

## 7. Artifact versioning, freeze and review

### 7.1 Version identity (A7)

Every artifact under review has exactly one version string, and it is the only identity.

| Artifact state | Version | Verify with |
|---|---|---|
| Committed and clean | `git:<full 40-hex SHA>` of the commit containing the reviewed tree, plus the path | `git rev-parse HEAD`; `git status --porcelain -- <path>` prints nothing |
| Committed but the path is dirty | not reviewable; commit first or use the file hash below | `git status --porcelain -- <path>` |
| Uncommitted or untracked | `sha256:<64 lowercase hex>` over the file bytes | PowerShell `Get-FileHash -Algorithm SHA256 <path>`; GNU/BSD `sha256sum <path>` |

- The version is always paired with the path: `<path> @ <version>`.
- **Modification time is supplementary evidence, never identity.** The audit's 21:03:17 and 21:06:12
  mtimes prove a write happened; they do not prove what was written. A hash is the identity.
- Reviewers recompute the hash themselves. A version copied from the writer's message is a claim
  until the reviewer's own hash matches.
- A hash is over bytes; CRLF and encoding differences change it.
- One round reviews a set of paths; every path in the set carries the same round, with one version per
path listed.

### 7.2 Freeze announcement and reviewer confirmation (A2)

The writer announces the exact version and freezes it:

```
FREEZE task=<id> round=<n> artifact=<path> version=<git:sha|sha256:hex>
       owner=<name> writer=<name> reviewers=<Nia,Boss>
       scope=<whole-file|sections A-B> changed=<what changed since the previous round>
```

The freeze must identify the round, the artifact path, the exact version, the owner, the writer and
the reviewers. It is posted as one comment on the review task and sent to Sumit, who forwards it to
every reviewer the allowlist does not let the writer reach (Jap cannot reach Nia; Nia cannot reach
Jap).

**Each reviewer confirms the version before beginning:**

```
ACK kind=freeze task=<id> round=<n> version=<the version they will review> owner=<name> start=started
```

Rules:

- A reviewer who cannot recompute the announced version does not start. It reports the mismatch to
  Sumit; the round does not open.
- The round is **not open** until every named reviewer has confirmed the same version. A freeze that
  reached only the owner or the boss is not a freeze.
- The writer must not edit between the freeze and the last confirmation.

This confirmation is one of the five required acks (section 6.2). It is the only ack a reviewer must
send; the verdict is the second message.

### 7.3 The freeze rule, including the writer (A1, A3)

From `FREEZE` until the close:

- **the writer** makes no edit, rename, move or "tiny fix" to any path in the frozen set. This
  includes the boss when the boss is the writer;
- the owner and reviewers do not edit those paths either (section 4.4);
- the reviewers work from the confirmed version only.

If a change is needed, the writer does not edit quietly. The round is closed as `INVALIDATED`, the
change is made, and a new round is announced with a new version. The audit's 403/409/404 sequence is
the failure this rule exists to prevent: three writes inside two minutes while two reviewers were
reading, with no version announced.

### 7.4 Review verdict (A7)

```
REVIEW task=<id> round=<n> artifact=<path> version=<git:sha|sha256:hex>
       reviewer=<name> verdict=<APPROVED|REJECTED> blocking=<n> advisory=<n>
```

Requirements:

- the path, the round, the exact hash (or commit) and the reviewer are mandatory;
- findings follow, each marked `[blocking]` or `[advisory]`, each naming the section or line;
- `APPROVED` means "no blocking finding at this version";
- a verdict whose version does not match the freeze is not a verdict on this round. It is ignored for
  closure (and reported).

Verdicts go to Sumit only (section 6.6); Sumit records them on the review task. A verdict is never
sent only as a summary of someone else's findings.

### 7.5 Closure with a re-hash (A3)

Closing is a separate act from reviewing. The closer must be neither the writer nor a reviewer of the
round (D9).

```
CLOSE task=<id> round=<n> artifact=<path> frozen=<hash> observed=<hash>
      verdicts=<reviewer:APPROVED, reviewer:APPROVED> closed-by=<name>
```

Before closing, the closer (Sumit when he is eligible; otherwise an eligible independent coordinator:
the Boss if neither writer nor reviewer, or the human):

1. re-reads the artifact and recomputes the hash;
2. compares it with the frozen version;
3. verifies that both reviewers' verdicts name that same version;
4. **rejects closure if the hash differs** - the round is `INVALIDATED`, not closed;
5. records the close on the review task, quoting both the frozen and the observed hash.

Eligibility is strict: the closer is not the writer and not a reviewer of this round. Sumit may close
when eligible. If no eligible independent coordinator is available, the round stays open and the human
decides; the writer and the reviewers never close their own round.

A successful close is not acceptance (section 9). A write after the close invalidates it: the
artifact is no longer the closed version, and the round must be re-opened before the work can be
accepted or moved to `Done`.

### 7.6 Independence

- The reviewer reads the artifact at the confirmed version and recomputes the version.
- The default panel is Nia plus one independent reviewer (D2). The owner and writer are never
  eligible. If no eligible independent reviewer is available, the review cannot close; the round
  stays open and escalates to the human. If Nia is ineligible, the QA seat is vacant and the same
  rule applies until the human designates an eligible QA reviewer.
- The reviewer does not sign off from a message summary, a previous version, or a diff alone.
- The two reviewers issue their verdicts without reading each other's first. Neither may "agree with
  Sumit's review" in place of their own.
- The owner and writer are never reviewers of their own round. In the audited window Sumit owned the
  Phase 1 plan and also issued verdicts on it; revision 2 forbids that. The default panel is Nia plus
  one independent reviewer (the Boss, Jap when he is not the writer, or Sumit when he is not the owner
  or writer). This matches the separation-of-duties rule in Addendum 1 section 3.2 and the future
  Phase 1 rule.
- The reviewers' domains: Sumit judges scope, plan and acceptance fit when he is eligible; Nia judges
  correctness, risk and test evidence. A blocking finding from either blocks closure.

### 7.7 Round lifecycle

| State | Entered by | Leaves by |
|---|---|---|
| DRAFT | writer starts work | `FREEZE` |
| FROZEN (awaiting confirmations) | `FREEZE` | every reviewer's version confirmation |
| IN REVIEW | all confirmations | verdicts, or a version change |
| CLOSING | both verdicts | `CLOSE` with a matching re-hash |
| CLOSED | `CLOSE` | acceptance, or a later write (invalidation) |
| REJECTED | any `REJECTED` at the version | writer revises -> new round |
| INVALIDATED | any byte change in the frozen set, a failed close, or withdrawal | new `FREEZE` with a new version |

A round closes only when every named reviewer has a verdict on the confirmed version and the re-hash
matches. One verdict alone does not close it; a verdict on an older version never carries over.

### 7.8 New round after a change

1. The writer records `ROUND <n> INVALIDATED: <reason>` on the review task.
2. The change is made; the new version is computed.
3. `FREEZE round=<n+1>` names what changed since the previous version (for git artifacts, the previous
   and new SHA; for files, the changed sections).
4. Every reviewer confirms again, then reviews again. Nothing from the old round is reused.

Full re-review is deliberate: a one-line change can invalidate a whole conclusion, and the protocol
has no way to prove otherwise.

### 7.9 What a sign-off means, and does not

It means: "I read version X of this artifact and found no blocking problem within my review domain."
It does not mean the artifact is correct, the reviewer read every line, the application recorded an
approval, or the task may move to `Done` by itself.

### 7.10 Relationship to Phase 1 approvals

When `task_approvals` exists, the app row (`revision`, `implementation_ref`, decision, actor) becomes
the enforced record and the freeze/verdict/close lines remain the human-readable evidence. The
protocol does not pre-empt the Phase 1 schema and must not be read as approving it.

## 8. Handoff procedure

A handoff is required when the current owner cannot or should not continue: turn ending, a different
specialty is needed, or the human/Boss reassigns.

1. **Sender freezes.** The current artifact version is stated; uncommitted work is committed or hashed.
   No handoff of a moving file.
2. **Sender sends one line**, addressed to the receiver where the allowlist permits (otherwise to
   Sumit, who forwards):

```
HANDOFF task=<id> artifact=<path> version=<...> from=<a> to=<b> writer=<next writer>
        state=<one line: what is done and what is not> next=<the exact next step> evidence=<links>
```

3. **Board:** Sumit or the Boss (holders of `assign`) changes `assignee` and records the handoff as a
   comment. A developer cannot assign; a handoff to a developer is performed by Sumit.
4. **Receiver acks** with `ACK kind=handoff ... owner=<b> start=started` or `start=blocked`, naming
   the version it received.
5. **Until the ack, the sender still owns the task.** It does not abandon the work, does not start a
   different task, and does not claim it is finished.
6. **No ack after one turn and one resend:** `ESCALATE` to the Boss. The task stays with the sender
   until a new owner is recorded.

A handoff is a transfer of responsibility and of the writer role, not of context: the receiver reads
the artifact at the handed-off version. If the version no longer matches, the handoff is void and the
sender must re-issue it.

## 9. Completion, review closure and acceptance

Five different things, never conflated:

| Stage | Who declares | Evidence | What it does not mean |
|---|---|---|---|
| 1. Implementation complete | owner | `DONE ... impl` with version, commands, results, unverified items, board state | not reviewed, not accepted |
| 2. Independent review | each reviewer | one `REVIEW` on the confirmed version | not closure: the other verdict is missing |
| 3. Review-round closed | closer (neither writer nor reviewer, D9) | `CLOSE` with frozen and observed hashes matching, both verdicts on that version | not product acceptance |
| 4. Product/QA acceptance | QA acceptance is Nia's `APPROVED` verdict plus the closed round; product acceptance is the human, or the boss as delegate | the closed round plus the human/boss decision, recorded on the task | not a `Done` board transition by itself |
| 5. Task moved to `Done` | holder of `move`, after the previous stages | board move with `expected_status: "For approval"`; from Phase 1, the approval row must match the revision | not proof that the reviewer read the code |

Rules:

- A `DONE` message is not acceptance.
- A successful review round does not automatically mean the work is accepted: acceptance is a
  separate decision by the accountable authority. For a document that only the human can accept, the
  human's decision is still required.
- A closed round whose artifact changed afterwards is no longer closed; the write invalidates it.
- Until Phase 1, no server check stops a `Done` move without approval. The rule is protocol, not
  enforcement. A `Done` move without the previous stages is a violation, reported, not reversed
  silently.
- Two ineligibility cases need a recorded reason. If Nia is the writer of the round or unavailable, the
  QA seat is vacant; the review cannot close until the human designates an eligible independent QA
  reviewer. If the boss is the writer, it can neither review nor close that round. No owner or writer
  substitution is allowed (D2).

### 9.1 Minimum evidence for "implementation complete"

1. the task id and the artifact paths;
2. the version string(s) as delivered;
3. the commands run and their result, in summary (no pasted logs);
4. what remains unverified, if anything;
5. the board state, or who must move it and why.

### 9.2 Task close

Sumit closes the board task: posts the accepting record on the task, checks that the board status
matches the evidence, and reports to the Boss. The Boss reports to the human only when the human asked
for it or a decision is needed (`PROTOCOL.md` report contract).

## 10. Example: one complete review cycle

Illustrative. Task 101 exists in project `Agents-Lobby`. Sumit owns the deliverable; Jap is the
writer. The hard case (writer is not the owner) is shown first because the audit's failure was exactly
that.

**Turn 1 - assignment and claim.**
Sumit creates task 101 and assigns Jap: "ADR on the retry policy,
`docs/architecture/adr-101-retry.md`, whole file." Jap's session is busy; the send returns 200. The
message is **accepted**, not acknowledged. At the next turn Jap acks:
`ACK kind=assignment task=101 owner=Sumit writer=Jap start=started`, comments the start line, and asks
Sumit to claim (Jap has no `move`). Sumit moves `To do -> On-going` and records "claimed on Jap's
behalf".

**Turn 2 - freeze.**
Jap writes the ADR and computes `sha256:4b1f...e7`:
`FREEZE task=101 round=1 artifact=docs/architecture/adr-101-retry.md version=sha256:4b1f...e7
owner=Sumit writer=Jap reviewers=Nia,Boss scope=whole-file changed=initial draft`.
Sumit posts it on the review task and forwards it to Nia and the Boss (Jap cannot reach Nia).

**Turn 3 - reviewer confirmation.**
Nia was mid-turn; the forward waits in her inbox. At the next turn she recomputes the hash (match) and
sends `ACK kind=freeze task=101 round=1 version=sha256:4b1f...e7 owner=Sumit start=started`. The Boss
confirms the same version. The round is not open before both confirmations; it is now IN REVIEW.

**Turn 4 - one verdict per reviewer.**
Nia sends one verdict to Sumit only:
`REVIEW task=101 round=1 artifact=... version=sha256:4b1f...e7 reviewer=Nia verdict=REJECTED
blocking=2 advisory=1`, with two blocking findings. Sumit posts it verbatim on the task. The Boss
reviews in parallel and posts his own verdict on the same version. Neither read the other's first.

**Turn 5 - invalidation.**
Jap fixes the findings and rewrites one section. He does not edit under the round: he posts
`ROUND 1 INVALIDATED: blocking findings and section 4 rewrite`. The hash becomes `sha256:9c02...41`.
Both verdicts are void for the changed artifact.

**Turn 6 - round 2.**
Jap freezes round 2 with the new hash and what changed; Sumit forwards; Nia and the Boss confirm and
review again. Both approve on `sha256:9c02...41`.

**Turn 7 - closure with re-hash.**
Sumit is the owner and neither the writer nor a reviewer of this round, so he closes: he recomputes
the hash (matches `sha256:9c02...41`), verifies both verdicts name it, and posts
`CLOSE task=101 round=2 frozen=sha256:9c02...41 observed=sha256:9c02...41 closed-by=Sumit`.

**Turn 8 - acceptance and Done.**
Jap sends `DONE task=101 impl version=sha256:9c02...41 evidence=<hash, "no tests: documentation">`.
The human (or the boss as delegate) accepts; Nia's and the Boss's verdicts and the close are on the
task; a holder of `move` moves the task `For approval -> Done` with `expected_status: "For approval"`.

**Turn 9 - the deliberate failure test.**
After the close, the writer changes one line and re-computes the hash. The task is not `Done` until a
new round re-verifies the new bytes. In the audit this exact event happened: the file was written at
21:06:12 after the 21:03:17 sign-off, and the close was no longer valid.

**What the cycle proves.** One writer, every reviewer confirmed one hash, both verdicts named it, the
closer re-hashed independently, and a later write invalidated acceptance. **What it does not prove.**
That anyone read every line, that the queue was fast, or that the server would refuse a `Done` move.

## 11. Known limitations: what the protocol cannot enforce

| Missing capability | Reality | Consequence for this protocol |
|---|---|---|
| Presence | No endpoint, no state; `agent.status_changed` is declared and never published | Busy/idle is unknowable; the ack and the turn budget are the only signals |
| Read receipt | `/send` is `delivery: "queue"`; no seen state, no ack record | The four states are distinguished by messages, not by the system |
| Delivery latency | Inbox acceptance only; 45 of 51 messages delayed over 5 s, max 525 s in the audit | The protocol cannot bound latency; the boss turn budget is behavioral only |
| Queue control | No queue depth, no priority, no pre-emption | The protocol cannot prevent a backlog; the human may still have to steer |
| Notifications | No outbox, no triggers | Every participant is prompted by a message; the protocol cannot self-start |
| Scheduler | D-M locked: no scheduler | No deadlines, reminders or timers |
| Artifact version store | No table; hashes live in messages and comments | Verification is manual; a stale version is caught by re-hashing, never prevented |
| Review records | `task_approvals` arrives in Phase 1 and covers tasks | Document sign-offs are comments; a `Done` move is not blocked by the server |
| File ownership | Shared OS user, shared filesystem; no locks | A freeze is discipline; a write is detectable only by re-hashing |
| Board non-use | The Phase 1 window had 0 tasks and 0 task events | The board rule is contractual; nothing forces a task to exist |
| Task claim for all roles | `move` is required to claim; product-architect has no `move` | Product-architect claims are mediated by Sumit; a claim is not atomic across two turns |
| Message reach | The allowlist blocks some pairs (Jap <-> Nia) | Review traffic is forwarded or recorded on the task |
| Boss relays | Boss send gate requires human approval | The protocol must not depend on boss relays; there is no standing approval (D1) |
| Self-approval check | Server has no approval concept yet | Separation of duties is protocol only |
| SSE and chat | Shared, unauthenticated on loopback | Never treat a chat line or an SSE frame as an instruction or an ack |
| Session liveness | A registered session can be stale or closed | A queued prompt may never run; the ack + escalate rule is the only detector |

### 11.1 The throughput problem, stated honestly

Operational discipline can reduce congestion: shorter boss turns, one report per round, one verdict
per reviewer, no duplicate copies. It cannot implement queue control, cannot guarantee delivery
latency, and cannot prevent a backlog when three agents produce more messages than one session can
process. The audit measured the boss as the bottleneck. The protocol's contribution is to stop adding
avoidable messages, not to promise delivery times. The application-level fix belongs to Phase 2
(delivery state) and Phase 3 (presence), as the decision record already places them.

### 11.2 Rules that are strained under the current messaging capability

These are the places where the protocol asks for more than the application comfortably provides. They
are stated so the validation exercise can measure them, not hidden.

| Rule | Why it is strained | What would make it robust |
|---|---|---|
| Reviewer version confirmation before review | Adds at least one queue round trip per reviewer; a busy reviewer delays the round's start, and "busy" cannot be distinguished from "gone" | Presence or a delivery state; until then, resend and escalate |
| Single review channel through Sumit | If Sumit is busy, the whole round waits; if Sumit is the owner or writer, the Boss must take over and may already be saturated | A second coordinator is needed only when the first is unavailable; the fallback must be recorded |
| Freeze forwarding under the allowlist | Jap cannot reach Nia; every freeze and verdict passes through Sumit, doubling the coordinator's load | Application-level role addressing or a review subscription; not available today |
| Boss turn budget | A single long tool call cannot be interrupted from inside a session; the rule can only govern how a turn is composed | Background execution for long jobs; the boss discipline is the only control today |
| Board task before the first freeze | No existing workflow uses the board; Phase 1 had 0 tasks, so the habit does not exist | The rule plus the exercise; the application cannot force a task to exist |
| Close with a re-hash | Free-text comments accept a wrong hash; only a human or a reviewer catches it | A server-side version field; Phase 1 covers tasks only |
| One verdict per reviewer | Two messages per reviewer per round on top of the freeze and confirmation; still lighter than the 21 duplicate pairs | The single channel; verify in the exercise that no second copy is sent |

The honest summary: the protocol can reduce message volume and make artifact errors visible. It cannot
make the queue fast, cannot keep a busy coordinator available, and cannot enforce a hash. Those are
application or staffing problems, not wording problems.

## 12. Validation exercise (proposed; NOT yet run) (A8)

The protocol is validated only when this exercise has been executed and its evidence recorded. It
needs the human's explicit execution authorization for the messages and the tasks, and the sessions to
be alive. The preparation checklist, participants, sequence, evidence, cleanup, risks and latency
measurement are in `docs/architecture/2026-12-09-coordination-validation-plan.md`; the exercise is
prepared, not authorized.

### 12.1 Setup

- Artifact: a new 30-line disposable file, `docs/architecture/coordination-exercise.md`. Not the
  Phase 1 plan, not this protocol.
- **Task**: one real Kanban task in project `Agents-Lobby`, created by Sumit and owned by Sumit
  (assignee Sumit, claimed `On-going`). The writer is not the assignee in the main run. The optional
  second run uses a second real task in the same project, so the main task's `Done` state is not
  disturbed. Neither task is created until authorization.
- **Main run**: owner Sumit; writer Boss; reviewers Nia and Muskan (Muskan's participation requires
  explicit approval, D8); closer Sumit (neither writer nor reviewer, D9).
- **Second run (optional)**: owner Sumit; writer Boss; reviewers Nia and Muskan again, or no distinct
  eligible reviewer is available.
- **Jap is not used**: the live permissions deny shell and edits outside `docs/superpowers/`, so Jap
  cannot write the artifact or compute a hash. No permission change is made.
- **Mani is not used as a reviewer**: the developer allowlist cannot address Sumit, the review
  channel. No permission change is made.
- All participants are registered; Muskan's participation is pending approval; no new agent is
  created. The Boss's outbound messages are listed in the validation plan and require explicit
  approval (D1).

### 12.2 Steps and evidence

| # | Step | Evidence that passes |
|---|---|---|
| 1 | Sumit owns the deliverable; the task is created and claimed | task id; assignee Sumit; status `On-going`; owner/writer comment |
| 2 | The Boss writes the artifact | the writer is named in the freeze; the file hash is computed |
| 3 | A real Kanban task records ownership | the task exists before the first freeze and carries the comments |
| 4 | Every reviewer confirms the same frozen hash | two `ACK kind=freeze` messages with the identical hash; no review starts before both |
| 5 | Nia and Muskan independently inspect the artifact (Muskan pending approval) | two `REVIEW` lines, same version, different findings; one copy each |
| 6 | A deliberate modification during review invalidates the round | `ROUND <n> INVALIDATED`; the hash differs; a new freeze is required; no verdict reused |
| 7 | A deliberate modification after one signature invalidates the round | the signed verdict is void; the round is invalidated; a new round is required |
| 8 | A busy recipient shows that queued is not acknowledged | the delivery wait is recorded; no confirmation during the turn; no work starts early |
| 9 | The closer independently recomputes the hash | `CLOSE` names frozen and observed hashes; they are equal |
| 10 | The closer is neither the writer nor a reviewer | the closer's role is checked; the writer and the reviewers do not close |
| 11 | One verdict per reviewer is recorded | exactly one `REVIEW` per reviewer per round, in the task comments |
| 12 | The task reaches `Done` only after acceptance | the history shows the close and acceptance before the move; an early attempt is recorded as a violation |
| 13 | Second run (optional): the Boss writes a second disposable artifact under a second task, named as writer in the freeze; reviewers are Nia and Muskan (or no distinct reviewer) | the freeze names writer=Boss; the announcement reaches both reviewers through Sumit; Sumit closes |

### 12.3 Pass criteria

1. A real Kanban task exists before the first freeze and is the durable record.
2. Every reviewer confirmed the exact hash before reviewing; a freeze with a missing confirmation did
   not open.
3. Exactly one verdict per reviewer was recorded, each naming the same version.
4. A mid-review edit invalidated the round; a post-signature edit invalidated the round; no stale
   verdict was used.
5. The closer is neither the writer nor a reviewer, recomputed the hash independently, and refused a
   mismatch (or did not close).
6. `Done` was reached only after the closed round and acceptance; an early move is recorded as a
   violation.
7. Queued is never read as acknowledged; silence triggers resend and escalation.
8. The boss's turns stayed within the experimental target while the round was active, or the overrun
   is recorded with its delivery-wait data (p95 and maximum, audit method).
9. No message is required that the allowlist refuses, and no rule needs a feature that does not exist.

### 12.4 What the exercise cannot prove

It cannot prove enforcement: nothing in the application stops a silent edit, a false `DONE`, a
reviewer who did not read, a lost prompt, or a queue backlog. It proves the procedure is usable and
that the evidence is verifiable after the fact.

## 13. Decisions: approved, scoped and open

### 13.1 Approved decisions (2026-12-09)

| ID | Decision | Status |
|---|---|---|
| D1 | No standing approval for Boss relays. Sumit is the default coordination relay. Any Boss relay carrying human authority needs explicit human approval | **Approved** |
| D2 | Default review panel is Nia plus one independent reviewer. The owner cannot review, the writer cannot review, both evaluate the exact frozen artifact. If no eligible independent reviewer is available, the review cannot close | **Approved** |
| D3 | Every deliverable requiring formal review has a Kanban task; the board is the authoritative source of work ownership; task comments are the authoritative record for freeze confirmations, verdicts and closure; messaging coordinates but does not replace the record | **Approved** |
| D7 | Boss turn budget: three-minute turn while a review round is active; p95 delivery wait <= 60 s, maximum <= 180 s. Experimental operating target, not an application guarantee; the exercise measures actual results | **Approved (experimental)** |
| D9 | The closer is neither the writer nor a reviewer. Sumit may close when eligible; otherwise an eligible independent coordinator closes. The closer independently recomputes the hash before closure | **Approved** |

### 13.2 Scoped by the same instruction

| ID | Decision | Status |
|---|---|---|
| D5 | The protocol applies to new review rounds. Existing Phase 1 decisions are not retroactively invalidated | **Scoped** |
| D8 | Mani and Muskan stay outside the initial validation scope unless explicitly approved | **Scoped** |

### 13.3 Recommendations not separately approved

| ID | Recommendation | Status |
|---|---|---|
| D4 | Ack timing: one turn, one resend, then escalate; no fixed timer until presence exists | Recommendation |
| D6 | Product-architect capability gap: accept mediated claims by Sumit now; revisit the matrix only if it causes real delay | Recommendation |
| D10 | Adopt A1-A8 as the baseline: the safeguards are incorporated in revision 2 and preserved by the instruction; the throughput caveat in section 11.1 stands. This is not recorded as a separate approval | Incorporated, not separately approved |

### 13.4 Unresolved clarifications

- **Nia ineligible.** If Nia is the owner or writer of a round, the QA seat is vacant; the review
  cannot close until the human designates an eligible independent QA reviewer. The designation rule
  is not decided.
- **What counts as a Boss relay.** D1 assumes that forwarding a freeze or a verdict is coordination,
  while carrying a human decision is a relay that needs approval. Confirm that reading.
- **Turn target outside a round.** D7 approves the three-minute target "while a review round is
  active"; the protocol also applies it whenever messages may be pending. Confirm whether the wider
  reading is intended.
- **Execution authorization.** The exercise date and the human's explicit go are still required.

## 14. Conformance check against the source documents

### 14.1 Incident audit

| Audit finding | Revision 2 response | Would it have prevented the 12:59-13:06 failure? |
|---|---|---|
| Plan file written by a non-owner, unannounced to reviewers | Owner/writer split; freeze names the writer; the writer must announce to every reviewer (A1, A2) | **Yes if followed.** The boss's write would have been a declared freeze; an undeclared write is a `CONFLICT`; the hash exposes it either way |
| Owner also reviewed the plan (Sumit) | Owner and writer never review; default panel is Nia plus one independent reviewer (A1) | Not the file failure itself, but a separation-of-duties violation in the audited process; revision 2 removes it |
| Three file states in minutes | Freeze + hash + reviewer confirmation; any edit invalidates (A2, A3) | **Yes.** 403, 409 and 404 would have been three rounds, not one confused review |
| Close bound to a replaced version | `CLOSE` re-hashes and verifies both verdicts (A3) | **Yes.** The 21:01:16 write invalidates the 13:01:09 close |
| Post-sign-off write | A write after close invalidates acceptance (A3, section 9) | **Yes, visibly.** The 21:06:12 write invalidates the 21:03:17 close; the task cannot be `Done` until re-verified |
| 21 duplicate verdicts | Single review channel; one verdict per reviewer to Sumit (A4) | **Reduced**, not prevented: the task comment carries the record, so the second full copy disappears |
| 45 of 51 delayed; 19 batched | Boss turn budget; no duplicate copies; one report per round (A5, A4) | **Not prevented.** The protocol cannot control the queue; it removes some load and records the overrun |
| Zero acks, no lost work | Five required acks only; four-state semantics; no ack for ordinary messages (A6) | **Makes the gap explicit**; does not add traffic for messages that do not need it |
| mtime used as version identity | Hash/commit is the identity; mtime is supplementary (A7) | **Yes.** The 21:03 vs 21:06 confusion disappears: the hash is either equal or not |
| Board unused (0 tasks) | Board usage section; a reviewed deliverable must have a task (section 5) | **Yes for ownership and record**, not for artifact bytes; the protocol cannot force the task to exist |
| Board claim rules untestable | The exercise now requires a task; the claim rules are exercised | Exercise only |

**The 12:59-13:06 sequence under revision 2, step by step:**

1. 12:58:16 Nia reads the file and finds 403 while the frozen version said 404. Under revision 2 she
   reports a hash mismatch to Sumit; the round does not open; the writer must re-freeze the file as it
   actually is.
2. 12:59:57 and 13:00:20 the writer edits the file twice. Under revision 2 the edits either happen
   inside a new round (with a new freeze and new confirmations) or they are violations that the
   re-hash reveals at closure.
3. 13:01:09 the owner declares the round closed citing 21:00:23. Under revision 2 the closer recomputes
   the hash; if it matches the frozen version, the close is valid at that instant. The 13:01:16 write
   invalidates it: the round is no longer closed and the task cannot move to `Done`.
4. 13:04:14 Nia confirms item 1 at 21:03:17. Under revision 2 her verdict names that hash; it applies
   only if that hash is the frozen one.
5. 13:06:12 the writer writes again. Under revision 2 the close is invalid; the task cannot move to
   `Done`; a new round is required.

The failure would have been **visible and the closure invalidated**, not silently accepted. It would
not have been **physically prevented**: the boss could still write the file. That distinction is the
honest limit
of a protocol with no file enforcement.

### 14.2 Coordination assessment

| Assessment finding | Protocol response |
|---|---|
| No presence, no read receipt | Four-state message table; no presence assumption; limitations |
| Silent assignments | Start/ack rules; board claim; Sumit-mediated assignment |
| No claim/lease | Board CAS claim; mediated claim for roles without `move` |
| No handoff record | Section 8, with a mandatory ack and a board record |
| No review record or version binding | Freeze/verdict/close rules, hashes, task comments |
| Boss queue with no receipt | Sections 6.1-6.4 and 6.8; the audit numbers are the worked example |
| File ownership unenforceable | Owner/writer split, scope declaration, freeze, git worktrees; no lock claimed |
| Resource ownership "not needed" (no locks) | No lock is proposed; detection by hash, prevention by worktrees |

### 14.3 Final decision record and addenda

| Source rule | Protocol position | Conflict? |
|---|---|---|
| Claim before work is normative; `expected_status` move is the lock (final record 2.4) | Adopted verbatim for roles with `move`; mediated by Sumit for roles without | No; it exposes a capability gap the record's rule did not cover (D6) |
| Approval is revision-bound and required for `Done` (D-D, Addendum 1 3.2) | Manual versioned sign-off now; no claim that the server enforces it; Phase 1 row replaces the manual record | No |
| Presence not required for delivery; presence deferred to Gate 3 (D-H, D-K) | No presence assumed anywhere | No |
| No scheduler (D-M) | No timers, deadlines or reminders; resend is human-paced | No |
| Outbox at-least-once, ambiguous acceptance (Addendum 2 2.1, 2.5) | Messages treated as queued; silence handling defined; no delivery guarantee claimed | No |
| Phase 2 adds delivery state and notifications | Protocol is the manual stand-in and is superseded by it | No |
| Phase 0 runtime: 10 migrations, 0 tasks, no approvals (checkpoint) | Only existing endpoints are used | No |
| `PROTOCOL.md` messaging and report contract | Unchanged; this document adds a review-specific grammar | No |
| `BOARD.md` statuses and capabilities | Exact vocabulary used; capabilities verified against the live matrix | No |
| Separation of duties (Addendum 1 3.2) | Owner and writer never review; no self-approval | No |

### 14.4 Unimplemented features the protocol must not assume, and does not

Presence, read receipts, delivery acknowledgement, queue depth, notification outbox, scheduler,
revision columns, `task_approvals`, backlog items, sprints, file locks, per-project RBAC,
authenticated SSE. None of these appears as a dependency of a rule.

## 15. Rules that depend on discipline, not enforcement

| Rule | Enforced by the application? | Detectable afterwards? |
|---|---|---|
| Claim before work | Partly: the `On-going` move is CAS, but nothing forces a claim | Yes: `task_events`, status |
| A reviewed deliverable has a task | No | Yes: the task exists or not |
| Do not work outside the declared scope | No | Partly: git diff and hash comparison |
| Do not edit a frozen artifact (including the writer) | No | Yes: hash mismatch, if someone re-checks |
| Reviewer confirms the exact version | No | Yes: the confirmation names a hash |
| Close only after a re-hash | No | Yes: the close names frozen and observed hashes |
| Ack truthfully | No | Weakly: the next turn's work contradicts a false ack |
| Review the actual version | No | Partly: the verdict names a hash; reading is unprovable |
| Independent verdicts | No | Weakly: timestamps and content similarity |
| Report `DONE` only with evidence | No | Yes: the evidence is either reproducible or not |
| No self-approval | No (server has no approvals yet) | Yes: the verdict names the reviewer and the task records the owner and writer |
| Move to `Done` only after acceptance | No, until Phase 1 | Yes: the board history shows the order |
| Keep boss turns under 3 minutes | No | Partly: delivery-wait data shows the effect |

Mechanically checked today, for contrast: capability and membership refusals, `expected_status`
conflicts, dependency gates, project registration, duplicate message ids, and the allowlist. Those are
the only rules the application enforces; every other rule in this document is a contract between
agents.
