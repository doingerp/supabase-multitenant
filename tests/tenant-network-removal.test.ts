import { beforeEach, describe, expect, it, vi } from 'vitest'

const calls: string[] = []
let failRm: string | null = null

vi.mock('child_process', async (original) => {
  const actual = await original<typeof import('child_process')>()
  const exec = (command: string, options: unknown, callback?: (e: Error | null, r?: unknown) => void) => {
    const done = (typeof options === 'function' ? options : callback) as (e: Error | null, r?: unknown) => void
    calls.push(command)
    if (failRm && command.startsWith('docker network rm')) return done(new Error(failRm))
    done(null, { stdout: '', stderr: '' })
  }
  return { ...actual, exec, default: { ...actual, exec } }
})

const { disconnectTenantNetwork, removeTenantNetwork } = await import('@/lib/tenant-gateway-apply')

describe('removeTenantNetwork', () => {
  beforeEach(() => {
    calls.length = 0
    failRm = null
  })

  it('removes the network of the project after the gateway has left it', async () => {
    await disconnectTenantNetwork('shop-1')
    await removeTenantNetwork('shop-1')
    expect(calls).toHaveLength(2)
    expect(calls[0]).toContain('docker network disconnect')
    expect(calls[1]).toBe('docker network rm shop-1_default')
  })

  it('accepts a network that is already gone, and reports any other failure', async () => {
    failRm = 'Error response from daemon: network shop-1_default not found'
    await expect(removeTenantNetwork('shop-1')).resolves.toBeUndefined()
    failRm = 'network shop-1_default has active endpoints'
    await expect(removeTenantNetwork('shop-1')).rejects.toThrow(/active endpoints/)
  })
})
