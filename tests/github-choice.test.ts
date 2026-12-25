import { beforeEach, describe, expect, it, vi } from 'vitest'

// What a deployment does with the database, with everything around it replaced.
const h = vi.hoisted(() => ({ runMigrations: true, calls: [] as string[], row: {} as Record<string, unknown> }))

vi.mock('../src/lib/db', () => ({
  prisma: {
    projectDeployment: {
      create: async ({ data }: { data: object }) => ((h.row = { id: 'd', status: 'queued', ...data }), { id: 'd' }),
      findFirst: async () => (h.row.status === 'queued' ? { id: 'd', ...h.row } : null),
      findMany: async () => [],
      deleteMany: async () => ({}),
      update: async ({ data }: { data: object }) => {
        Object.assign(h.row, data)
        const repository = { id: 'r', projectId: 'p', repository: 'a/b', branch: 'main', active: true, runMigrations: h.runMigrations }
        return { ...h.row, project: { id: 'p', slug: 'shop', repository, branch: null } }
      },
    },
    projectRepository: { updateMany: async () => ({}) },
  },
}))
vi.mock('../src/lib/github-repo', async (original) => {
  const m = (version: string, name: string) => ({ version, name, file: `${version}_${name}.sql`, sql: 'select 1' })
  const content = { migrations: [m('5', 'a'), m('5', 'b')], functions: [{ name: 'hello', files: { 'index.ts': 'x' } }], seed: null, notes: [] }
  return { ...(await original<object>()), readRepository: async () => ({ commitSha: 'c'.repeat(40), commitMessage: 'x', content }) }
})
vi.mock('../src/lib/tenant-sql', async (original) => ({
  ...(await original<object>()),
  listTenantMigrations: async () => (h.calls.push('list'), []),
  applyTenantMigration: async (_: string, name: string, __: string, version: string) => void h.calls.push(`apply ${version} ${name}`),
  runTenantSql: async () => (h.calls.push('sql'), []),
}))
vi.mock('../src/lib/deploy-backup', () => ({ createVerifiedDeployBackup: async () => (h.calls.push('backup'), 'Backup made') }))
vi.mock('../src/lib/function-jwt', () => ({ verifiesJwt: async () => true }))
vi.mock('../src/lib/function-versions', () => ({
  deployFunctionVersion: async (_: object, name: string) => (h.calls.push(`function ${name}`), { changed: true, version: 1, restart: false }),
}))
vi.mock('../src/lib/project', () => ({ deleteProject: vi.fn() }))
vi.mock('../src/lib/branch-merge', () => ({ executeMerge: vi.fn() }))

import { enqueueDeployment, planDeployment } from '../src/lib/github-deploy'

const deploy = async () => {
  await enqueueDeployment({ projectId: 'p', repository: 'a/b', branch: 'main' }, { trigger: 'push' })
  await vi.waitFor(() => expect(h.row.finishedAt).toBeTruthy())
}

describe('what a GitHub deploy brings', () => {
  beforeEach(() => {
    h.calls = []
    h.row = {}
  })

  it('migrations, also two with one number, and then functions', async () => {
    h.runMigrations = true
    await deploy()
    expect(h.row.status, String(h.row.log)).toBe('succeeded')
    expect(h.calls).toEqual(['list', 'backup', 'apply 5 a', 'apply 5_b b', 'sql', 'function hello'])
  })

  it('only functions: nothing reaches the database', async () => {
    h.runMigrations = false
    await deploy()
    expect(h.row.status, String(h.row.log)).toBe('succeeded')
    expect(h.calls).toEqual(['function hello'])
    expect(h.row.log).toContain('Migrations are off')
  })

  it('and the check shows the same', async () => {
    const plan = (runMigrations: boolean) => planDeployment({ id: 'p', slug: 'shop' } as never, { runMigrations } as never).catch((e) => e)
    expect((await plan(true)).migrations).toHaveLength(2)
    expect((await plan(false)).migrations).toEqual([])
  })
})
