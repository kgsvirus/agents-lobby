# Sprint #2 - operational reliability and coordination

Date: 2026-12-13 (planned 01:48Z, closed 02:2xZ). Project: Agents-Lobby.
Goal: "Validate operational reliability and agent coordination through genuine
project work."

This was the first sprint run entirely through the platform's own workflow: the
human set the priorities, the boss created the backlog, the scrum-master agent
proposed the scope, the tasks were delivered to live agents, QA and approval were
done by a different agent at an exact revision, and the sprint closed with its
review and retrospective.

## Backlog prepared before planning (nine items, all ready)

#2 OPS-06 interval duration; #3 OPS-06 root cause; #4 real handoff or blocker
exercise; #5 delivery visibility; #6 sprint-start readiness; #7 drop reason;
#8 retrospective-action delete; #9 presence window; #10 ASCII UI copy.
Each carries acceptance criteria and a verification command.

## Sumit's proposal (accepted as written)

Three in, six out. In: #2, #3, #4, because #2 and #3 are the owner's first
priority and serial by nature, and #4 is the second priority. Out: #5-#10, each a
separate implementation stream. Capacity: one implementation stream, at most two
active tasks, reviews serial; Mani implements, Muskan deploys, Nia reviews, Jap
owns the finding, Sumit coordinates. Risks named: #3 may legitimately conclude
"cannot be established".

## Tasks

| Task | Owner | Outcome |
|---|---|---|
| T1 #8 add the interval duration to the diagnostics line | Mani | Done, approved by Nia at revision 2 (commit `1f14dad`) |
| T2 #9 deploy and capture two consecutive diagnostics lines | Muskan | Done, approved by Nia at revision 4 |
| T3 #10 root-cause finding from the captured data | Jap | Done, approved by Nia at revision 4 |
| T4 #11 exercise a real handoff, record the evidence | Sumit | Done as a negative result; backlog #4 stays open |
| QA #12, #13, #15 | Nia | Done; each QA task approved at its own revision |
| #14 reconcile-sweep fix | nobody yet | Created by Jap as the follow-up; unscheduled |

T1 ran RED/GREEN TDD in an isolated worktree and reported the test output. Every
task carried `implementation_ref` and an approval bound to that exact revision.

## What the sprint established (OPS-06)

The interval field answered the question the previous release could not:

```
max=6845ms p99=19ms p50=16ms interval=60011ms
max=6291ms p99=16ms p50=16ms interval=60003ms
```

The timer fired on time while the loop maximum was 6.3-6.8 s, so the main thread
was blocked, not the process throttled. Jap traced the block to the 60 s
coordination reconcile sweep: `reconstructMissing` lists every message with no
limit and then calls `listByMessage` + `refreshMessageProjection` per message,
`coordination_deliveries` has no `message_id` index, and `correlateSessionRows`
opens the OpenCode database read-only per call. Coincidence check: lines appear
in the minute a new message exists, and are absent in minutes without one.
Remediation is task #14; OPS-06 stays open until the fix is released and the lag
drops.

## Findings the sprint could not resolve (owner decisions)

1. **A developer cannot hand off their own task.** `POST /api/tasks/9/handoff`
   answered `403 missing_capability (assign)`. The role that owns the work cannot
   pass it on. Recorded as backlog #11; capabilities are the human's to change.
2. **A deploy task's owner cannot finish it alone.** The devops-maintainer role
   has no `update`, so it cannot set `implementation_ref`; the boss wrote it on
   T2 for Muskan. Recorded as backlog #12.
3. **The handoff and blocker exercise did not happen.** The handoff was refused,
   and no genuine blocker occurred during the deploy. Nothing was fabricated;
   backlog #4 stays open and the negative result is recorded on T4.

## Process error in this sprint (disclosed)

Sprint #2 was completed while backlog items #2 and #3 were still `ready`, so the
platform recorded `completed: 0, carried: 3`. The tasks were all Done and
approved; the item state was the omission. Items #2 and #3 were marked done
immediately afterwards, but the sprint outcome row cannot be corrected through
the API, so it remains wrong. Two retro actions cover it: close items before the
sprint, and make the platform refuse or derive this case (backlog #13).

## Ceremonies

Review #2: goal met in part, with the three completed tasks summarised and #4
recorded incomplete. Retrospective #2: what went well (agents working end to end,
refusals respected, a cause found from data) and what did not (the coordination
model blocks the roles that need it, and a title collided with a register id).
Five actions: the two capability decisions, the reconcile fix, the item-before-
sprint process rule, and the completion-rule product fix.
