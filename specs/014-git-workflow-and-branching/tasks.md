# Tasks: Function Versions, MCP, GitHub and Branching

**Input**: [`spec.md`](spec.md). Only US1 is broken down; the other stories get tasks after their open questions are answered.

## User Story 1 - Function versions

- [x] T001 [US1] `ProjectFunctionVersion` model in `prisma/schema.prisma`
- [x] T002 [US1] Row-level policies and the sign-in boundary cover the table in `prisma/rls/`
- [x] T003 [US1] Versioned deploy, delete and restore in `src/lib/function-versions.ts`
- [x] T004 [US1] Routes under `src/app/api/projects/[id]/functions/`
- [x] T005 [P] [US1] Line diff in `src/lib/line-diff.ts`
- [x] T006 [US1] History, compare and restore in `src/components/project-functions.tsx`
- [x] T007 [US1] Unit tests, plus a run against a real Postgres
- [ ] T008 [US1] Acceptance test on the deployed system

`scripts/e2e-platform.py` uses API tokens, and the function routes accept only a browser session. Its function steps come with US2, which opens those operations to tokens.
