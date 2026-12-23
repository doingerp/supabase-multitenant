import type { Server } from '@modelcontextprotocol/server'
import { createSupabaseMcpServer, type SupabasePlatform } from '@supabase/mcp-server-supabase'
import { createMcpServer, type Tool } from '@supabase/mcp-utils'
import { z } from 'zod'

import { recordAudit } from './access'
import { scopeSatisfies, type ApiTokenScope, type PlatformActor } from './api-tokens'
import { prisma } from './db'
import { listFunctions, readFunctionSource, restartFunctionsRuntime, type DeployedFunction } from './edge-functions'
import {
  deleteFunctionKeepingHistory,
  deployFunctionVersion,
  listDeletedFunctions,
  listFunctionVersions,
  readFunctionVersion,
  restoreFunctionVersion,
} from './function-versions'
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
}

/** Refused, and hidden, when the connection asks for read-only. */
const WRITE_TOOLS = new Set([
  'deploy_edge_function',
  'delete_edge_function',
  'restore_edge_function_version',
  'apply_migration',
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
- Send exactly one file, index.ts. Put helpers in it and import packages by URL, npm: or jsr:.
- verify_jwt is ignored, because JWT checking is a project-wide setting. The result's "status" says whether the function is public. If it is, check authorization inside the function unless it is meant to be public.
- Every deploy is kept as a version that restore_edge_function_version can bring back.`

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
      where: ref ? { OR: [{ slug: ref }, { id: ref }] } : undefined,
      orderBy: { createdAt: 'asc' },
      include: { organization: { select: { slug: true } } },
    })
    return rows.map((p) => ({
      id: p.slug,
      ref: p.slug,
      organization_id: p.organizationId ?? '',
      organization_slug: p.organization?.slug ?? '',
      name: p.name,
      status: p.status,
      created_at: p.createdAt.toISOString(),
      region: 'self-hosted',
    }))
  }
  const inPanel = async (): Promise<never> => {
    throw new McpToolError('Do this in the panel')
  }

  const platform: SupabasePlatform = {
    account: {
      listOrganizations: () =>
        prisma.organization.findMany({ select: { id: true, slug: true, name: true }, orderBy: { createdAt: 'asc' } }),
      getOrganization: inPanel,
      listProjects: () => projectRows(),
      async getProject(ref) {
        const [project] = await projectRows((await loadProject(ref)).id)
        return project
      },
      createProject: inPanel,
      pauseProject: inPanel,
      restoreProject: inPanel,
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
        const content = await readFunctionSource(project.slug, name)
        return {
          id: name,
          slug: name,
          name,
          version: await latestVersion(project, name),
          entrypoint_path: 'index.ts',
          ...(await jwtSetting(project)),
          files: [{ name: 'index.ts', content }],
        }
      },
      async deployEdgeFunction(ref, { name, files }) {
        if (ctx.readOnly) throw new McpToolError('This connection is read-only')
        const project = await loadProject(ref)
        const fn = await deployFunctionVersion(project, name, singleFile(files), author)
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

    return {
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
          return { source: await readFunctionVersion(project.id, args.function_slug as string, args.version as number) }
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

/** The panel stores one file per function, so refuse what it would silently drop. */
export function singleFile(files: { name: string; content: string }[]): string {
  if (files.length !== 1 || files[0].name.replace(/^\.\//, '') !== 'index.ts') {
    throw new McpToolError(
      `Send exactly one file named index.ts (got: ${files.map((f) => f.name).join(', ') || 'none'}). ` +
        'Put helpers in that file, and import packages by URL, npm: or jsr: instead of a deno.json.'
    )
  }
  return files[0].content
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
    const results = await Promise.all(lists.map((list) => list(request, extraCtx)))
    const tools = results.flatMap((r) => r.tools as { name: string; description: string }[])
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
    const own = /_edge_function_versions?$|^delete_edge_function$/.test(name)
    return (own ? calls.extra : calls.main)(request, extraCtx)
  })
}
