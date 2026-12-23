# Tasks: Function Versions, MCP, GitHub and Branching

**Input**: [`spec.md`](spec.md). All stories are broken down.

## User Story 1 - Function versions

- [x] T001 [US1] `ProjectFunctionVersion` model in `prisma/schema.prisma`
- [x] T002 [US1] Row-level policies and the sign-in boundary cover the table in `prisma/rls/`
- [x] T003 [US1] Versioned deploy, delete and restore in `src/lib/function-versions.ts`
- [x] T004 [US1] Routes under `src/app/api/projects/[id]/functions/`
- [x] T005 [P] [US1] Line diff in `src/lib/line-diff.ts`
- [x] T006 [US1] History, compare and restore in `src/components/project-functions.tsx`
- [x] T007 [US1] Unit tests, plus a run against a real Postgres
- [ ] T008 [US1] Acceptance test on the deployed system

## User Story 2 - MCP server

- [x] T009 [US2] SQL with JSON rows, read-only transactions and migration history in `src/lib/tenant-sql.ts`
- [x] T010 [US2] Tools and the scope allowlist in `src/lib/mcp-server.ts`
- [x] T011 [US2] Endpoint in `src/app/api/mcp/route.ts`
- [x] T012 [US2] Tokens limited to one project: schema, `src/lib/api-tokens.ts`, Account page
- [x] T013 [US2] Unit tests, plus a run with real MCP clients, Supabase Postgres and the edge runtime
- [x] T014 [US2] Function steps in `scripts/e2e-platform.py`, and `docs/agent-access.md`
- [ ] T015 [US2] `scripts/e2e-platform.py` passes on the deployed system (also covers T008)

## User Story 3 - GitHub

- [x] T016 [US3] Functions with several files and shared code: `src/lib/function-files.ts`, history, panel, MCP
- [x] T017 [US3] Reading a repository: `src/lib/github-repo.ts`
- [x] T018 [US3] Plan, queue and deploy: `src/lib/github-deploy.ts`
- [x] T019 [US3] Webhook and API routes, with permissions `project:deploy` and `db:sql`
- [x] T020 [US3] GitHub page in the project
- [x] T021 [US3] Unit tests, plus a browser run with real git, Supabase Postgres and the edge runtime
- [ ] T022 [US3] A real push from GitHub deploys on the deployed system

## User Story 4 - Branching

- [x] T023 [US4] `ProjectBranch` model, with row-level policies
- [x] T024 [US4] Copy a project's structure without rows: `src/lib/tenant-clone.ts`
- [x] T025 [US4] Create and delete, with the limit of 3 active: `src/lib/branches.ts`, `src/lib/branch-limit.ts`
- [x] T026 [US4] Reviewed merge with a checked backup: `src/lib/branch-merge.ts`, `src/lib/deploy-backup.ts`
- [x] T027 [US4] API routes and the Branches page
- [x] T028 [US4] Pull request and git branch deploys through the webhook
- [x] T029 [US4] MCP tools to list, create, merge and delete branches
- [x] T030 [US4] Unit tests, plus a browser run with real projects
- [ ] T031 [US4] Acceptance test on the deployed system
