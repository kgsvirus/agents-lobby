# Decision Log - Agents-Lobby Boss

> Purpose: the approved decision record of the lobby system itself - universal
> across machines. This file is committed; new machines inherit the full
> decision history on clone. Machine-specific state lives in
> `local-context.md` (gitignored, seeded by `setup.mjs`).
>
> ## Vision
>
> Agents-Lobby is meant to grow into a **human assistant for everyday work** -
> the boss agent as the human's standing delegate across projects and daily
> tasks. Current refinements are steps toward that: every change should be
> judged against "does this move the lobby toward being the human's everyday
> assistant?"
>
> Memory governance rules (dedup, maintenance, classification, docs-sync,
> circularity, necessity, memory-change consent) live in `behavior.md` -
> "Memory governance" section. Removed memory is archived to `amnesia.md`
> (gitignored, dated, with reason).
>
> **Status vocabulary (2026-11-20):** `- approved` = the decision stands;
> `- approved - shipped <sha>` = applied and committed; `- approved -
> superseded by Dxx` = replaced. Session-level notes ("commit pending",
> "apply without commit") are not statuses - they were retired because they
> read as instructions and went stale the moment the work landed.
>
> Last updated: 2026-12-08 (D43 - the Projects module's task domain shipped in
> v1.5.x on top of the 2026-11-20 baseline below; v1.4.0 dashboard shipped; D39
> corrected - the Projects module is the rebuilt rail / list / flow-board UI, not an iframe;
> system snapshot refreshed to the shipped shell; status vocabulary defined and
> the retired "apply without commit" tag replaced by shipped shas; necessity
> prune archived D02/D08/D09/D10/D14/D19/O10, then D35/D36/D38 on the human's
> "forget", then O02/O11 on "forget" - the behaviours they described stay
> documented where they live: README residuals, decision-authority trace
> caveat, the chat-dedup test comment).

## System snapshot (universal facts)

- **Architecture:** hub-and-spoke. Boss agent (Agents-Lobby project) <->
  project-head agents, each project keeping its own agents/sessions.
- **Server** (`server/`, Fastify + TypeScript, port from `LOBBY_PORT` - 3005
  in the reference deployment):
  modular monolith - chat/agents/projects modules, OpenCode integration
  isolated in `integrations/opencode`, SQLite via Drizzle
  (`.data/messages.db`, migrations applied at startup), internal event bus
  + SSE `/api/events`. Endpoints: `/send` (fan-out, `from: human|boss`),
  `/prompt` (webchat -> boss), `/webhook` (backward-compat), `/ui`
  (dashboard), `/api/messages`, `/api/agents`, `/api/tasks*` and `/api/settings/*`
  (task board, D43), `/api/local-projects`. OpenCode server URL
  auto-discovered (`opencode service status`); auth = Basic
  `opencode:<password>` from `~/.config/opencode/service.json` (never in
  git).
- **Protocol v2 (substance unchanged):** agents reply in their own
  sessions; the event-stream listener captures `text.ended` and wakes the
  boss (coalesced). No webhook replies. Webchat Boss-row/All-empty compose
  = prompt into the boss session. Agent/project-row compose = direct
  `Human:` send (bypasses boss by design).
- **Web UI** (`web/`, Next.js + Tailwind + shadcn/ui on Base UI, static
  export at `/ui`): a 60px module rail (Chat, Projects, Settings), a 320px
  list column (Boss, All projects, projects -> agents, with last-message
  previews and search), a breadcrumb bar, and the chat feed (markdown
  bubbles, tooltip timestamps). The Projects module lists each project's
  eight phases and opens one flow board per phase (six statuses, header
  search, grouped filters, seeded "sample" items until a work-item store
  exists). Sender-based alignment (Human right, others left); Dark/Light
  theme (system default, persisted, WCAG AA contrast); a failed API read
  shows a banner + Retry and keeps the last data loaded.
- **One server per database:** two lobby instances pointed at the same
  `.data/messages.db` double-capture events and double-wake the boss
  (README "Running").
- **Commit format:** `feat|fix (v1): <summary>`; push is human-only; commit
  gate (only the word "commit" commits; "approve" applies without
  committing), commit batching, and send gate - see `behavior.md`.
  Releases: annotated tag after version bump.
- **Onboarding:** fresh clone = `npm install` -> `node setup.mjs` -> build
  web -> start (README "Installation"); existing installs get read-only
  upgrade checks and `node setup.mjs --fix` (D26);
  `registering-lobby-agents` skill for new agents.
- **Historical:** the pre-v1.3.0 architecture was a zero-dependency bridge
  (`bridge.mjs`) + Vite dashboard - replaced by D26; full record in
  `docs/migration/`.

## Decision log (approved)

- **D01** Hub-and-spoke topology; boss is the hub, each project keeps its own
  agents/sessions. - approved
- **D02** -> archived to `amnesia.md` (file-era message log in
  `incoming_messages.txt`; storage replaced by D23, and the file is now a
  read-only pre-db archive).
- **D03** Token economy (mandatory): compact replies (~10 lines, no dumps),
  session-knowledge answers, no re-verification unless asked. Exception:
  project-mandated checks (e.g. Git-is-authoritative) take precedence. - approved
- **D04** Identity prefixes: `Boss:` = boss agent; `Human:` = human directly
  (direct human authority). - approved
- **D05** Sending identity: human asks the boss to send -> `from: "boss"`
  (`Boss:`); human explicitly claims sender -> `from: "human"` (`Human:`);
  web UI agent/project-row sends are `Human:`. - approved
- **D06** Approval gate: never message any agent without explicit human
  approval, by any channel. Operative form (including the registration
  identity-message exception) is `behavior.md` gate 6; the exception itself is
  D34(a). - approved (standing rule)
- **D07** Fan-out via `/send` through OpenCode prompt API (`delivery: queue`,
  non-blocking); no child `opencode run` processes. - approved
- **D08** -> archived to `amnesia.md` (onboarding + the global AGENTS.md
  section install; D25 retired the global step, the registry template is
  `setup.mjs` behaviour covered by the README).
- **D09** -> archived to `amnesia.md` (registration v1: coordinator template,
  one session per project; superseded by D19, then D31/D32/D34 and the current
  skill).
- **D10** -> archived to `amnesia.md` (Vite dashboard at the repo root, bridge
  serving `dist/`; superseded by D26's architecture and D39's UI system).
- **D11** Visibility model: All = everything; Boss view = `[from: boss]` +
  `[to: boss]` only (human->agent direct sends excluded - they bypass the
  boss by design); project/agent views = traffic involving their agents
  (address-based). Documented for humans in README "Message visibility".
  - approved after bug fix
- **D12** Composer rules: Boss view picker disabled + submit forced to
  prompt; All view = all agents pre-selected, label `To: all projects`;
  project view full-default selection -> label `To: <Project>`; agent view
  locked to that agent; empty selection disables Send (project/agent views).
  - approved
- **D13** Protocol v2: agents reply in-session; event stream captures
  `text.ended` + coalesced boss wake; webhook replies banned; `Reply sent.`
  rule deleted; README (human) / `PROTOCOL.md` (agent rules) split; section 8.1 +
  coordinator template point to `PROTOCOL.md`. - approved; refresher ACKed
  by all pre-v2 agents
- **D13a** Documentation audience split (refines D13): one audience per
  document - `README.md` = human operations (about, features, installation,
  running, files); `PROTOCOL.md` = project-head agent rules (identity,
  replies, token economy); boss `AGENTS.md` = boss behavior only (wake
  trigger, sending identity, decision authority, relay rule, memory
  pointers). Boss-facing content does not live in `PROTOCOL.md` (slimmed to
  a reference note), and agent-facing content does not live in `README.md`.
  New docs must declare their audience before being written. - approved
- **D14** -> archived to `amnesia.md` (synthetic echo removal: every path it
  covered is native - webchat prompts arrive as prompts, boss sends are shell
  actions, `Human:` sends are boss-invisible by design; nothing to re-litigate).
- **D15** -> archived to `amnesia.md` (routed-copy mechanism, removed by
  human decision).
- **D16** Boss memory (under `.memory/boss/` in this repo): **`decision-log.md`**
  (committed - universal decision record), **`local-context.md`** (gitignored
  - machine state: registry, delegate rulings, local open items; seeded from
  `local-context.example.md`), **`decision-authority.md`** (committed -
  public mirror of the decision-authority rule + escalation list; machine
  rulings live in local-context), **`behavior.md`** (committed -
  behavior gates + corrections log), and **`amnesia.md`** (gitignored -
  archive of removed memory, explicit-ask-only; described in the boss
  agent definition so fresh clones know it should exist). Boss agent
  definition (`.opencode/agents/boss.md`) points to all five.
  - approved (current, D20/D21/D22)
- **D20** Public decision-authority file (`.memory/boss/decision-authority.md`):
  the delegation rule + escalation list, published for any human running
  this boss agent; machine-specific rulings stay in `local-context.md`
  (gitignored) - published file carries the rule, not other humans'
  project rulings. - approved
- **D21** Behavior memory (`.memory/boss/behavior.md`, committed): the
  behavior gates (exploratory = proposal; ambiguous gets clarified;
  draft-first; commit gate; send gate) + corrections log of the incidents
  that produced them. Boss `AGENTS.md` carries the condensed gates
  always-in-context. - approved
- **D17** Decision authority rule (boss `AGENTS.md`): delegated work makes the
  boss the decision authority for that work; escalate only for
  scope-change/new-feature/irreversible/credentials-or-cross-project/
  beyond-authority decisions (judgment list, refined with the human; ask when
  unsure); delegated rulings logged in memory for human audit. - approved
- **D18** Reply routing (refines D13): agent replies log
  `[from: <name>] [to: <last prompter>]` (lastPromptFrom map, updated by
  /send; defaults to boss); boss-session replies log `[to: human]`.
  Historical log lines keep their original tags (append-only). - approved
- **D19** -> archived to `amnesia.md` (registration v2 and the template
  identity line; its live parts - name verbatim, identity message only after
  the row exists - are now D34 and the `registering-lobby-agents` skill).
- **D22** Boss agent definition (extends D13a): the boss is a defined agent
  - `.opencode/agents/boss.md` (frontmatter: description, mode, model pin
  glm-5.3-flash, permissions mirroring build's with browser denied). Boss
  behavior lives only in the agent definition (one audience per
  instruction file); subagents in this directory never inherit boss rules.
  The human switches sessions to the Boss agent manually. (AGENTS.md:
  retired, later reinstated project-facts-only per D24.) - approved
- **D23** Message database (implements O01): replace the append-only text log
  with SQLite (`node:sqlite`, zero deps - the driver and schema layer were
  replaced by D26: better-sqlite3 + Drizzle) at `.data/messages.db` (gitignored);
  schema `messages(id, ts, from, to, body, session_id)` + `bookmarks(consumer,
  last_seen_id)`. Bridge writes every captured event; `incoming_messages.txt`
  retires as read-only pre-db archive; **clean start** (db begins empty,
  human decided). Reads: dashboard `GET /api/messages?view=all|boss|
  agent:<name>&after=<id>&limit=` - sidebar views become filtered queries
  mirroring D11 (only the `api.ts` data layer changes); boss wake = bridge
  composes the unread slice inline in the wake prompt (pure script, zero
  tokens for filtering) and advances the bookmark on delivery. **Amendment
  (2026-11-14, human-approved):** the wake slice excludes what the boss
  session already has natively - its own replies (`from: boss`) and the
  human's in-session prompts (`from: human, to: boss`); agent traffic and
  the human's direct sends to agents still ride; bookmark advances through
  all rows. Non-goals v1: no full-text search, no session transcripts
  (OpenCode's db owns those), no pruning. - approved

- **D24** Project `AGENTS.md` reinstated as **project facts only** (refines
  D22 - the retirement removed boss *behavior* to `boss.md`, which also
  removed the only auto-loaded instruction file for non-Boss sessions in
  this directory). New `AGENTS.md` audience: "any session working in this
  directory" - contents: the projects/ workstation convention (default
  home for projects created for this workstation; the human's delegation
  decides otherwise), pointers to `PROTOCOL.md` and `boss.md`. Boss
  behavior still lives only in the Boss agent definition. - approved

- **D25** Lobby-owned instructions (supersedes D08 global-install step; refines D22/D24): the user-global AGENTS.md no longer carries lobby or general instructions - AGENTS.md in this repo is the single instruction hub (audience: any session in the lobby or its managed projects; content: the human general AI-development instructions 1-10 merged from global + lobby rules 11 + the D22 boss-boundary note 12). Managed projects carry a thin pointer section in their root AGENTS.md (read ..\\..\\AGENTS.md before work) - ambient parent discovery does not apply (nested git repos stop at their own root, verified against the instructions docs). setup.mjs no longer writes to the user global file (new-user onboarding touches nothing outside the lobby folder); .placeholder/agents-md-section.md retired; registering skill provisions pointer-form; the per-project catalog stays in local-context (machine-specific). Existing projects own instructions otherwise preserved. - approved

- **D26** Architectural migration (human mission, 2026-11-17/18 - approved and
  executed, human-accepted): the lobby migrated from the zero-dependency
  bridge + Vite dashboard to a modular monolith. Backend `server/`
  (Node + TypeScript + Fastify; chat/agents/projects modules with
  domain/application/infrastructure/presentation layers; OpenCode isolated
  behind `integrations/opencode`; SQLite via Drizzle, migrations
  `0000-0003` applied at startup; internal event bus + SSE `/api/events`
  with checkpoint/`Last-Event-ID` catch-up). Frontend `web/` (Next.js +
  Tailwind + shadcn/ui, static export served at `/ui`). Legacy bridge/Vite
  retired (`809440a`). Preserved by design: `agents.json` remains the
  runtime registry (hot-reloaded; additive db mirror), API compat
  (`/api/messages`, `/api/agents`, `/api/last-activity`,
  `/api/local-projects`, `/send`, `/prompt`, `/webhook`, `/ui`), existing
  db data (additive migrations only). Operations: **one server per
  database** - two instances on the same `.data/messages.db`
  double-capture events and double-wake the boss (README "Running");
  `setup.mjs` carries read-only upgrade checks for existing installs plus
  `--fix` (port guard, sidecar-safe backup, install/build). Detail:
  `docs/migration/architecture.md` + cutover runbook. Supersedes the
  bridge-era snapshot below and D10's UI stack. - approved (executed)

- **D27** Peer policy is ROLE-based (supersedes the same day's name-based ACL):
  `agents.json` carries an optional `role` per agent (absent = inert: it can
  neither send nor be addressed); `config/peer-to-peer-allowlist.json` maps
  role -> roles it may address, with no wildcard; `to` accepts a role (fans out
  to every holder, one row naming them, one prompt each), an agent name (only
  if that agent's role is permitted), `boss`, or `human` (archive-only). Peers
  may not use `to: "all"`. Registry validation is loud: reserved roles
  (`human`/`boss`/`all`), invalid role or name characters are refused at load,
  and a duplicated agent name stays listable but cannot send
  (`409 ambiguous_sender`). - approved

- **D28** Wake boundary: the boss is woken ONLY by traffic addressed to `boss`
  (plus legacy null-receiver captures). Every human row, peer-to-peer row and
  agent -> human reply is excluded from the slice, and a wake with nothing
  unread prompts nobody (no empty wakes). Supersedes D23's amendment (which
  kept the human's direct sends to agents in the slice) and the earlier
  peer-only exclusion. - approved

- **D29** Policy and credential files are not agent-editable: `agents.json`
  (registry + roles), `config/peer-to-peer-allowlist.json` and
  `.data/peer-auth.json` change only on an explicit human or boss instruction;
  agents ask, they do not self-serve - a role, a pair or a token edit is
  privilege escalation. Standing rule in `PROTOCOL.md` ("Policy and
  credentials are not yours to edit"). - approved

- **D30** The dashboard connects itself: in identity mode the server mints an
  `HttpOnly; SameSite=Strict` session cookie for the `human` principal on
  `POST /api/connect`, so nobody pastes a token. Guards: identity mode only
  (refused in open/shared-token), loopback bind + loopback peer, no proxy
  headers (`x-forwarded-for`/`forwarded`/`x-real-ip`), loopback `Host` name, and
  an `x-lobby-connect` header a cross-site form cannot send. Agent bearer
  tokens are unchanged; an invalid `Authorization` never falls back to the
  cookie. The shared-token paste stays as the only browser path in that mode.
  Disconnect signs out the tab's UI; the cookie itself is browser-wide.
  - approved (shipped)

- **D31** One orchestrator per project, two templates by purpose - **do not
  delete `coordinator.md`**: `.templates/agents/scrum-master.md` is what new
  projects ship and what `default_agent` names; `.templates/agents/coordinator.md`
  is KEPT (2026-11-19) because re-spawning a TaskFlow agent (greg/ruben/Dummy)
  needs its coordinator template - deleting it would leave hand-writing as the
  only way back. Both are `mode: primary`; their model-routing text is
  byte-identical so they cannot tell an agent different things, and neither
  carries a lobby section (the rules live only in `PROTOCOL.md`). Existing
  projects keep their own `coordinator.md` copies and new projects get
  scrum-master. The **role** `coordinator` in `agents.json` / the peer
  allowlist is policy, unrelated to either file. (Absorbs the former D33;
  archived in `amnesia.md`.) - approved - shipped 6b3c8e3

- **D32** Model routing lives in the orchestrator templates only:
  `scrum-master.md` and `coordinator.md` carry the full policy inline,
  byte-identical; no peer agent carries a copy or a pointer, and
  `docs/model-routing.md` was created then deleted. The rules themselves are
  unchanged (no explicit `model` on dispatch, the target's own frontmatter is
  the source of truth, no hardcoded IDs, no configured model -> stop and ask, no
  override without explicit human authorization, this policy outranks installed
  skills). - approved - shipped 6b3c8e3

- **D34** Registration contract: (a) order is session creation, then the
  `agents.json` row, then the identity message - a message cannot be sent before
  the session exists, and it must not claim "registered" before the row is
  written; (b) the row is **updated when the session is already listed** and
  appended only otherwise - one session must never appear twice (a duplicate
  name gives `409 ambiguous_sender`, a duplicate session keeps attributing
  replies to the old name); (c) all three project invariants from
  `creating-lobby-projects` are applied (steps 3-5), so a written
  `default_agent` always names a file that exists; (d) an existing agent file
  is never overwritten silently - the human chooses **replace / merge /
  backup** (merge keeps existing lines and frontmatter, adds only missing body
  sections; backup = `.bak-YYYYMMDD-HHmmss` then replace). - approved -
  shipped 6b3c8e3

- **D35** -> archived to `amnesia.md` (lobby hub = the global instruction set;
  the hub `AGENTS.md` is the artifact, the machine fact is local-context L-O13).

- **D36** -> archived to `amnesia.md` (lucide-react v1 icon rules; carried by
  `docs/tech-stack.md` "Icons" and the README icons paragraph).

- **D37** The tech stack is documented in ONE reference -
  `docs/tech-stack.md` (versions, layer rules, machine constraints) - plus a
  summary table in `README.md` under "Tech stack", so a new session or a
  delegated task can read the stack without asking. `docs/migration/architecture.md`
  points at it rather than repeating it. Kept in sync by editing the reference,
  not the copies. - approved - shipped 9866577

- **D38** -> archived to `amnesia.md` (moving the lobby repo is its own
  procedure; the `moving-the-lobby` skill is the procedure).

- **D39** The dashboard's UI system is **shadcn/ui** (`base-nova` style, Base UI
  primitives), with its design tokens mapped to this dashboard's existing
  palette in `web/src/app/globals.css` - adopting components is a refactor, not
  a restyle. The shell uses the shadcn Sidebar (collapsible to icons, off-canvas
  on small screens), header breadcrumb, and a settings DropdownMenu with a
  Connection Dialog. The chat module uses Avatar/Tooltip/Separator/Skeleton,
  Popover+Checkbox for recipients, and sonner toasts. Kept from the old stack:
  our own `Button` and `components/ui/utils` helper - the registry overwrites
  both and pulls `cn`/`next-themes`/Geist, which this app does not use.
  `ScrollArea` was tried and dropped: ChatFeed's scroll anchoring is bound to
  the scroll container element. **Corrected 2026-11-20:** the Projects module
  is NOT an iframe - it was rebuilt to the approved mockups (project list with
  the eight phases, one flow board per phase); the approved HTML mockups stay
  in `.superpowers/mockups/` as reference only (gitignored). - approved -
  shipped 9e15d3d

- **D40** The chat typing line is a normal flow child of the messages container
  (after the bubbles) and scrolls with history; fixed and sticky placements were
  tried and rejected. Implementation facts (event-to-phase mapping, ephemeral
  frames, TTL) live in the code - `integrations/opencode/events.ts`,
  `modules/chat/application/typing-tracker.ts` - and are deliberately not
  repeated here. - approved - shipped 7126620

- **D42** Send-only reporting (supersedes the wake rule in D28 and the
  in-session reply capture in D13/D18): a peer reports to the boss with ONE
  self-contained `/send` when its task is done or when it needs a decision.
  The boss is reached only by an explicit prompt (`Human:`, `Peer <name>`) -
  no `[message received]` wake, no unread slice, no bookmark, no coalescing
  check. Agent session replies are NOT archived; the boss's own replies are
  archived ONE row per turn (the last text part; an interrupted turn keeps
  every part joined). `/webhook` rows stay archived and wake nobody. The
  report contract (what was asked / what you did / outcome / what you need)
  lives in `PROTOCOL.md` ONLY - the orchestrator instruction files carry no
  copy (D31) - and it applies to TASK reports, not ordinary replies: a plain
  message stays plain. Questions follow the same channel: a peer asks with
  `/send`, and no agent (the boss included) uses a structured "question" tool
  for lobby traffic - its UI lives in the OpenCode app, the dashboard shows
  nothing, the turn looks stuck, and neither the question nor the answer
  becomes a lobby row. - approved - shipped v1.5.0, question clause 2026-11-23

- **D43** The Projects module gained a real task domain (spec:
  `docs/superpowers/specs/2026-12-07-kanban-task-domain-design.md`; plan:
  `docs/superpowers/plans/2026-12-07-kanban-task-domain.md`). Own module
  `server/src/modules/tasks` (domain / application / infrastructure /
  presentation) over SQLite tables `tasks`, `task_dependencies`, `task_events`,
  `tags`, `role_permissions` (migration 0007, additive, seeded once while
  empty); agents drive it over HTTP with their existing principal token
  (`/api/tasks*`), actor always from the token; role capabilities replace
  per-transition permissions and are human-writable only through
  `/api/settings/*` (tags + capability matrix); dependencies gate forward moves
  only, per-dependency `gate_status`, satisfied at-or-past by status index;
  deletion is ownership-scoped (creator, or human/boss) and tells every
  dependent in a comment; task events ride the existing bus and SSE, and the
  board refetches on them (no optimistic patching). The web app lost
  `lib/workitems.ts` and `lib/phases.ts`; vocabularies come from
  `/api/tasks/meta`. Known gaps and deferred items: spec section 15. - approved
  - shipped 3f65a0c

- **D44** The Projects module lists **hand-registered projects**, not folders
  under `projects/` (spec:
  `docs/superpowers/specs/2026-12-08-projects-registry-design.md`; plan:
  `docs/superpowers/plans/2026-12-08-projects-registry.md`). New
  `registered_projects` table (migration 0008, additive) beside the agents
  mirror; the lobby repository is seeded whenever that table is empty (so it is
  there on a fresh install and returns only if every project was removed);
  candidates are the non-hidden children of `projects/` plus the lobby root.
  Routes: `GET /api/projects` (read), `GET /api/projects/available`,
  `POST /api/projects`, `DELETE /api/projects/:id` (human only; removal refused
  with `409 project_has_tasks`). The registry replaced the readdir as the task
  domain's "known projects", so creating a task in an unregistered folder is
  `404 project_not_found`. Web: the sidebar lists registered names, **Manage**
  (the sidebar header; the only entry point - registration is global, not scoped
  to the selected project, the human's call) opens one dialog that adds and
  removes with an inline confirmation, and the registered count sits on the ALL
  row. - approved - shipped 4cd84f3..e41fa34

- **D45** The task board has one **agent-facing contract, `BOARD.md`** at the
  repo root, served at `GET /board.md` (open read, like `/api/events`) so an
  agent working in another worktree can fetch it. `PROTOCOL.md` stays the
  messaging rules and points to it from a "The task board" section; the six
  agent templates carry a byte-identical 16-line summary (endpoint list, a
  pointer to the contract, and the rules that bite: registered project,
  capability from role, `expected_status`, gate, `duplicate_ref`) guarded by
  `server/test/templates.test.ts`. Rationale: the contract is paid on demand
  instead of every turn, and the template stays inside its 20-line budget. -
  approved - shipped with the board-contract change (uncommitted at the time of
  writing)

- **D46** `senior-developer` is its own role (human, 2026-12-19, overturning the
  v1.9.0 "second seat under the existing developer role" design): added to
  `KNOWN_ROLES` and the seed matrix with the same capabilities as `developer`
  (read, update, move, comment, claim, including self-claim); allowlist carries a
  `senior-developer` key mirroring `developer` and lists it as a recipient
  wherever `developer` is listed (no developer<->senior-developer pair, routing
  stays through the scrum-master); web label `Senior-Developer` (already first in
  the role display order); docs SCRUM-OPERATIONS s1/s6 updated; agent template
  wording updated. Mangesh carries the role; the earlier swapped session agent
  files were corrected (Mani -> `developer`, Mangesh -> `senior-developer`) via
  the OpenCode session-agent API. No migration: the idempotent seed adds the rows
  on startup and the live DB was seeded directly. - approved - implementation
  applied (working tree, uncommitted at the time of writing)

- **D47** `For approval` is a real acceptance gate owned by the Human owner
  with Boss as delegate; the `qa-reviewer` role loses `approve` (OD-2 is
  superseded). Practice, effective 2026-12-19: QA audits, records the
  per-criterion verdict, and on pass moves `Testing` -> `For approval` and
  stops; QA does not approve and does not move `For approval` -> `Done` (the
  fail-verdict path is unchanged). Only human or Boss approves: check that the
  verdict covers every acceptance criterion with evidence, that revision and
  `implementation_ref` match, and that the diff scope matches the task; post the
  approval citing `verdict_id`, move `For approval` -> `Done`, or bounce weak
  evidence to `On-going`. Human retains final say and release timing.
  Enforcement: seed removes `approve` from `qa-reviewer` (capabilities become
  read, update, move, comment); a migration after 0024 deletes
  `role_permissions ('qa-reviewer','approve')` and records
  `role_seat_overrides (qa-reviewer, approve, granted=0, changed_by migration)`
  the way `setRoleCapabilities` does, so the `INSERT OR IGNORE` seed does not
  restore it; the same revoke is verified on the live DB at deploy.
  SCRUM-OPERATIONS s1 (QA row), s2 (`For approval` unowned plus acceptance by
  human/Boss) and s8 (approval text) updated. - approved 2026-12-19 - planned
  (board item pending)

- **D48** Board phase labels are the 1-based labels shown in the web Phase filter
  (with counts): Phase 1 - Planning, Phase 2 - Requirements, Phase 3 - System
  Design, Phase 4 - Implementation plan, Phase 5 - Implementation, Phase 6 -
  Testing, Phase 7 - Deployment, Phase 8 - Maintenance (human, 2026-12-19, "this
  should be the right labels as the filter has the facts"). The web board already
  displays them everywhere (filter, cards, breadcrumb); the stored/API `phase`
  field stays the 0-based index 0-7 and the transition matrix, web code and tests
  do not change. Docs, agent role files/templates and the workflow spec 4.3 are
  corrected from their 0-based "phase N" wording to these labels; a technical text
  that needs the stored index writes it explicitly (e.g. "index 4 (Phase 5 -
  Implementation)"). - approved 2026-12-19 - forwarded to Sumit (board item
  pending)

- **D49** Deploy work items get a real `deploy` backlog item type that reaches
  the existing ops stage profile (human, 2026-12-19, "ok. forward it"): add
  `deploy` to the item-type vocabulary end to end - server planning ITEM_TYPES,
  DB migration for `chk_backlog_type` (SQLite table rebuild; number 0026, after
  131's 0025), `schema.ts`, web backlog ITEM_TYPES/BacklogPanel, `BOARD.md`
  types list, planning-meta fixtures/tests; update the stage-ownership test to
  create the ops case with type `deploy` through the API. Also hold the deploy
  phase: remove `phase: 5` from the ops profile's `On-going -> Ready for testing`
  transition so deploy items keep stored phase 6 = "Phase 7 - Deployment" through
  Ready for testing, Testing, For approval and Done; update the matrix tests and
  spec 4.3/6.3 note. Effect: a deploy item started On-going shows "Phase 7 -
  Deployment" (not "Phase 5 - Implementation"), QA handoff requires
  `deploy_evidence` instead of `verification_output`, and the card stays
  Deployment end to end. After it lands Sumit patches open deploy items 132,
  136 and 125 from chore to deploy; future deploy items are created as deploy.
  - approved 2026-12-19 - forwarded to Sumit (board item pending)

- **D50** Next release is `v1.10.0` with a docs audit before it (human,
  2026-12-19: "when all task/sprints are done. push and add a release notes.
  also you commit my changes."; "in this latest release. make sure to audit
  everything so readme and other docs are updated to the current state of the
  app/system."; "agree. forward"): stay on the 1.x minor convention (every
  release since v1.0.0 incremented the second number, incl. the v1.3.0
  architecture rewrite and v1.7.0 one-way merge; no semver policy exists) and
  confirmed v1.10.0 over v2. Before release, a docs-refresh item (gated on all
  pipeline tasks Done and integrated) brings README.md, docs/tech-stack.md,
  server/README.md, BOARD.md (senior-developer role row, qa-reviewer approve
  removal, verdicts route + verdict_id approval contract) and
  docs/SCRUM-OPERATIONS.md (false s13 gaps, s11 merge and release wording) to
  the current state; a separate small item fixes setup.mjs `.data/messages.db`
  -> `.data/dev.db`. Human's 8 model/config edits were committed as `b7868e4`
  `chore (v1): set agent model lines and deepseek context limits`. At
  completion Boss writes `docs/release-notes/v1.10.0.md` + root package.json
  bump commit `docs (v1): v1.10.0 release notes and version bump`, annotated tag
  `v1.10.0 - <title>`, and pushes main + tag to origin. - approved 2026-12-19
  - forwarded to Sumit (board items pending)

- **D51** Scrum-master fan-out rule (human, 2026-12-19, "what's your
  recommendation?" -> "go"): the scrum-master assigns and delivers every
  unblocked task to an idle agent of the matching role at once - regular
  developer seats for simple and medium tasks, the senior seat for complex -
  in dependency order (the plan's dependency map or each task's Dependencies
  line, plus the board gates), never chaining by task number; before leaving
  a task in To do, it checks agent presence and workload
  (`GET /api/coordination/agents`) and holds a task only when its gate is
  unsatisfied or no compatible seat is free, noting the reason on the task.
  Trigger: T11 (122), T12 (123) and T13 (124) each depended only on Task 10
  and the board gates were wired correctly, but the scrum-master routed them
  as a chain by number, so Anya and Mantosh sat idle while Mani did T11. The
  rule is written into `docs/SCRUM-OPERATIONS.md` s6 (one `[policy]` bullet)
  and the Sprint Execution bullet of `.templates/agents/scrum-master.md` and
  its byte-identical `.opencode/agents/scrum-master.md`, via a new small
  chore backlog item (owner product-architect, docs-only, `templates.test.ts`
  green, ASCII only, no code/DB/migration), landing before item 142 so 142
  branches from main with the text present. No plan-format change (per-task
  Dependencies already carry the graph) and no code guardrail or auto-nudge.
  The acceptance-wake gap (Boss acceptance does not notify the scrum-master)
  stays a separate candidate. - approved 2026-12-19 - forwarded to Sumit
  (board item pending)

- **D52** The agent who works a card owns it: on a stage move, an agent whose
  role matches the destination stage's owner role self-assigns (human,
  2026-12-19, "the one who works on the card/task should assign it to itself").
  Trigger: on task 124 (T13) Priyanka moved the card `Ready for testing` ->
  `Testing` and the board assigned it to Nia instead - `#nextAssignee`
  (`server/src/modules/tasks/application/task-service.ts`) always picks
  `agentByRole(project, 'qa-reviewer')`, the first registry qa-reviewer
  (`server/src/app.ts`, `config/agents.json` lists Nia before Priyanka),
  overriding the scrum-master's assignment and the acting QA; same on task 152
  (event 2058). Rule: on a move to `Ready for testing` or `Testing`, if the
  caller's role matches the stage owner role (`qa-reviewer`), the assignee
  becomes the caller (self-assign), even when the card was assigned to another
  qa-reviewer; otherwise the existing fallback `agentByRole(project, role) ??
  task.assignee` stays (a developer's `On-going` -> `Ready for testing` handoff
  still assigns a registered qa-reviewer). No new capability; `For approval`
  stays unowned; fail-verdict return-to-last-On-going-owner unchanged; no
  DB/migration. BOARD.md / `SCRUM-OPERATIONS.md` owner wording updated in the
  same bug item; fix code + tests go through Sumit -> board item -> QA -> Boss
  accept -> deploy (server change; until deployed Sumit PATCHes the assignee
  back to Priyanka, which does not bump the revision). Developer routing stays
  the scrum-master's assignment (D46/s6; self-claim for unassigned cards
  unchanged). - approved 2026-12-19 - forwarded to Sumit (board item 157,
  delivered to Anya; landed on main e87d0b0 via task 159)

- **D53** Acceptance wakes the scrum-master (human "go", 2026-12-19, after the
  02:27Z stall: Boss accepted task 159 but the scrum-master stayed idle because
  a Done move prompts nobody - pull-based coordination, only /send, deliveries
  and human messages wake an agent session). Rule: when a task transitions to
  `Done` (approval gate passed), the server delivers one short prompt to the
  project's scrum-master (registry role scrum-master, coordinator fallback) -
  stored as a normal message from sender boss and sent via the existing prompt
  transport - saying the task was accepted and moved Done (approval id), to
  clear the linked backlog item and continue with the next unblocked item. One
  prompt per transition; no self-prompt when the mover is that agent; prompt
  failure never fails the move; no new capability, no gate/status/revision
  change, no schema change if avoidable; one line in SCRUM-OPERATIONS and
  BOARD.md Move. Server change via Sumit -> board item -> QA -> Boss accept ->
  landing -> deploy (can ride the D52 deploy 161 if landed in time).
  - approved 2026-12-19 - forwarded to Sumit (board item pending)

- **D54** Dashboard first-look tweaks (human, 2026-12-19, after checking the live
  dashboard: "20 is too long", "also page reload. the default should be the
  dashboard", "lets also include the floating chat in dashboard too like we
  have in projects module"). Three UI changes to the Metrics module (called
  the dashboard): (1) Recent events panel shows the 5 newest rows (matches the
  mockup; `EVENTS_CAP` 20 -> 5; API route default 20 and limit 1..50 unchanged);
  (2) a fresh page load/reload lands on Metrics (`App.tsx` initial module
  'chat' -> 'metrics'; no persistence - each reload lands on Metrics), which
  reverses the earlier 2026-12-19 task #108 ruling "default landing stays
  Chat"; (3) the floating boss chat launcher is enabled in Metrics as well as
  Projects (`FLOATING_CHAT_MODULES` ['projects'] -> ['projects', 'metrics']; Chat
  and Office still render nothing). Spec 2026-12-19-metrics-module-design.md
  updated for the new intended behaviour (header ruling, 4.1/constraints, 4.9
  cap, floating launcher notes) plus plan/README lines if they state the old
  behaviour (coordinate with item 142's plan edit). Web-only change; tests:
  rail-metrics (fresh render defaults to Metrics), metrics-view (5 rows),
  floating-chat-launcher (mounts in Projects and Metrics, not Chat/Office).
  - approved 2026-12-19 - forwarded to Sumit (board item pending)

## Open items (system-level)

None open. O02 and O11 were archived to `amnesia.md` on the human's "forget"
(2026-11-20); the behaviours they described stay documented in the README
residuals, `decision-authority.md` and the `chat-dedup` test comment.
