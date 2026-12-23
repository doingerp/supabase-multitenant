import type { Server } from '@modelcontextprotocol/server'
import { createSupabaseMcpServer, type SupabasePlatform } from '@supabase/mcp-server-supabase'
import { createMcpServer, type Tool } from '@supabase/mcp-utils'
import { z } from 'zod'

import { recordAudit } from './access'
import { scopeSatisfies, type ApiTokenScope, type PlatformActor } from './api-tokens'
import { createBranch, deleteBranch, listBranches, loadBranch, requestMerge } from './branches'
import { planMerge } from './branch-merge'
import { prisma } from './db'
import { listFunctions, readFunctionFiles, restartFunctionsRuntime, type DeployedFunction } from './edge-functions'
import {
  deleteFunctionKeepingHistory,
  deployFunctionVersion,
  listDeletedFunctions,
  listFunctionVersions,
  readFunctionVersion,
  restoreFunctionVersion,
} from './function-versions'
import { normalizeFiles } from './function-files'
import { createProject, deployProject, pauseProject, resumeProject } from './project'
import type { RuntimeSummary } from './runtime-state'
import { liveRuntimeStates } from './runtime-state-live'
import { PER_PROJECT_OPTIONAL } from './slim-compose'
import { apiUrlFor } from './project-endpoints'
import { listProjectServices, readServiceLogs } from './project-logs'
import { applyTenantMigration, listTenantMigrations, runTenantSql } from './tenant-sql'

/**
 * The panel's MCP server (spec 014 US2).
 *
 * The tools are Supabase's own package, the one Studio embeds, so an agent sees the same names as
 * on Supabase Cloud. This file supplies what they run on, plus the tools the package lacks for
 * version history. Studio's built-in MCP cannot do this job: it has no function tools, no login,
 * and serves one project.
 *
 * TOOL_SCOPES is an allowlist. A tool missing from it is neither listed nor callable, so a package
 * upgrade cannot expose something new on its own.
 */
export const TOOL_SCOPES: Record<string, ApiTokenScope> = {
  list_organizations: 'read',
  get_organization: 'read',
  list_projects: 'read',
  get_project: 'read',
  get_project_url: 'read',
  get_publishable_keys: 'read',
  list_edge_functions: 'read',
  // Source can hold secrets; the panel asks for the deploy permission to read it too.
  get_edge_function: 'write',
  deploy_edge_function: 'write',
  delete_edge_function: 'write',
  list_edge_function_versions: 'write',
  get_edge_function_version: 'write',
  restore_edge_function_version: 'write',
  // Anything that reaches project data needs `admin`, as in the rest of the token API.
  list_tables: 'admin',
  list_extensions: 'admin',
  list_migrations: 'admin',
  execute_sql: 'admin',
  apply_migration: 'admin',
  get_logs: 'admin',
  // Starting and stopping whole projects, as in the platform API.
  create_project: 'admin',
  pause_project: 'admin',
  restore_project: 'admin',
  list_branches: 'admin',
  create_branch: 'admin',
  merge_branch: 'admin',
  delete_branch: 'admin',
}

/** Refused, and hidden, when the connection asks for read-only. */
const WRITE_TOOLS = new Set([
  'deploy_edge_function',
  'delete_edge_function',
  'restore_edge_function_version',
  'apply_migration',
  'create_project',
  'pause_project',
  'restore_project',
  'create_branch',
  'merge_branch',
  'delete_branch',
])

/** Tools defined here. `create_project` replaces the package's, which asks for a cloud region and cost. */
const OWN_TOOLS = new Set([
  'list_branches',
  'create_branch',
  'merge_branch',
  'delete_branch',
  'create_project',
  'delete_edge_function',
  'list_edge_function_versions',
  'get_edge_function_version',
  'restore_edge_function_version',
])

export interface McpContext {
  actor: PlatformActor
  /** Slug of the only project this connection may touch, or null for all. */
  projectSlug: string | null
  readOnly: boolean
}

export function toolAllowed(name: string, ctx: Pick<McpContext, 'actor' | 'readOnly'>): boolean {
  if (!Object.hasOwn(TOOL_SCOPES, name)) return false
  if (ctx.readOnly && WRITE_TOOLS.has(name)) return false
  return scopeSatisfies(ctx.actor.scope, TOOL_SCOPES[name])
}

export class McpToolError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'McpToolError'
  }
}

/** Panel service names for the log services Supabase's tool offers. */
const LOG_SERVICES: Record<string, string[]> = {
  api: ['rest'],
  postgres: ['db'],
  auth: ['auth'],
  storage: ['storage'],
  realtime: ['realtime'],
  'edge-function': ['edge-functions', 'functions'],
  'edge-function-runtime': ['edge-functions', 'functions'],
}

/** Added to the deploy tool's description: where this panel differs from Supabase Cloud. */
const DEPLOY_NOTE = `

On this self-hosted panel:
- The entrypoint is index.ts. Send every file the function needs, text only: this replaces all its files. Name shared code ../_shared/<file>; each function keeps its own copy.
- verify_jwt is ignored, because JWT checking is a project-wide setting. The result's "status" says whether the function is public. If it is, check authorization inside the function unless it is meant to be public.
- Every deploy is kept as a version that restore_edge_function_version can bring back.`

/** A project's state in Supabase Cloud's words, which agents wait for after creating a project. */
export function cloudStatus(status: string, runtime: RuntimeSummary | null | undefined): string {
  if (status !== 'active') return status === 'paused' || status === 'stopped' ? 'INACTIVE' : status.toUpperCase()
  if (!runtime) return 'UNKNOWN'
  return { running: 'ACTIVE_HEALTHY', degraded: 'ACTIVE_UNHEALTHY', down: 'COMING_UP', missing: 'COMING_UP' }[runtime.state]
}

export function createPanelMcpServer(ctx: McpContext): Server {
  const { actor } = ctx

  async function loadProject(ref: string) {
    if (ctx.projectSlug && ref !== ctx.projectSlug) {
      throw new McpToolError('This connection is limited to another project')
    }
    const project = await prisma.project.findFirst({
      where: { OR: [{ slug: ref }, { id: ref }] },
      select: { id: true, slug: true, organizationId: true },
    })
    if (!project) throw new McpToolError(`No such project: ${ref}`)
    return project
  }
  type Project = Awaited<ReturnType<typeof loadProject>>

  const author = { id: actor.userId, email: actor.email || null }
  const audit = (project: Project, action: string, metadata: Record<string, unknown>) =>
    recordAudit({
      action,
      organizationId: project.organizationId,
      actorId: actor.userId,
      actorEmail: actor.email,
      targetType: 'project',
      targetId: project.id,
      metadata: { ...metadata, via: 'mcp', token: actor.tokenName },
    })

  async function envOf(project: Project): Promise<Record<string, string>> {
    const rows = await prisma.projectEnvVar.findMany({ where: { projectId: project.id } })
    return Object.fromEntries(rows.map((r) => [r.key, r.value]))
  }

  /** What the runtime really does with JWTs: a project-wide switch, not a per-function one. */
  async function jwtSetting(project: Project) {
    const verify = (await envOf(project)).FUNCTIONS_VERIFY_JWT === 'true'
    return {
      verify_jwt: verify,
      status: verify ? 'ACTIVE' : 'ACTIVE (public: this project does not verify JWTs for functions)',
    }
  }

  async function describeDeploy(project: Project, fn: DeployedFunction & { version: number }) {
    // A replaced function may still be held by a running worker.
    if (fn.replaced) await restartFunctionsRuntime(project.slug)
    const updated = Date.parse(fn.updatedAt)
    return { id: fn.name, slug: fn.name, name: fn.name, version: fn.version, updated_at: updated, ...(await jwtSetting(project)) }
  }

  async function latestVersion(project: Project, name: string): Promise<number> {
    const row = await prisma.projectFunctionVersion.findFirst({
      where: { projectId: project.id, name },
      orderBy: { version: 'desc' },
      select: { version: true },
    })
    // 0: deployed before versions were kept.
    return row?.version ?? 0
  }

  async function sql<T>(project: Project, action: string, bytes: number, run: () => Promise<T>): Promise<T> {
    try {
      const result = await run()
      await audit(project, action, { bytes })
      return result
    } catch (error) {
      await audit(project, `${action}.failed`, { bytes })
      throw error
    }
  }

  async function projectRows(ref?: string) {
    const rows = await prisma.project.findMany({
      where: ref ? { OR: [{ slug: ref }, { id: ref }] } : { branch: null }, // see list_branches
      orderBy: { createdAt: 'asc' },
      include: { organization: { select: { slug: true } } },
    })
    const runtime = await liveRuntimeStates(rows.map((p) => p.slug))
    return rows.map((p) => ({
      id: p.slug,
      ref: p.slug,
      organization_id: p.organizationId ?? '',
      organization_slug: p.organization?.slug ?? '',
      name: p.name,
      status: cloudStatus(p.status, runtime?.[p.slug]),
      created_at: p.createdAt.toISOString(),
      region: 'self-hosted',
    }))
  }
  async function switchProject(
    ref: string,
    action: 'pause' | 'resume',
    run: (id: string) => Promise<{ success: boolean; error?: string }>
  ): Promise<void> {
    const project = await loadProject(ref)
    const result = await run(project.id)
    if (!result.success) throw new McpToolError(result.error ?? `Could not ${action} the project`)
    await audit(project, `platform.project.${action}`, { slug: project.slug })
  }
  const inPanel = async (): Promise<never> => {
    throw new McpToolError('Do this in the panel')
  }

  const platform: SupabasePlatform = {
    account: {
      listOrganizations: () =>
        prisma.organization.findMany({ select: { id: true, slug: true, name: true }, orderBy: { createdAt: 'asc' } }),
      async getOrganization(id) {
        const org = await prisma.organization.findFirst({
          where: { OR: [{ id }, { slug: id }] },
          select: { id: true, name: true },
        })
        if (!org) throw new McpToolError(`No such organization: ${id}`)
        return { ...org, plan: 'self-hosted', allowed_release_channels: [], opt_in_tags: [] }
      },
      listProjects: () => projectRows(),
      async getProject(ref) {
        const [project] = await projectRows((await loadProject(ref)).id)
        return project
      },
      createProject: inPanel, // see OWN_TOOLS
      pauseProject: (ref) => switchProject(ref, 'pause', pauseProject),
      restoreProject: (ref) => switchProject(ref, 'resume', resumeProject),
    },
    database: {
      async executeSql<T>(ref: string, options: { query: string; parameters?: unknown[]; read_only?: boolean }) {
        const project = await loadProject(ref)
        return sql(project, 'project.sql', options.query.length, () =>
          runTenantSql<T>(project.slug, options.query, {
            parameters: options.parameters,
            readOnly: ctx.readOnly || options.read_only,
          })
        )
      },
      async listMigrations(ref) {
        return listTenantMigrations((await loadProject(ref)).slug)
      },
      async applyMigration(ref, { name, query }) {
        if (ctx.readOnly) throw new McpToolError('This connection is read-only')
        const project = await loadProject(ref)
        await sql(project, 'project.migration', query.length, () => applyTenantMigration(project.slug, name, query))
      },
    },
    development: {
      async getProjectUrl(ref) {
        const url = apiUrlFor(await envOf(await loadProject(ref)))
        if (!url) throw new McpToolError('This project has no public address yet')
        return url
      },
      async getPublishableKeys(ref) {
        const key = (await envOf(await loadProject(ref))).ANON_KEY
        return key ? [{ api_key: key, name: 'anon', type: 'legacy' as const }] : []
      },
      generateTypescriptTypes: inPanel,
    },
    debugging: {
      async getLogs(ref, { service, iso_timestamp_start, iso_timestamp_end }) {
        const project = await loadProject(ref)
        const others = (await prisma.project.findMany({ select: { slug: true } })).map((p) => p.slug)
        const running = await listProjectServices(project.slug, others)
        const name = LOG_SERVICES[service]?.find((s) => running.includes(s))
        if (!name) throw new McpToolError(`No "${service}" service is running. Running: ${running.join(', ') || 'none'}`)
        const lines = await readServiceLogs(project.slug, name, { tail: 200, since: iso_timestamp_start })
        const end = iso_timestamp_end ? Date.parse(iso_timestamp_end) : Infinity
        return lines.filter((l) => !l.at || Date.parse(l.at) <= end)
      },
      getSecurityAdvisors: inPanel,
      getPerformanceAdvisors: inPanel,
    },
    functions: {
      async listEdgeFunctions(ref) {
        const project = await loadProject(ref)
        const [fns, jwt] = await Promise.all([listFunctions(project.slug), jwtSetting(project)])
        return Promise.all(
          fns.map(async (f) => ({
            id: f.name,
            slug: f.name,
            name: f.name,
            version: await latestVersion(project, f.name),
            updated_at: Date.parse(f.updatedAt),
            ...jwt,
          }))
        )
      },
      async getEdgeFunction(ref, name) {
        const project = await loadProject(ref)
        const files = await readFunctionFiles(project.slug, name)
        return {
          id: name,
          slug: name,
          name,
          version: await latestVersion(project, name),
          entrypoint_path: 'index.ts',
          ...(await jwtSetting(project)),
          files: Object.entries(files).map(([file, content]) => ({ name: file, content })),
        }
      },
      async deployEdgeFunction(ref, { name, files, entrypoint_path }) {
        if (ctx.readOnly) throw new McpToolError('This connection is read-only')
        if (entrypoint_path.replace(/^\.\//, '') !== 'index.ts') {
          throw new McpToolError('The entrypoint must be index.ts')
        }
        const project = await loadProject(ref)
        const fn = await deployFunctionVersion(project, name, normalizeFiles(files), author, { origin: 'mcp' })
        await audit(project, 'project.function.deploy', { name: fn.name, version: fn.version, sizeBytes: fn.sizeBytes })
        return describeDeploy(project, fn)
      },
    },
  }

  const server = createSupabaseMcpServer({
    platform,
    projectId: ctx.projectSlug ?? undefined,
    readOnly: ctx.readOnly,
    features: ['account', 'database', 'debugging', 'development', 'functions'],
    // The package loads a docs index from supabase.com for each server it builds. Docs search is not
    // offered here, so point that at an address that fails at once instead of calling out.
    contentApiUrl: 'http://127.0.0.1:9/',
  })

  const history = createMcpServer({
    name: 'history',
    version: '1',
    tools: () => historyTools(),
  })

  function historyTools(): Record<string, Tool<z.ZodObject<any>, z.ZodObject<any>>> { // eslint-disable-line @typescript-eslint/no-explicit-any
    // As in Supabase's tools, a connection limited to one project does not ask which.
    const target = ctx.projectSlug ? z.object({}) : z.object({ project_id: z.string() })
    const projectOf = (args: object) => loadProject(ctx.projectSlug ?? (args as { project_id: string }).project_id)
    const fn = { function_slug: z.string().describe('The name of the function') }
    const version = { version: z.number().int().positive() }
    const hints = (readOnlyHint: boolean, destructiveHint: boolean) => ({
      readOnlyHint,
      destructiveHint,
      idempotentHint: readOnlyHint,
      openWorldHint: false,
    })
    const any = z.object({}).loose()

    const list = target.extend({
      function_slug: fn.function_slug.optional().describe('Leave out to list deleted functions that can be restored'),
    })
    const get = target.extend({ ...fn, ...version })
    const remove = target.extend(fn)

    const create = z.object({
      name: z.string().min(1).max(60),
      organization_id: z.string().describe('The organization ID or slug'),
      services: z
        .array(z.enum(PER_PROJECT_OPTIONAL))
        .default(['functions', 'storage'])
        .describe('Optional services. Database, Auth and the data API are always included. Each uses memory on the server.'),
    })

    return {
      // A connection limited to one project cannot make others.
      ...(!ctx.projectSlug && {
        create_project: {
          description:
            'Creates a project on this server and starts it. Ask the user which organization to use. It takes a few minutes: call get_project, waiting between checks, until status is ACTIVE_HEALTHY before using its database. If it stays COMING_UP for more than 10 minutes, tell the user to look at the project in the panel.',
          parameters: create,
          outputSchema: any,
          annotations: { title: 'Create project', ...hints(false, false) },
          execute: async (args) => {
            const { name, organization_id, services } = create.parse(args)
            const org = await prisma.organization.findFirst({
              where: { OR: [{ id: organization_id }, { slug: organization_id }] },
              select: { id: true },
            })
            if (!org) throw new McpToolError(`No such organization: ${organization_id}`)
            const made = await createProject(name, actor.userId, undefined, {
              organizationId: org.id,
              enabledServices: services,
            })
            if (!made.success || !made.project) throw new McpToolError(made.error ?? 'The project could not be created')
            const project = made.project
            await audit(project, 'platform.project.created', { name, slug: project.slug })
            // Starting takes longer than clients wait for an answer.
            void deployProject(project.id)
              .then((r) => {
                if (!r.success) console.error(`[mcp] starting ${project.slug} failed:`, r.error)
              })
              .catch((error) => console.error(`[mcp] starting ${project.slug} failed:`, error))
            return { id: project.slug, name: project.name, status: 'COMING_UP' }
          },
        },
      }),
      list_branches: {
        description:
          "Lists a project's branches and their status: creating, ready, failed, merging, paused or deleting. Use a branch's project_ref as the project to work on it. A connection limited to one project needs a second one with ?project_ref=<project_ref>.",
        parameters: target,
        outputSchema: any,
        annotations: { title: 'List branches', ...hints(true, false) },
        execute: async (args) => {
          const project = await projectOf(args)
          const branches = await listBranches(project.id)
          return {
            branches: branches.map((b) => ({
              id: b.id,
              name: b.name,
              project_ref: b.slug,
              parent_project_ref: project.slug,
              git_branch: b.gitBranch,
              status: b.status,
              message: b.error,
              created_at: b.createdAt,
            })),
          }
        },
      },
      create_branch: {
        description:
          "Makes a branch: a separate project with the same tables, policies and functions, its own keys, and none of the project's rows. Use it to test changes safely. It takes a few minutes: call list_branches, waiting between checks, until its status is ready. Make database changes on the branch with apply_migration, because only migrations and functions are merged. A project can have 3 active branches.",
        parameters: target.extend({ name: z.string().describe('Name of the branch') }),
        outputSchema: any,
        annotations: { title: 'Create branch', ...hints(false, false) },
        execute: async (args) => {
          const project = await projectOf(args)
          const branch = await createBranch(project.id, { name: args.name }, author)
          await audit(project, 'project.branch.create', { name: branch.name })
          return { id: branch.id, name: branch.name, status: branch.status }
        },
      },
      merge_branch: {
        description:
          "Applies a branch's new migrations and changed functions to the project, after a backup, and then DELETES the branch. Call it first without plan_hash: it only returns what would change. Show that to the user, and call again with the plan_hash once they agree. The merge runs in the background: the branch disappears from list_branches when it worked, and shows a message there when it failed.",
        parameters: target.extend({
          branch_id: z.string(),
          plan_hash: z.string().optional().describe('From the first call. Leave out to see what would change.'),
        }),
        outputSchema: any,
        annotations: { title: 'Merge branch', ...hints(false, true) },
        execute: async (args) => {
          const project = await projectOf(args)
          const branch = await loadBranch(project.id, args.branch_id as string)
          if (!args.plan_hash) {
            const { hash, ...changes } = await planMerge(branch.id)
            return { plan_hash: hash, ...changes }
          }
          await requestMerge(branch, args.plan_hash as string, author)
          await audit(project, 'project.branch.merge', { name: branch.name })
          return { status: 'merging' }
        },
      },
      delete_branch: {
        description: 'Deletes a branch with its database, functions and keys. The project it came from is not touched.',
        parameters: target.extend({ branch_id: z.string() }),
        outputSchema: any,
        annotations: { title: 'Delete branch', ...hints(false, true) },
        execute: async (args) => {
          const project = await projectOf(args)
          const branch = await loadBranch(project.id, args.branch_id as string)
          await deleteBranch(branch)
          await audit(project, 'project.branch.delete', { name: branch.name })
          return { success: true }
        },
      },
      list_edge_function_versions: {
        description: "Lists a function's saved versions, newest first. Without a function, lists deleted functions that can be restored.",
        parameters: list,
        outputSchema: any,
        annotations: { title: 'List Edge Function versions', ...hints(true, false) },
        execute: async (args) => {
          const project = await projectOf(args)
          if (!args.function_slug) return { deleted_functions: await listDeletedFunctions(project) }
          return { versions: await listFunctionVersions(project.id, args.function_slug as string) }
        },
      },
      get_edge_function_version: {
        description: 'Retrieves the source of one saved version of a function.',
        parameters: get,
        outputSchema: any,
        annotations: { title: 'Get Edge Function version', ...hints(true, false) },
        execute: async (args) => {
          const project = await projectOf(args)
          return { files: await readFunctionVersion(project.id, args.function_slug as string, args.version as number) }
        },
      },
      restore_edge_function_version: {
        description: 'Puts a saved version live again, as a new version. Also brings back a deleted function.',
        parameters: get,
        outputSchema: any,
        annotations: { title: 'Restore Edge Function version', ...hints(false, true) },
        execute: async (args) => {
          const project = await projectOf(args)
          const restoredFrom = args.version as number
          const restored = await restoreFunctionVersion(project, args.function_slug as string, restoredFrom, author)
          await audit(project, 'project.function.restore', { name: restored.name, version: restored.version, restoredFrom })
          return describeDeploy(project, restored)
        },
      },
      delete_edge_function: {
        description: 'Deletes a function. It stops answering at once; its versions are kept and can be restored.',
        parameters: remove,
        outputSchema: any,
        annotations: { title: 'Delete Edge Function', ...hints(false, true) },
        execute: async (args) => {
          const project = await projectOf(args)
          const name = args.function_slug as string
          await deleteFunctionKeepingHistory(project, name, author)
          await restartFunctionsRuntime(project.slug)
          await audit(project, 'project.function.delete', { name })
          return { success: true }
        },
      },
    }
  }

  serveAllowedTools(server, history, ctx)
  return server
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Handler = (request: any, ctx: any) => Promise<any>

/**
 * Serve both servers' tools from `main`, behind the allowlist.
 *
 * The SDK has no public way to read a handler back, so this reads its private map. The package
 * versions are pinned exactly, and this throws (and the tests fail) if the map ever moves.
 */
function serveAllowedTools(main: Server, extra: Server, ctx: McpContext): void {
  const handlerOf = (server: Server, method: string): Handler => {
    const handler = (server as unknown as { _requestHandlers?: Map<string, Handler> })._requestHandlers?.get(method)
    if (!handler) throw new Error(`MCP SDK changed: no ${method} handler`)
    return handler
  }
  const lists = [main, extra].map((s) => handlerOf(s, 'tools/list'))
  const calls = { main: handlerOf(main, 'tools/call'), extra: handlerOf(extra, 'tools/call') }

  main.setRequestHandler('tools/list', async (request, extraCtx) => {
    const [theirs, ours] = (await Promise.all(lists.map((list) => list(request, extraCtx)))).map(
      (r) => r.tools as { name: string; description: string }[]
    )
    const tools = [...theirs.filter((t) => !OWN_TOOLS.has(t.name)), ...ours]
    return {
      tools: tools
        .filter((t) => toolAllowed(t.name, ctx))
        .map((t) => (t.name === 'deploy_edge_function' ? { ...t, description: t.description + DEPLOY_NOTE } : t)),
    } as never
  })
  main.setRequestHandler('tools/call', async (request, extraCtx) => {
    const { name } = request.params
    if (!toolAllowed(name, ctx)) {
      const needs = Object.hasOwn(TOOL_SCOPES, name) ? TOOL_SCOPES[name] : null
      const reason = !needs
        ? `Unknown tool: ${name}`
        : ctx.readOnly && WRITE_TOOLS.has(name)
          ? 'This connection is read-only'
          : `This token has scope "${ctx.actor.scope}"; "${needs}" is required`
      return { isError: true, content: [{ type: 'text', text: JSON.stringify({ error: { message: reason } }) }] }
    }
    return (OWN_TOOLS.has(name) ? calls.extra : calls.main)(request, extraCtx)
  })
}
