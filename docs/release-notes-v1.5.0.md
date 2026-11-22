# v1.5.0 - send-only reporting

**Release notes draft.** Paste into the GitHub Release after the tag is cut.
Nothing here is committed to a release channel yet; the version bump itself is
the human's step.

## What changed

The boss is no longer woken by a prompt. `[message received]`, the unread slice
and the wake bookmark are gone. A peer reports to the boss with **one `/send`
when its task is done** (or when it needs a decision), and that report arrives
as a normal `Peer <name>: ...` prompt - the same shape peers already receive.

- **Agent session text is no longer archived.** Only messages appear in the
  lobby; a peer's narration is not a chat row. If a peer finishes without
  `/send`, the boss never learns it finished - that is the design.
- **One chat row per boss turn.** A turn's text parts are buffered and archived
  as one row: the last part on success, every part joined when the turn failed
  or was interrupted.
- **Report contract** in `PROTOCOL.md`: what was asked, what you did
  (files/commits/paths), the outcome, what you need from the boss. It applies to
  **task reports** - an ordinary reply stays a short plain message, with no
  template and no fields to fill. No step narration, no "received" acks for
  short tasks.
- `/webhook` rows are still archived for backward compatibility and now wake
  nobody.

## Why (measured, not estimated)

Baseline from a real working day on this install before the change:

| Observation | Value |
|---|---|
| Rows in `.data/messages.db` | 532 |
| Boss -> human rows (the human's reading load) | 329 (62%) |
| Of those: "Duplicate..." replies to re-delivered wakes | 18 |
| Of those: short ACK/narration rows (< 60 chars) | 32 |
| Peer rows | 41, about 9 of them step narration |
| Wake prompts enqueued (server log) | 18 |

The loudest source was not the wake text (~4 tokens per wake plus ~20 per slice
line - about 1.5 k tokens in total, a rounding error) but the **turns** it
triggered: every wake re-bills the boss's whole session context, and re-delivered
wakes were answered again, each answer becoming another chat row.

## Estimated token saving

Assumptions stated plainly: one boss turn costs roughly 20-50 k input tokens
(uncached; a fraction of that with prompt caching) because the session context
is re-sent, plus a few hundred output tokens.

| Lever | Estimate |
|---|---|
| Narration turns no longer fire (~8-10 wakes removed) | 8-10 boss turns |
| Duplicate deliveries no longer produce ACK turns (~8) | ~8 turns |
| Slice/marker text removed | ~1 k tokens (negligible) |
| New turns added: reports that used to coalesce with narration now stand alone | 0-3 |
| **Net** | **~10-15 fewer boss turns per day of this shape** |
| In tokens | ~200-500 k input tokens uncached, ~30-90 k at cached rates |
| As a share of the boss's side of the cost | **roughly 10-20%** |

Not a different order of magnitude, and worth saying: report delivery still
costs one turn each, and a burst of peers finishing together costs one turn per
report where the old wake could answer several in one. The saving is noise and
duplicate turns, not the reports themselves.

## Other benefits

- **Deterministic for reports**: a report is an explicit `/send`, so nothing is
  inferred from a turn's last text. (The boss's own chat row still uses the
  turn's last text part - that is the chat, not a report.) No premature report
  when an agent idles while waiting for a subagent it dispatched.
- **Smaller surface**: the wake prompt, unread slice, bookmark, coalescing
  check, reply suppression and reply attribution are all deleted.
- **Cleaner boss context**: reports only, so relays are shorter and fewer
  follow-up questions are needed.
- **Readable chat**: a three-coordinator task reads as 3 delegations + 3
  reports + 3 relays instead of a dozen interleaved narration bubbles.
- **No duplicate deliveries**: a `/send` row is delivered once, never again in a
  later slice.

## Upgrade note (breaking for agents)

Existing agents must stop relying on their session being captured and report
with `/send`. The rule is in `PROTOCOL.md` and in the orchestrator templates;
the three live orchestrator files on this machine were updated in place. An
agent that keeps answering in-session produces **silence**, not a report.

## Measurement method

Verified live on OpenCode 2.3.2 (2026-11-22): a tool-using turn emits exactly
**one** `session.execution.started` and **one** `session.execution.succeeded`
(observed: reasoning -> tool call -> text, one pair), so "one row per turn"
holds for a turn that runs tools, not just for a plain answer.

Before/after row counts can be reproduced from the database:

```powershell
node -e "const D=require('./node_modules/better-sqlite3');const db=new D('.data/messages.db',{readonly:true});for(const c of db.prepare('SELECT sender, receiver, COUNT(*) n FROM messages GROUP BY sender, receiver ORDER BY n DESC').all())console.log(String(c.n).padStart(5), c.sender, '->', c.receiver)"
```
