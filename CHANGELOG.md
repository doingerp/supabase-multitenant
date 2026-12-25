# Changelog

All notable changes to **supabase-multitenant** are documented here.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.0.0/) and this project
adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Security
- A proxy that caches responses, such as aaPanel's default Nginx, could store a private Storage file after an
  allowed download and serve it to anyone. The gateway now tells such a proxy not to store or buffer a
  project's answers, which also lets streamed answers arrive as they are written.

### Fixed
- Storage backups keep the type and cache setting of each file. Before, a restored image was served as an
  unknown file. Backups larger than 2 GiB no longer fail at the checksum.
- A repository with two migrations of the same number no longer stops the GitHub deploy: they run in the order
  of their file names, each once.
- An imported dump no longer counts as the daily backup of the project.
- Deleting a project no longer claims that its backups are deleted: the files stay in `/data/backups`.
- The AI Assistant no longer fails with `AI_InvalidToolInputError` when a smaller model leaves out how to show
  a SQL result.
- Saving the Configure page no longer empties the key of the AI Assistant. A project that lost it gets it
  back on its next deploy.
- Scheduled jobs (`pg_cron`) and web calls from SQL (`pg_net`) work in the project's database. Existing
  projects get this on their next deploy, which restarts the database.
- Edge functions and Studio can reach the project's own API at `SUPABASE_URL`; the gateway refused it.

### Changed
- The panel's name, logo and tab icon are MYAIWORKSUITE. The name is set in `src/lib/brand.ts`. Containers, folders
  and the database keep their technical names.
- The home page no longer promises limits and features the panel does not have, and its menu works.
- Menus no longer hide: the project menu always shows its names, the links of the account menu are in the top
  bar, and administrators have the Admin links in the side menu. On a phone the organization menu is shown too.

### Added
- A connected GitHub repository can deploy **only edge functions**, and leave the database alone.
- Questions such as "Delete this project?" appear in the panel's own dialog instead of the browser's popup.
- The Nginx deployment passes `PLATFORM_SMTP_*` from its `.env` to the panel, for one mail account for all projects.
- **Import from Supabase Cloud** on the Backups page of a project (one that is not empty is replaced only after
  a confirmation and a backup): structure, and if wanted the rows,
  users with their passwords, and files. It only reads from Cloud, fires no triggers while loading, points
  the old project's address to the new project, and brings scheduled jobs in switched off.
- **Backups outside this server**: the panel's owner connects an S3-compatible bucket under System
  administration, and every daily backup is copied there with the project's files and edge functions. A copy
  can be loaded into any project, also from a new server.
- **URL Configuration** on the Authentication page, as on Supabase Cloud: the Site URL, and the Redirect URLs
  users may be sent to after signing in, with `*` and `**` patterns. A malformed or fully open pattern is
  refused, because the sign-in service would stop on it or send sessions to any website.
- **Verify JWT per function**, as on Supabase Cloud: a switch on the Edge Functions page, `verify_jwt` in
  `config.toml` for GitHub deploys, and over MCP. New functions are checked; functions that were already
  deployed keep following the project's setting until it is changed.
- GitHub deploys give each function only the shared files it reaches through its imports, not all of
  them, and a function can be 5 MiB instead of 2.
- **Edge function versions** (spec 014 US1). Every deploy from the panel is kept as a numbered
  version, with compare and one-click restore, including for deleted functions. The newest 50 per
  function are kept. Adds the table `project_function_versions`.
- **MCP server** at `/api/mcp` (spec 014 US2). An AI agent with an API token can deploy, restore and
  delete edge functions, run SQL and migrations, read logs, and create or pause projects, using
  Supabase's own MCP tools. API
  tokens can be limited to one project. See `docs/agent-access.md`.
- **Deploy from GitHub** (spec 014 US3). A push applies new `supabase/migrations` and deploys
  `supabase/functions`, after a backup. Functions can now have several files and shared code. Adds the
  tables `project_repositories` and `project_deployments`. See `docs/github.md`.
- **Branches** (spec 014 US4). A branch is a separate project with the same tables, policies and functions
  and none of the rows, made by hand, by an AI agent or by a pull request. Merging applies its migrations
  and functions after a backup. 3 active branches per project. Adds the table `project_branches`. See
  `docs/branching.md`.
- **Project pages closer to Supabase Cloud**: an icon sidebar, a page per section, and Edge Functions
  as a table with a file editor, versions and logs. The dashboard uses the same style.
- A custom domain is refused when a project or the panel already uses it, or when the API and Studio get
  the same name. Before, this took the project offline.
- A project made on the organization page is started right away. Before, it was only created.
- **Authentication page in every project**: switches for sign-up, email, email confirmation, phone and
  anonymous users, and 19 sign-in providers (before: 5). It replaces the section on the Configure page.
- Phone sign-up is off in new projects. It was on without an SMS service, which accepts any number unchecked.
- The panel refuses a new project without an organization.
- "New project" on the dashboard leads to the organization, and the setup page no longer comes back when all
  projects are deleted.
- Deleting a project also removes its Docker network.
- A project name is refused when its address is already in use. Before, the new project took the address over
  and the older one stopped answering.
- **Deploy behind your own Nginx** (`deploy/nginx`), for a server where ports 80 and 443 are taken.
- New projects open new tables to the API again unless "Expose new tables" is off. Supabase's template had
  started to keep them closed. Existing projects are not changed.
- Creating, changing or deleting a project no longer waits about 45 seconds for a gateway that is ready.
- **ADR-0003: shared infrastructure plane, per-tenant databases.** The platform is stood up
  **once** — one gateway, one pooler, one dashboard, one imgproxy — and a new project adds only a
  database plus the services that physically cannot multiplex. This supersedes the inherited
  "full isolated stack per project" model, which duplicated ~half of every stack (measured: one
  idle project = 1,616.8 MiB across 11 containers, of which 832 MiB is infrastructure copied
  again). Implementation plan: `docs/plans/2026-09-23-shared-infrastructure-plane.md`.
- **Phase 0 — the shared-plane boundary as a tested invariant** (`src/lib/shared-plane.ts`,
  `tests/shared-plane.test.ts`). `splitProjectCompose()` lifts the shared services out of a
  generated stack and throws `SharedPlaneLeakError` rather than ever emitting one that still
  carries duplicated infrastructure. Verified against the real 589-line generated compose:
  hoists `studio, api-gw, imgproxy, meta, supavisor`; keeps `auth, rest, realtime, storage,
  functions, db`; trailer preserved. Footprint reference: `docs/reference/service-footprint.md`.
- **Phase 1 (build) — the shared gateway** (`src/lib/gateway.ts`, `tests/gateway.test.ts`).
  One envoy for every tenant instead of one per project. The per-project listener ships
  `domains: ['*']`, which is only safe while each tenant has its own gateway and port; collapsed
  into one, it means every tenant's listener answers for every host. `buildSharedGateway()`
  therefore restricts each virtual host to its own host, namespaces every cluster reference
  (`auth` → `<slug>-auth`), and **throws** rather than emit a listener that still matches any host
  or that references a cluster it does not own.
  Verified against the real 1,101-line `lds.template.yaml`: 1 wildcard → 0 in the shared listener;
  42 cluster references, 0 owned by nobody; 14 namespaced clusters in the CDS, none un-namespaced;
  tenant A's segment contains no reference to tenant B.

## [1.1.0] - 2026-09-23

### Added
- Implementation plan + roadmap: full Auth.js auth, users/roles/RBAC, system DB
  (`supabase-multitenant-system-main-db`), and a Supabase.com-like dashboard UX
  (`docs/plans/2026-09-10-full-auth-system-db.md`, backlog #1–#74).
- ADR-0001 (Auth.js v5 + Prisma adapter) and ADR-0002 (system DB topology).
- App-level Studio gateway: per-project Studio is now served behind the panel's own session
  auth via a pretty `*.sslip.io` subdomain (header + internal rewrite; no redirect loop).
- **Edge-function secrets** (#112, contributed by [@TeitoShiota](https://github.com/TeitoShiota)):
  per-project environment variables exposed only to that project's Edge Functions. Stored in a
  separate `ProjectFunctionSecret` model — not `ProjectEnvVar` — so the stack `.env` (ports,
  database password, hosts) never reaches function scope. Wired through a per-project
  `docker/.env.functions` file referenced by the `functions` service `env_file` (Supabase's own
  self-hosting convention), with a pure validation module, reserved-key rejection, idempotent
  compose wiring, and audit records that store **key names only**.

### Fixed
- Studio subdomain redirect loop caused by Traefik `addPrefix` + Next trailing-slash
  normalization.
- Login redirect emitted the container-internal `http://0.0.0.0:3000` URL; redirects are now
  relative to the public host.
- Route-root 404 (`[...rest]` → optional catch-all `[[...rest]]`).
- Panel `/dashboard` was only client-guarded; now enforced server-side in middleware.
- **Control-plane session secret was the public default.** `docker-compose.yml` referenced
  `${NEXTAUTH_SECRET:-supabase-multitenant-change-me-please}`, which makes Coolify register a
  variable whose value *is* that literal default — so the panel signed sessions with a
  publicly known string. It now references Coolify's generated
  `SERVICE_PASSWORD_NEXTAUTHSECRET`, matching the one-click template.

### Security
- Closed public exposure of the per-project stack: Postgres `:19601` and pooler `:20601` are
  now loopback-only; API `:17601` and Studio `:17701` bind to the private bridge. No global
  firewall/DNS/port-forward changes; production ports untouched.

### Dependencies
- React 19.2.3 → 19.3.0 (+ `@types/react`), `@radix-ui/react-label` → 2.1.15,
  Prisma 6.19.1 → 6.19.3, Autoprefixer → 10.5.5, `@eslint/eslintrc` → 3.3.7.
- CI actions: `actions/setup-node` → v7, `actions/cache` → v6, `docker/login-action` → v4,
  `docker/metadata-action` → v6, `softprops/action-gh-release` → v3.
- Repository: created the `version:patch` / `version:minor` / `version:major` / `skip-version`
  / `dependencies` labels the release workflows require. They had never existed, so every
  Dependabot PR was permanently blocked on the *Check Version Label* job.

## [1.0.0] - 2026-09-09
### Added
- Initial self-hosted multi-tenant Supabase panel (Next 15, Prisma, Docker/Coolify).
- Per-project isolated Supabase stacks (db, auth, rest, storage, realtime, studio, …).
- One-click Coolify template; Docker Hub image `webboxes/supabase-multitenant`.
