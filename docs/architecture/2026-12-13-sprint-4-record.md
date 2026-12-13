# Sprint #4 - communication alignment

Date: 2026-12-13. Project: Agents-Lobby. Goal: "Make the platform, the
protocol and the reporting line agree, so agents report where the work is owned
and no rule contradicts the code."

Source: the communication audit of 2026-12-13, findings 1-11.

## Scope and result

| Item | Findings | Outcome |
|---|---|---|
| #16 messaging allowlist | 1, 2, 7 | Done - developer -> scrum-master; human -> the four team roles; coordinator -> the team; team roles stay scoped |
| #17 delivery prompt identity | 3, 4, 10 | Done - sender prefix, named reporting recipient, sender-labelled note; verified live |
| #18 protocol alignment | 5, 6, 8, 9, 11 | Done - board-first reporting, Peer redefined, token economy scoped, wake sentence fixed, reporting line in SCRUM-OPERATIONS, boss-token rule |

Commit `e13676a` (allowlist example), `289a416` (protocol and operating rules),
`63f2191` (delivery prompt). Deployed `63f2191` by Muskan.

## Evidence

- Allowlist: `peer-allowlist` and `chat-send-peer` 27/27. The file is read per
  send, so the change took effect without a restart. The live policy file is
  machine-local and gitignored; only the example is committed.
- Delivery prompt: verified from the prompt Muskan actually received for task
  #27, not from tests - it starts `Boss: Deliver task #27`, closes `Reply in the
  lobby to Sumit (scrum-master) with your progress`, and labels the note
  `Boss note:`. She contrasted it with task #26's pre-deploy format.
- Protocol: Nia checked the files, not the summary, and corrected one
  over-literal claim of mine ("no role lists all"): four roles intentionally have
  full reach.

## Failures and residuals

1. **A task nobody can approve.** Task #21 (the first allowlist vehicle) was
   created under the human token and assigned to the boss, so the human is the
   creator and the boss the assignee: neither can approve it, and a revoked
   bypass authorization leaves audit rows that block deletion. Replaced by task
   #28, which the owner approved at revision 1; #21 is superseded and stranded.
   Owner decision recorded as a retro action: what to do with stranded tasks.
2. **One finding is documentation, not code.** A delivery by an agent still
   starts `Peer <name>:`, which PROTOCOL calls advisory. The defensible reading -
   the board assignment is the authority and the prompt is a pointer - is not yet
   written. Item #19, ready, unscheduled.
3. **Retro action #14 needs a caveat.** Routing evidence tasks to the
   qa-reviewer only works when the boss did not create them: the approver must be
   neither creator nor assignee. Task #27 is the counter-example - only the human
   can sign it.

## Ceremonies

Review #4: goal met, three items completed, ten of eleven findings closed.
Retrospective #4 and four actions: boss token for every board write; owner to
decide the stranded-task policy; schedule #19; route evidence tasks correctly.
