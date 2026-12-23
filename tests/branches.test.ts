import { beforeEach, describe, expect, it, vi } from 'vitest'

const { count, findUnique } = vi.hoisted(() => ({ count: vi.fn(), findUnique: vi.fn() }))
vi.mock('../src/lib/db', () => ({ prisma: { projectBranch: { count, findUnique } } }))

import { MAX_ACTIVE_BRANCHES, assertMayStart } from '../src/lib/branch-limit'
import { changedFunctions } from '../src/lib/branch-merge'
import { parseBranchName } from '../src/lib/branches'

beforeEach(() => {
  count.mockReset()
  findUnique.mockReset()
})

describe('branches (spec 014 US4)', () => {
  it('allows three active branches, and a paused one cannot go around that', async () => {
    expect(MAX_ACTIVE_BRANCHES).toBe(3)
    findUnique.mockResolvedValue({ parentId: 'p' })
    count.mockResolvedValue(2)
    await expect(assertMayStart({ id: 'b', status: 'paused' })).resolves.toBeUndefined()
    count.mockResolvedValue(3)
    await expect(assertMayStart({ id: 'b', status: 'paused' })).rejects.toThrow(/3 active branches/)
    // Redeploying a running branch, or resuming an ordinary project, is not limited.
    await expect(assertMayStart({ id: 'b', status: 'active' })).resolves.toBeUndefined()
    findUnique.mockResolvedValue(null)
    await expect(assertMayStart({ id: 'x', status: 'paused' })).resolves.toBeUndefined()
  })

  it('merges only the functions the branch changed', () => {
    const base = { same: '1', edited: '1', parentOnly: '1', both: '1', equal: '1', gone: '1' }
    const branch = { same: '1', edited: '2', parentOnly: '1', both: '2', equal: '2', gone: '2', fresh: '1' }
    const parent = { same: '1', edited: '1', parentOnly: '2', both: '3', equal: '2' }
    expect(changedFunctions(base, branch, parent)).toEqual([
      { name: 'both', change: 'changed', conflict: true },
      { name: 'edited', change: 'changed', conflict: false },
      { name: 'fresh', change: 'new', conflict: false },
      { name: 'gone', change: 'new', conflict: true },
    ])
  })

  it('accepts plain branch names only', () => {
    expect(parseBranchName(' feat/new-table ')).toBe('feat/new-table')
    for (const bad of ['', ' ', '-x', 'a$(id)', 'a\nb', 'x'.repeat(61), null]) {
      expect(() => parseBranchName(bad), String(bad)).toThrow()
    }
  })
})
