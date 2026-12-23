import { createMcpHandler } from '@modelcontextprotocol/server'
import { describe, expect, it, vi } from 'vitest'

import type { ApiTokenScope } from '../src/lib/api-tokens'
import { TOOL_SCOPES, cloudStatus, createPanelMcpServer, toolAllowed } from '../src/lib/mcp-server'

// `access` loads the sign-in stack, which needs a Next.js server.
vi.mock('../src/lib/access', () => ({ recordAudit: async () => undefined }))

const actor = (scope: ApiTokenScope) => ({ kind: 'token' as const, userId: 'u', email: 'u@test.local', scope })

async function rpc(ctx: { scope: ApiTokenScope; readOnly?: boolean; project?: string }, method: string, params = {}) {
  const handler = createMcpHandler(() =>
    createPanelMcpServer({
      actor: actor(ctx.scope),
      readOnly: ctx.readOnly ?? false,
      projectSlug: ctx.project ?? null,
    })
  )
  const response = await handler.fetch(
    new Request('http://panel.test/api/mcp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    })
  )
  const text = await response.text()
  const data = text.startsWith('{') ? text : (/^data: (\{.*)$/m.exec(text)?.[1] ?? '{}')
  return JSON.parse(data).result
}

const names = async (ctx: Parameters<typeof rpc>[0]) =>
  ((await rpc(ctx, 'tools/list')).tools as { name: string }[]).map((t) => t.name).sort()

describe('panel MCP server (spec 014 US2)', () => {
  it('an admin token sees exactly the allowlist', async () => {
    expect(await names({ scope: 'admin' })).toEqual(Object.keys(TOOL_SCOPES).sort())
  })

  it('weaker tokens see fewer tools', async () => {
    const write = await names({ scope: 'write' })
    expect(write).toContain('deploy_edge_function')
    expect(write).not.toContain('execute_sql')
    const read = await names({ scope: 'read', readOnly: true })
    expect(read).toContain('list_edge_functions')
    for (const name of ['deploy_edge_function', 'get_edge_function', 'execute_sql', 'get_logs']) {
      expect(read).not.toContain(name)
    }
  })

  it('refuses a call to a tool it does not list', async () => {
    for (const [ctx, name] of [
      [{ scope: 'read' }, 'deploy_edge_function'],
      [{ scope: 'write' }, 'execute_sql'],
      [{ scope: 'admin', readOnly: true }, 'apply_migration'],
      [{ scope: 'admin' }, 'get_cost'],
      [{ scope: 'write' }, 'pause_project'],
      [{ scope: 'admin', readOnly: true }, 'create_project'],
      [{ scope: 'admin', project: 'p-1' }, 'create_project'],
      [{ scope: 'admin', project: 'p-1' }, 'pause_project'],
      [{ scope: 'admin' }, 'constructor'],
    ] as const) {
      const result = await rpc(ctx, 'tools/call', { name, arguments: {} })
      expect(result.isError, name).toBe(true)
    }
  })

  it('a connection for one project is never asked which project', async () => {
    const { tools } = await rpc({ scope: 'admin', project: 'p-1' }, 'tools/list')
    for (const tool of tools) expect(tool.inputSchema.properties ?? {}, tool.name).not.toHaveProperty('project_id')
    expect(tools.map((t: { name: string }) => t.name)).not.toContain('list_projects')
  })

  it('creates a project without asking for a cloud region or a cost', async () => {
    const { tools } = await rpc({ scope: 'admin' }, 'tools/list')
    const found = tools.filter((t: { name: string }) => t.name === 'create_project')
    expect(found).toHaveLength(1)
    expect(Object.keys(found[0].inputSchema.properties).sort()).toEqual(['name', 'organization_id', 'services'])
  })

  it('reports a project as healthy only when it runs', () => {
    expect(cloudStatus('active', { state: 'running', problems: [] })).toBe('ACTIVE_HEALTHY')
    expect(cloudStatus('active', { state: 'missing', problems: [] })).toBe('COMING_UP')
    expect(cloudStatus('active', null)).toBe('UNKNOWN')
    expect(cloudStatus('paused', { state: 'down', problems: [] })).toBe('INACTIVE')
  })

  it('read-only hides everything that changes something', () => {
    const ctx = { actor: actor('admin'), readOnly: true }
    expect(toolAllowed('restore_edge_function_version', ctx)).toBe(false)
    expect(toolAllowed('execute_sql', ctx)).toBe(true) // runs in a read-only transaction
  })
})
