# Feature Specification: Function Versions, MCP, GitHub and Branching

**Tracking:** #63 (GitHub integration), #158 (branching; read replicas stay unscheduled). Function versions and the MCP server have no GitHub issue yet.

**Feature Directory**: `specs/014-git-workflow-and-branching/`
**Created**: 2026-12-23
**Status**: Approved by the owner on 2026-12-23. All four stories are built and tested locally on `feat/function-versions`, not yet deployed.
**Authority**: `.specify/memory/constitution.md`, ADR-0003
**Input**: Owner request: "supabase branching, edge function create through UI and through MCP, GitHub integration and version control. No problem if it is for one server."

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Every function deploy is kept and can be restored (Priority: P1)

Deploying an edge function saves it as a numbered version. A developer sees who deployed what and when, compares an old version with the live code, and restores it with one click.

**Why this priority**: today a deploy overwrites the only copy. MCP and GitHub deploys need the same safety net, so this comes first.

**Independent Test**: deploy a function twice, restore version 1, and call it: it answers with the first code, and the history shows version 3 as "restored from v1".

**Acceptance Scenarios**:

1. **Given** a deployed function, **When** different code is deployed, **Then** a new version is added and the old one is unchanged.
2. **Given** a function deployed before this feature, or edited on disk, **When** it is next deployed or deleted, **Then** the code that was live is saved first.
3. **Given** an old version, **When** it is restored, **Then** its code goes live as a **new** version; history is never rewritten.
4. **Given** a deleted function, **When** its history is opened, **Then** it can still be restored.
5. **Given** the live code is deployed again unchanged, **Then** no duplicate version is added.
6. **Given** a member of another organization, **When** they request a version, **Then** they are refused.

---

### User Story 2 - An AI agent manages functions through MCP (Priority: P1)

A developer connects Claude, Cursor or another MCP client with a panel API token. The agent lists, reads, deploys, restores and deletes functions, reads their logs, and runs SQL. The tools are Supabase's own MCP package running on the panel's operations. Studio's built-in MCP is not used: it has no function tools, no login, and serves one project.

**Why this priority**: requested directly, and most of the operations already exist behind the panel.

**Independent Test**: from an MCP client, deploy a function, call it over HTTP, restore the earlier version, then delete it. Each step is in the audit log.

**Acceptance Scenarios**:

1. **Given** a `read` token, **When** the agent tries to deploy, **Then** it is refused.
2. **Given** a revoked or expired token, **When** any tool is called, **Then** it is refused.
3. **Given** a token limited to one project, **When** it is used for another project or on another API route, **Then** it is refused.
4. **Given** a read-only connection, **When** SQL tries to write or leave its transaction, **Then** nothing changes.

---

### User Story 3 - A push to GitHub deploys the project (Priority: P2)

A project is connected to a repository and a production branch. A push applies new files from `supabase/migrations` and deploys `supabase/functions` (#63).

**Independent Test**: push a migration and a function. Both are live, and the deploy record names the commit.

**Acceptance Scenarios**:

1. **Given** a webhook with a missing or wrong signature, **When** it arrives, **Then** it is rejected and nothing runs.
2. **Given** a migration that fails, **When** the push is processed, **Then** the functions are not deployed and the failure is shown.
3. **Given** the same push delivered twice, **Then** migrations are applied once.
4. **Given** a new connection, **When** a push arrives before a person has reviewed and run the first deploy, **Then** nothing runs.
5. **Given** a database that already has the repository's changes, **When** its migrations are marked as applied, **Then** they never run.
6. **Given** new migrations, **Then** a database backup is taken before they run.

---

### User Story 4 - A branch is a safe copy to test changes on (Priority: P2)

Creating a branch, by hand or by opening a pull request, starts a small project with its own database, keys and URL. Merging applies its migrations and functions to the parent and removes the branch (#158).

**Independent Test**: open a pull request with a migration. The branch has the new table and the parent does not. Merge, and the parent has it.

**Acceptance Scenarios**:

1. **Given** a new branch, **Then** it holds the parent's schema and optional seed data, never the parent's user data.
2. **Given** a merge, **Then** only migrations and functions move to the parent, never rows.
3. **Given** the active-branch limit is reached, **When** another is requested, **Then** it is refused with a clear message.
4. **Given** a merge into a parent that holds data, **Then** a verified backup is taken first.

---

### Edge Cases

- Two deploys of one function at the same moment: they are serialized and get different version numbers.
- The code cannot be written to disk: the version is not recorded either.
- Shared code (`functions/_shared`): each function that uses it keeps its own copy, so restoring one function cannot change another.
- A function removed from the repository stays live. Deleting is done by hand.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: Every change to a function's live code MUST be recorded with its version number, source, author and time.
- **FR-002**: Recorded versions MUST NOT be edited. The newest 50 per function are kept; older ones are pruned.
- **FR-003**: Reading source and restoring MUST require `project:deploy`, the permission that already guards function source.
- **FR-004**: All deploy paths (panel, MCP, GitHub, branch merge) MUST use the same versioned deploy function.
- **FR-005**: Webhooks MUST be authenticated by signature, and repository credentials stored under the tenant secret rules (#113).
- **FR-006**: A branch MUST be isolated from its parent in the same way as any two projects.
- **FR-007**: The MCP server MUST expose only tools on an explicit allowlist, each with a minimum token scope.

### Key Entities

- **ProjectFunctionVersion**: project, function name, version, source, hash, origin, author, time.
- **Repository connection** (US3): project, repository, production branch, last deployed commit.
- **Branch** (US4): parent project, branch project, git branch, state.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: No deploy, restore or delete made through the panel loses the code that was live before it.
- **SC-002**: Each story's independent test passes on the deployed system before the story is called done.

## Assumptions

- One server. Branch count is limited by its memory, and idle branches can be paused.
- Function secrets are not versioned.
- GitHub is reached with a webhook and a read-only deploy key per repository (decided 2026-12-23), not a GitHub App: nothing to register, and each key opens one repository.
- JWT checking for functions is per project, as in self-hosted Supabase, not per function.

## Decisions

- US4: 3 active branches per project; paused ones do not count (owner, 2026-12-23).
