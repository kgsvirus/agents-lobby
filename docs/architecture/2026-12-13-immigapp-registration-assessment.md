# ImmigApp registration assessment

Date: 2026-12-13 (02:35 +08)

Question: should ImmigApp become a managed Agents-Lobby project? Assessment only;
nothing was registered, configured or granted.

## Findings

| Check | Result |
|---|---|
| Identity | `projects/ImmigApp` - internal immigration case-management system for PJS Law (visa/permit applications, government forms, Word generation, users, policies) |
| Stack / solution | .NET solution `PJS.API.sln`, API plus UI projects; `AGENTS.md` and `.opencode/agents/coordinator.md` present |
| Repository | git, branch `main`, remote `https://charlesolution.visualstudio.com/RNI%20-%20Excel%20CSI/_git/ImmigApp` (Azure DevOps, client organisation) |
| Activity | last commit `b7e246a` 2025-12-05 ("KGS - BUGFIX - Login password required"); no commit for about a year |
| Working tree | 20 uncommitted entries: 8 modified (`.gitignore`, `PJS.API.sln`, two `CGAF.docx` templates, `appsettings.json`, `package-lock.json`, `config.ts`, `README.md`) and 12 untracked (agent/config/build files and five untracked `.docx` templates (three distinct names)) |
| Platform registry | present in the platform's `projects` table, **not** in `registered_projects`, so it has no portfolio visibility |
| Agent | marvin is registered in `agents` for ImmigApp, but with **no role** in the registry and therefore no role-derived capability |
| Ownership | the remote belongs to a client organisation; commit author prefix "KGS"; actual operational ownership not evidenced in the repository |

## Assessment

- It is a real, non-trivial business application, not a toy, so registering it
  would make the portfolio heavier, not lighter.
- It is **not actively maintained**: one commit in the last twelve months, and
  that commit is a year old.
- The working tree holds **real uncommitted work** (application settings, form
  templates, UI config). Any agent work would start on top of an
  uncommitted, unreviewed base - a risk the platform does not currently measure.
- marvin has no role, so even a registered project would have no agent able to
  act under existing permissions.
- Ownership and access are external (client Azure DevOps). Adding agents to a
  client repository needs explicit owner confirmation, not an inference from the
  directory existing.

## Recommendation

**Do not register ImmigApp now.** There is no demand for work there, the project
is inactive, the local tree is inconsistent with the remote, and its agent has
no role. Registering it would add a project to the portfolio with nothing to
coordinate.

If the owner wants it operated, the prerequisites are:

1. Confirm ownership and that agents may read/write that repository.
2. Decide what to do with the 20 uncommitted entries (commit, stash or discard).
3. Give marvin a role and thereby a capability set (coordinator is the natural
   fit, matching the other project agents).
4. Register the project path with the human capability.
5. Define one real work item, then use the ordinary task/sprint flow.

None of these steps was taken.

## Owner decision (2026-12-13)

ImmigApp remains **unregistered**. marvin keeps no role and no capability, the
working tree and configuration are untouched, and the prerequisites above stay
as the conditions for revisiting.
