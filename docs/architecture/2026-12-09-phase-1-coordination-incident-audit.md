# Phase 1 Coordination Incident Audit

Date: 2026-12-09

Mode: read-only investigation. No message, task, project, schema, file or agent instruction was
modified. The protocol and the Phase 1 plan were not changed. No commit, no push, no message to any
agent.

Status of this document: evidence report. It does not validate the Agent Coordination Protocol; the
real-world exercise in that protocol (section 10) has still not been run.

## 1. Executive summary

The Phase 1 planning window ran from **2026-12-09T12:09:04Z** (msg 749, Phase 1 planning authorized
and delegated to Sumit) to **13:06:51Z** (msg 917, the human reports steering the last queued
messages). That is 58 minutes, **169 lobby messages**, and **zero board tasks**: the entire plan was
coordinated through messages, and the task board was never used (`.data/dev.db`: 0 tasks, 0
task_events).

The evidence confirms the mechanism from the earlier assessment, but it corrects three of its
conclusions:

1. **The queue problem is worse than one incident, and it is a throughput problem.** 45 of 51
   agent-to-boss messages were delivered more than 5 seconds after the lobby accepted them; the
   maximum wait was **525 seconds**. Nineteen messages were delivered in four backlog batches after
   the boss's long turns (7 at 12:21:05, 1 at 13:06:22, 4 at 13:06:31, 7 at 13:06:38), which matches
   the human's "19 queued messages". **No message was lost**: all 51 were eventually delivered and
   processed. The damage was delay and stale context, not loss.
2. **Acknowledgement was not the missing mechanism in this window.** There are **zero** explicit
   acknowledgements from any agent, yet every instruction was acted on within seconds when the agent
   was idle. The agents were highly responsive; the boss was the bottleneck. An ack requirement would
   have added inbound traffic to the same saturated queue.
3. **The real failure was artifact identity, and it was severe.** The plan existed as 19 message
   versions from v3 to v4.8 (23 versioned reports in total) and as an untracked file written by the
   boss. During review the file moved
   through three states in minutes (403, then 409, then 404) while Sumit and Nia quoted different
   states. Sumit declared "CLOSED AND FULLY SIGNED" at 13:01:09 on the file version Nia had confirmed
   at 13:00:58 (mtime 21:00:23); the boss overwrote that file seven seconds later, Nia re-confirmed
   on the 21:03:17 version at 13:04:14, and the boss wrote the file again at 21:06:12, after that
   confirmation. The accepted artifact and the current artifact are not the same bytes.

**Would the protocol have prevented the incidents?** It would have prevented or exposed the artifact
failures if its rules had been followed, and it fails on the queue incident: it has no queue control,
and its ack/escalation rules add messages to a saturated inbox. The protocol also assumes the owner
is the writer; here the owner (Sumit) was forbidden to write files and the boss wrote the file.

**Conclusion:** the protocol is sufficient for a validation exercise only after three amendments: the
owner/writer split, the freeze announcement addressed to the reviewers (not only to the boss/human),
and a close that re-hashes the artifact. The exercise must also include a writer other than the owner
and a message queued behind a busy receiver. The board-claim rules cannot be validated yet because no
tasks exist.

## 2. Methodology and database sources

### 2.1 Sources

| Source | Read | Used for |
|---|---|---|
| `.data/dev.db` (lobby SQLite) | read-only, `better-sqlite3` | the 936 archived messages, delivery_state, events, agents, projects, tasks |
| `C:\Users\user\.local\share\opencode\opencode.db` | read-only | per-session user/assistant/idle rows (`session_message`), tool calls (`session_part`) for the boss session |
| `config/agents.json` | read | agent roles, sessions |
| `config/peer-to-peer-allowlist.json` | read | who could address whom |
| `docs/architecture/2026-12-09-phase-1-implementation-plan.md` | read | current file hash, mtime, after_id lines |
| `.data/dev.db` role_permissions | read | live capability matrix |

### 2.2 Timezone

Message timestamps are stored in **UTC** with a `Z` suffix. The machine is **UTC+08:00** (Singapore
Standard Time). Where the participants quoted local times (for example "mtime 21:03:17"), the UTC
equivalent is stated here; 21:03:17 local = **13:03:17Z**.

### 2.3 Establishing the Phase 1 start

The start is not taken from a filename or a date. It is message **748** (human, 12:08:10Z: Phase 0
deployment accepted, "prepare Phase 1 implementation planning ... Phase 1 implementation is NOT yet
authorized") followed by **749** (boss to Sumit, 12:09:04Z: "Human authorizes Phase 1 planning
only"). The first planning work message is **750/751** (Sumit to Jap and Nia, 12:11:07Z).

### 2.4 Delivery-state semantics

`messages.delivery_state = 1` on all 936 rows. In the current code this means **the OpenCode inbox
accepted the prompt**, not that the agent read or processed it. Peer sends are archived with state 0,
marked 1 when the prompt call succeeds, and 2 after a failed retry (`chat-service.ts:695,729`;
startup retry `:773-812`). The prompt port always sends `delivery: "queue"`
(`server/src/integrations/opencode/prompts.ts:31-40`). Therefore no row in this database proves
reading; delivery times used below come from the OpenCode session rows, not from this column.

### 2.5 Queue-delay measurement

For each lobby message sent to the boss (sender not human) in the window:

1. read `messages.ts` as enqueue time;
2. find the matching `session_message` row of type `user` in the boss session
   `ses_deddb0921ffel1HQp2lzO8OEMp` whose text contains the first 50 characters of the body;
3. wait = that row's `time_created` minus `messages.ts`.

All **51 of 51** agent-to-boss messages matched. The same method was applied to boss-to-agent sends
against the Sumit, Jap and Nia sessions (7 messages, all matched).

### 2.6 Missing or unavailable information

- **No read receipt exists.** "Read" or "acknowledged" is never provable from the database. The
  analysis uses delivery time and the agent's subsequent action, and says so.
- **The human's steered prompts are not in the lobby table.** Between 12:30:44 and 13:06:51 the lobby
  has one human row (791) and one report of steering (917); the OpenCode session shows the steered
  agent messages arriving in batches. The lobby's message table is therefore not a complete record of
  human-boss instruction traffic.
- **Intermediate file contents are not preserved.** The plan file is untracked; the states quoted by
  Sumit and Nia at 12:58-13:00 exist only in their messages and the boss's tool-call log.
- **The OpenCode DB was read live.** The WAL may contain rows newer than the snapshot; no row was
  modified.
- **No task evidence exists** because no task was created in Phase 1.

## 3. Phase 1 communication timeline

Timestamps are UTC. "Wait" is the delivery delay for messages addressed to the boss. The context,
expected response, observed response and finding columns follow the requested shape.

| Time | Sender | Recipient | Msg | Context | Expected | Observed | Finding |
|---|---|---|---|---|---|---|---|
| 12:08:10 | human | boss | 748 | Phase 0 accepted; Phase 1 planning ordered | Boss delegates to Sumit | Delegated at 12:09:04 | Clear handoff |
| 12:09:04 | boss | Sumit | 749 | Planning authorized, no implementation | Sumit owns the plan, coordinates Jap and Nia | Sumit starts immediately | Assignment worked |
| 12:11:07 | Sumit | Jap, Nia | 750, 751 | Domain shape and QA map requested | Replies within the turn | Both replied at 12:13:12 and 12:13:28 | Direct peer traffic worked |
| 12:13:04 | Sumit | boss | 752 | First consolidated plan | One reviewable artifact | Sent while Jap/Nia replies were still arriving | Report preceded advisory input |
| 12:19:56 | Sumit | boss | 777 | "FINAL", Nia signed, Jap no objection | Boss receives a stable version | Boss busy: this and 6 other reports queued | The queue starts |
| 12:21:05 | OpenCode | boss | batch | 7 Sumit reports delivered together | Deliver at turn boundary | Delays 69-481 s | Queue confirmed, not a theory |
| 12:22:23 | human | boss | 787 | "I had to steer the last 6 messages" | Acknowledgement of the delay | Boss explains at 12:24:46 | The human is the queue operator |
| 12:24:46 | boss | human | 788 | Explains 7-15 minute blocking polling loops; says the plan file is written | Stop polling; short turns | Boss continues long turns | Self-diagnosed cause, not fixed |
| 12:27:47 | human | boss | 789 | Orders the /send investigation | Establish delivery semantics | Boss reports at 12:30:41 | Diagnosis, not a fix |
| 12:30:41 | boss | human | 790 | `/send` = delivery + activation; queue semantics | Shared understanding | Recorded | Mechanism confirmed |
| 12:30:44 | human | boss | 791 | Plan reviewed; ten items; implementation NOT authorized | Sumit reconciles with Jap and Nia | Delegated at 12:31:12 | Human as reviewer |
| 12:31:18 | boss | (turn end) | - | Boss ends the turn to let the queue drain | Next report starts a new turn | v3 arrives 12:40:04 | The one good fix |
| 12:40:44 | boss | Sumit | 805 | v3 held for Jap verdicts and Nia review | Verdicts on record | Delivered 53 s later | Agent queues exist too |
| 12:43:20 | boss | Nia | 820 | Direct ask for the missing verdicts | Nia answers | Delivered 99 s later | Chasing starts |
| 12:45:31 | boss | Nia | 833 | Second direct ask, not via Sumit | Nia answers | Delivered 202 s later | Chase repeats |
| 12:45:57 | Nia | boss, Sumit | 837/838 | First explicit QA verdicts | One verdict per item | Two identical copies | Duplicate traffic by design |
| 12:46:28 | boss | file | tool | Writes "Revision 2" of the plan | Announce a version to the reviewers | Announced only in a message to the human (788) and then edited repeatedly | Writer is not the owner |
| 12:47:58 | Sumit | boss | 846 | v3.8 "every verdict now closed" | Both reviewers confirmed item 4 | Nia confirms item 4 at 13:00:35 | Closed claim is premature |
| 12:57:37 | Sumit | boss | 892 | v4.8 "CLOSED. Both reviewers agree every item" | Stabilize | File still says 403 in two places (Nia finds it at 12:58:16) | Messages and file diverge |
| 12:58:16 | Nia | boss, Sumit | 894/895 | Plan file still sends 403 | Patch or declare the file non-authoritative | Boss edits the file at 12:59:57 to 409, then 13:00:20 to 404 | Moving target |
| 12:59:07 | Sumit | boss | 899 | "A plan file exists that I did not write" | Name the writer and the artifact of record | No answer; the file changes again | Ownership ambiguity confirmed |
| 13:00:28 | Nia | boss, Sumit | 904/905 | File now says 409, her quoted line says 404 | One version | Boss edits to 404 at 13:00:20, but Nia's message arrives later | Crossed wires |
| 13:00:54 | Sumit | boss | 907 | "403, then 409, then 404 - three states in minutes" | Stop edits, publish a version | Edits continue at 13:01:16 and later | Artifact version mismatch confirmed |
| 13:01:09 | Sumit | boss | 910 | "CLOSED AND FULLY SIGNED", cites mtime 21:00:23 | Bind the close to the version Nia verified at 13:00:58 | Close issued; the boss overwrites the file at 13:01:16 | Close bound to a version that was already being replaced |
| 13:03:45 | boss | Nia | 914 | Boss quotes the 404 text from its own file | Nia verifies | Nia verifies at mtime 21:03:17 | One more round trip |
| 13:04:14 | Nia | boss, Sumit | 915/916 | Item 1 agreed at mtime 21:03:17 | Freeze | Boss writes the file again at 13:06:12 | Sign-off does not bind the file |
| 13:06:22-38 | OpenCode | boss | batch | 12 queued messages delivered together (1+4+7) | Process in order | Processed in one turn | Backlog flush |
| 13:06:51 | human | boss | 917 | "I steered all of the queued messages" | Queue empty | Boss confirms at 13:07:19 | Human intervention again |
| 13:08:20 | human | boss | 921 | "Boss' messages continue to pile up ... what if QA/SM don't know what boss is changing" | Investigate | Assessment requested at 13:11:33 | The user names the real risk |
| 13:11:33 | human | boss | 924 | Asks for the coordination assessment, citing "19 queued messages" | Evidence-based answer | Delivered at 13:14:42 | Earlier assessment |

## 4. Significant incidents

### I1. Queue saturation and human steering, 12:13-13:06

- Enqueue/delivery pairs: 51 agent-to-boss messages, 45 with a wait over 5 s, **max 525 s**
  (msg 892, enqueued 12:57:37, delivered 13:06:22).
- Backlog batches: 7 messages at 12:21:05 (waits 9-481 s), then 1 + 4 + 7 at 13:06:22/31/38
  (waits 144-525 s). The four batches total **19**, matching the human's count in msg 924.
- Cause: the boss's turns. Msg 788 admits "7 to 15 minute blocking loops (polling the lobby for agent
  replies)". The session log shows a turn of 16 minutes 36 seconds (12:08:10 to 12:24:46) with
  assistant-step gaps of 242 s and 318 s inside it, and a second turn of 9 minutes 33 seconds
  (12:31:18 to 12:40:51).
- It did not drain by itself: the delivery delay grew monotonically from 0 s at 12:41 to 525 s at
  13:06. The agent message rate exceeded the boss's one-message-per-turn throughput.
- No message was lost. All 51 matched and the boss acted on every one in the final flush.
- The human had to press Enter to steer the backlog twice (787, 917), which is a TUI action the lobby
  cannot perform.

### I2. The plan was a message stream; the boss wrote the file unannounced

- Sumit owned the plan (msg 750: "I own the Phase 1 plan") and was told "Do not write files" (749).
- The boss wrote `docs/architecture/2026-12-09-phase-1-implementation-plan.md` at 12:22:15 (tool
  call), rewrote it at 12:46:28, and edited it continuously from 12:48 to 13:06 (100 edit calls
  are visible in the session log).
- The boss announced the file in **788**, a message to the **human**, not to Sumit or Nia. The
  reviewers discovered it at 12:58-12:59 and had to ask who wrote it (899, 907).
- Sumit's own instruction was "no files", so the owner of the plan and the writer of the artifact were
  different people, with no declared transfer.

### I3. Three file states in minutes, and contradictory sign-offs

- 12:58:16 Nia quotes lines 108-109 and 306-307 reading **403** (894).
- 12:59:23 Nia re-reads: still **403** (901).
- 12:59:57 the boss edits the file to **409 project_mismatch** (tool call).
- 13:00:20 the boss edits it to **404 item_not_found** (tool call).
- 13:00:28 Nia reports the file reads **409** and argues it contradicts the anti-enumeration text
  (904). Her message was queued and delivered at 13:06:38, after the file had already changed again.
- 13:00:54 Sumit reports 403 -> 409 -> 404 within minutes (907).
- The final file has 404 at lines 111, 113 and 313; sha256
  `5adcd81d8e40161fa892adc4dbe3ab5f54a72fcfa3a1094989ee53799c4d34bc`, mtime 13:06:12Z.
- **No version identifier was ever published for the file.** The only version markers are mtimes
  quoted inside review messages.

### I4. Every close was bound to a version that was overwritten

- 13:00:58 Nia confirmed item 1 (908), verifying mtime 21:00:23 local (13:00:23Z).
- 13:01:09 Sumit declared "CLOSED AND FULLY SIGNED" (910), citing the same mtime.
- 13:01:16 the boss wrote the file again (tool call), and 13:03:17 again. Nia re-confirmed item 1
  at 13:04:14 (915), verifying mtime 21:03:17 local (13:03:17Z).
- 13:06:12 the boss wrote the file again (tool calls 13:06:03-13:06:16 edit the QA record lines;
  final mtime 21:06:12 local). No reviewer re-verified after this write.
- Before 12:56, Sumit records that Nia had been asked four times to confirm item 1 (884); the
  repeated asks were part of the churn.
- Consequence: the "signed" artifact is the 21:03:17 file, not the current 21:06:12 file. The bytes
  that were accepted are not the bytes on disk.

### I5. Duplicate review traffic

- Nia sent **21 pairs** of identical messages, one to boss and one to Sumit: 837/838, 844/845,
  848/849, 850/851, 854/855, 858/859, 862/863, 866/867, 870/871, 873/874, 877/878, 881/882, 885/886,
  889/890, 894/895, 896/897, 901/902, 904/905, 908/909, 911/912, 915/916.
- Reason: the allowlist makes Jap and Nia unreachable to each other, and Nia needed both the boss and
  Sumit to have the verdict. This is a direct multiplier on the queue that saturated.

### I6. Review by increment, not by round

- Sumit sent **29 plan reports** to the boss in the window, 23 of them versioned (v2, v2.1, v2.2,
  v3, v3.1-v3.9, v4.0-v4.8), plus status reports. The v3-to-v4.8 chain is 19 versions in 18 minutes.
- There is no round boundary in the message stream: each verdict produced a new version, and each new
  version produced more verdicts. The churn was mostly substantive (Nia found real defects) but the
  process had no stable artifact for the reviewers to converge on.
- No message begins with an ACK or a received/understood acknowledgement; the agents answered with
  work.

### I7. The boss chasing verdicts

- 805 and 810 (boss to Sumit) and 820 and 833 (boss to Nia) ask for verdicts outside Sumit's flow.
  Delays: 53 s, 30 s, 99 s, 202 s. The direct asks were effective only after the recipient's current
  turn finished.
- This is a review coordination failure, not an agent failure: review verdicts were requested one
  item at a time, and the reviewer's session was busy with the previous item.

## 5. Coordination failure classification

| Finding | Class | Confirmed or suspected | Evidence |
|---|---|---|---|
| 45 of 51 boss-addressed messages delayed >5 s; max 525 s | Delayed response / application limitation | **Confirmed** | delivery-time matching, 51/51 |
| 19 messages delivered in four batches; human steered twice | Application limitation (no delivery state, no queue view) | **Confirmed** | 12:21:05, 13:06:22/31/38; msgs 787, 917 |
| Boss turns of 7-16 minutes | Agent/process failure (boss behavior) | **Confirmed** | msg 788; turn 12:08:10-12:24:46 (16m36s) |
| Plan file written by a non-owner, unannounced to reviewers | Ownership ambiguity | **Confirmed** | tool writes 12:22, 12:46-13:06; msgs 899, 907 |
| 403/409/404 within minutes; reviewers quoting different states | Artifact version mismatch | **Confirmed** | msgs 894, 901, 904, 907; tool edits 12:59:57 and 13:00:20 |
| Close bound to a version overwritten minutes later | Review coordination failure | **Confirmed** | 910 at 13:01:09; writes at 13:01:16, 13:03:17, 13:06:12 |
| File edited after the final acceptance | Artifact version mismatch | **Confirmed** | mtime 13:06:12 vs verification 13:03:17 |
| 21 duplicate verdict messages | Communication inefficiency | **Confirmed** | identical bodies to boss and Sumit |
| 19 versions (v3-v4.8) in 18 minutes | Review coordination / process | **Confirmed** | Sumit report list, 803-892 |
| No explicit acknowledgement of any instruction | Acknowledgement gap | **Confirmed as a gap, not a failure** | zero ack-like agent messages; work still happened |
| Messages lost | Communication failure | **Not found** | all 51 delivered and processed |
| Two agents editing the same file | Ownership conflict | **Not found** | only the boss wrote the plan file |
| Agents working from stale *messages* | Stale information | **Not found** for messages | agents replied to the latest message each time |
| Agents working from a stale *file* | Stale information | **Confirmed** | the 403/409/404 sequence |
| Mani or Muskan working unaware | Stale information / coordination | **Not applicable** | idle after registration; no Phase 1 work |

## 6. Human intervention analysis

| # | Time | Message | What the human did | Could the app/protocol have avoided it? |
|---|---|---|---|---|
| 1 | 12:22:23 | 787 | Reported queueing and steered 6 messages | No existing feature; the protocol cannot steer. App: delivery/queue state |
| 2 | 12:27:47 | 789 | Ordered the `/send` investigation | It produced the correct mechanism; not avoidable by the protocol |
| 3 | 12:30:44 | 791 | Reviewed the plan and issued 10 substantive items | This is the human's legitimate review role; not a coordination failure |
| 4 | 13:06:51 | 917 | Steered the remaining 12 queued messages | App: delivery state; agent: shorter boss turns |
| 5 | 13:08:20 / 13:11:33 | 921 / 924 | Named the cross-agent risk and ordered the assessment | Legitimate governance, but triggered by the observed pileup |

The human's interventions were **queue operation and diagnosis**, not content correction. That is the
significant point: in this window the human acted as the scheduler because the application has no
delivery state and no queue visibility, and the boss's turns were longer than the inbound rate.

## 7. Comparison against the proposed protocol

For each incident: (1) prevented, (2) visible only, (3) human effort reduced, (4) clarification
needed, (5) application-level solution needed instead.

| Incident | Prevented? | Visible only? | Human effort | Clarification | App-level? |
|---|---|---|---|---|---|
| I1 queue saturation | **No** | Partly: ack timeout would eventually escalate, but adds messages | No reduction | Yes: define busy-receiver handling and a boss turn budget | **Yes**: delivery state, queue depth |
| I2 unannounced file write | Only if the writer follows the rule; the protocol has no owner/writer distinction | Yes, by hash mismatch | Reduced if the writer announces to reviewers | **Yes**: owner vs writer | Partly: an artifact/version store |
| I3 three file states | **Yes if followed**: FREEZE + hash makes each state a new round | Otherwise visible by hash | Reduced: no repeated re-reads | Minor: announce each edit as a new round | Optional: doc version store |
| I4 close on a replaced version | **Yes**: 5.6 requires both verdicts on the same version, and A3 re-hashes at close | - | Reduced | None; add the post-sign-off write rule | No |
| I5 duplicate verdicts | Reduced by the task-comment-as-record rule | - | No | **Yes**: name the canonical recipient path under the allowlist | No |
| I6 version churn | Partly: rounds formalize the churn; they do not stop genuine corrections | - | Reduced: fewer one-line reports | **Yes**: one report per round, verdicts batched | No |
| I7 chasing verdicts | Reduced: explicit panel and verdict requirement | - | Reduced | Yes: one verdict request per round, not per item | Phase 2 notifications would replace it |

**Direct answer for the 19-message incident:** the protocol would **not** have prevented it. It would
not have reduced the boss's blocking turns, it would not have made the queue visible, and its ack
rules would have added to the traffic. Only an application-level delivery state plus shorter boss
turns address it. The protocol's value in this window is in I2-I4, which the evidence shows were the
damaging failures.

## 8. Problems the protocol cannot solve

1. **Throughput.** A single boss session processing one queued message per turn cannot absorb 51
   inbound messages from three agents in 25 minutes. The protocol cannot make turns shorter.
2. **Queue visibility.** Nothing in the protocol can show a sender that its message is queued, or a
   receiver that 12 more are waiting. The human's steering is invisible to the lobby.
3. **Read confirmation.** An ACK proves a message was sent, not that the underlying artifact was read.
4. **Enforcement of the freeze.** A non-compliant writer (including the boss) can edit at any time;
   the hash detects it afterwards, never prevents it.
5. **Uncommitted artifact history.** A sha256 names one point in time. The protocol cannot recover
   the bytes a reviewer saw at 12:59 if the file has moved.
6. **The allowlist.** The protocol cannot make Jap reachable to Nia; forwarding through Sumit remains
   a manual step.
7. **Turn timing.** "One turn" is not a measurable unit; the protocol's ack window is judgment, not a
   timer.
8. **The boss's own status.** Agents cannot know whether the boss is busy; the protocol can only tell
   them to wait, resend and escalate.

## 9. Recommended protocol amendments

These are recommendations only; the protocol file is unchanged.

**A1 (critical) - owner vs writer.** An artifact has one owner and one writer per round. If they
differ (as here: Sumit owned the plan, the boss wrote the file), the writer announces the write to the
owner and every reviewer with the version and the paths, through the forwarder when the allowlist
blocks direct messages. Writing without that announcement is a `CONFLICT`, not a delivery.

**A2 (critical) - the freeze announcement must reach the reviewers.** The current protocol has the
author send `FREEZE` to Sumit, who forwards. Add: a freeze that reached only the boss or the human is
not a freeze; the author must confirm the forward reached every named reviewer. Evidence: the boss's
only announcement of the file was msg 788, to the human.

**A3 (critical) - close with a re-hash.** The close line must re-compute and quote the version at
close; a write after the last verdict invalidates acceptance until the version is re-verified.
Evidence: Nia verified mtime 21:03:17, the boss wrote at 21:06:12, and the close at 13:01:09 cited
21:00:23.

**A4 - one report per round, verdicts batched.** Reviewers send one `REVIEW` per round covering all
items; the author sends one `FREEZE` per round. Per-item amendments are findings inside the round,
not a new version. Evidence: 29 reports (23 versioned) in 48 minutes; the v3-v4.8 chain alone is
19 versions in 18 minutes, and it produced most of the queue.

**A5 - boss turn budget.** While messages are pending, the boss must not run a blocking turn longer
than a few minutes; end the turn and let the queue drain. This is behavioral and unenforceable, but
it is the direct cause in msg 788 (7-15 minute loops).

**A6 - do not infer inbox state from ids.** A claim like "no agent message is pending" must not be
based on the last archived id (msg 918). With no delivery state, the only honest claim is "no message
was delivered to me that I have not answered".

**A7 - quote the file, not memory.** An announcement or verdict that quotes a file line must include
the file's hash or mtime at the moment of quoting. Evidence: the boss quoted the 404 text while the
file read 403 and then 409 (msgs 904, 907).

**A8 - the validation exercise must include a writer other than the owner.** Otherwise the exercise
cannot test the failure that actually occurred. Add: a queued-while-busy case, a mid-round edit, and
a post-sign-off write.

## 10. Recommended application-level improvements

Ordered by what the evidence shows, not by the roadmap's original order.

1. **Delivery state (Phase 2, already planned).** Consume the OpenCode inbox events
   (`session.inbox.enqueued` today; add `delivered` and `delivery.changed` if exposed) and store per
   message: accepted, delivered, actioned. This is the only way to show the 45 delayed messages and
   the 19-message backlog. It is observability, not a fix for the boss's turn length.
2. **Queue depth or busy flag for the boss session (candidate, Gate 3).** `session_inbox` has 5 rows
   today; a count or a busy/idle flag would let agents and the UI know the boss is behind. Presence is
   already deferred to Gate 3; this is the narrow version worth considering earlier.
3. **Version binding for documents.** Tasks get `revision` and `implementation_ref` in Phase 1; a
   reviewed document has no equivalent. The minimum is the protocol's hash/mtime convention; the
   durable version is a small review-record row bound to a hash, after Phase 1, not now.
4. **Review notifications (Phase 2).** The four trigger types already planned (assigned, unblocked,
   approval requested, sprint started) should include review-requested and verdict-recorded; that
   removes the boss's chase messages (805, 810, 820, 833).
5. **Do not build file locks.** The evidence supports the earlier conclusion: the only writer was
   identified after the fact, and a lock would not have stopped the boss. Worktrees and declared scope
   remain the mechanism.

## 11. Conclusion

**Is the protocol sufficient for a real-world validation exercise?**

Not yet, and not as written. The evidence shows the protocol's strongest rules were aimed at the
right failure (artifact identity and round closure) and its weakest assumption is that the owner is
the writer and that the freezes are announced through the same channel that delivers work. In this
window:

- the artifact moved under two reviewers, with three states in two minutes;
- the owner could not write and the writer never announced to the reviewers;
- the close preceded the last verdict, and a post-sign-off write changed the file;
- the queue was managed by the human, not by any protocol rule;
- no message was lost and no agent ignored an instruction.

Adopt A1-A3 before the exercise; run the exercise with a writer different from the owner, an
uncommitted artifact, a mid-round edit, and a message queued behind a busy receiver; and record
whether the protocol's own rules would have flagged each of those. If the exercise passes, the
protocol is fit for human-mediated work. It will still not be sufficient for autonomous operation:
that needs the Phase 2 delivery state and notification triggers, and a boss turn discipline that no
document can enforce.

## Appendix A - Verification queries

Lobby (read-only):

```
SELECT id, ts, sender, receiver, delivery_state, substr(body,1,120)
FROM messages
WHERE ts BETWEEN '2026-12-09T12:09:00Z' AND '2026-12-09T13:07:00Z'
ORDER BY id;

SELECT sender, receiver, COUNT(*) FROM messages
WHERE ts BETWEEN '2026-12-09T12:09:00Z' AND '2026-12-09T13:07:00Z'
GROUP BY sender, receiver ORDER BY 3 DESC;

SELECT COUNT(*) FROM tasks;        -- 0
SELECT COUNT(*) FROM task_events;  -- 0
```

OpenCode session (read-only):

```
SELECT type, time_created, data
FROM session_message
WHERE session_id = 'ses_deddb0921ffel1HQp2lzO8OEMp'
  AND time_created BETWEEN 1796800000000 AND 1796822000000
ORDER BY time_created;
```

Queue delay: match `messages.body` (first 50 chars) inside `session_message.data` for type `user` in
the recipient's session; wait = session `time_created` - `messages.ts`. 51/51 agent-to-boss messages
matched.

File evidence:

```
Get-Item docs/architecture/2026-12-09-phase-1-implementation-plan.md | Select-Object Length,LastWriteTime
Get-FileHash -Algorithm SHA256 docs/architecture/2026-12-09-phase-1-implementation-plan.md
```

Current: 26,224 bytes, mtime 2026-12-09 21:06:12 local (13:06:12Z), sha256
`5adcd81d8e40161fa892adc4dbe3ab5f54a72fcfa3a1094989ee53799c4d34bc`.

## Appendix B - Data inventory

| Item | Value |
|---|---|
| Lobby messages, all time | 936 (2026-11-19T20:30:32Z to 2026-12-09T13:36:37Z) |
| Phase 1 window | 169 messages, 12:09:04Z to 13:06:51Z |
| Agent-to-boss messages in window | 51 (Sumit 30, Nia 21) |
| Agent-to-agent messages in window | 99 (Nia-Sumit 80, Sumit-Jap 19) |
| Boss-to-agent messages in window | 7 |
| Human-to-boss messages in window | 4 (787, 789, 791, 917) |
| Messages with explicit ACK | 0 |
| Tasks / task_events | 0 / 0 |
| delivery_state values | 1 on all 936 rows (acceptance only) |
| Longest delivery wait | 525 s (msg 892) |
| Delayed over 5 s | 45 of 51 |
| Batched backlog deliveries | 19 (7 + 1 + 4 + 7) |
| Nia duplicate verdict pairs | 21 |
| Sumit plan reports | 29 (24 versioned) |
| Plan file writes/edits visible | 2 writes (12:22:15 create, 12:46:28 rewrite) and 100 edits 12:48-13:06 |
| Plan file final mtime | 13:06:12Z |
| Last reviewer verification | 13:03:17Z (Nia), 13:01:09Z (Sumit's close) |
