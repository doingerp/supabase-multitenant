# Tasks: Function Versions, MCP, GitHub and Branching

**Input**: [`spec.md`](spec.md). US1 and US2 are broken down; the other stories get tasks after their open questions are answered.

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
