import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../src/lib/db', () => ({ prisma: {} }))

import { functionsDir, listFunctions } from '../src/lib/edge-functions'
import { jwtSettingForDeploy, patchRouter, readJwtSetting, writeJwtSetting } from '../src/lib/function-jwt'
import { ENV_DATA_PATH, ENV_MODE } from '../src/lib/paths'

const ROUTER = `const VERIFY_JWT = Deno.env.get('VERIFY_JWT') === 'true'

Deno.serve({ onError }, async (req: Request) => {
  const service_name = path_parts[1]
  if (req.method !== 'OPTIONS' && VERIFY_JWT) {
    check()
  }
})
`

describe('JWT setting per function', () => {
  let main: string
  beforeEach(() => {
    process.env[ENV_MODE] = 'production'
    process.env[ENV_DATA_PATH] = mkdtempSync(path.join(os.tmpdir(), 'jwt-'))
    main = path.join(functionsDir('p-1'), 'main', 'index.ts')
    mkdirSync(path.dirname(main), { recursive: true })
    writeFileSync(main, ROUTER)
  })

  it('patches the router once, and refuses one it does not know', () => {
    const patched = patchRouter(ROUTER) as string
    expect(patched).toContain('await mustVerifyJwt(service_name)')
    expect(patched).not.toContain('&& VERIFY_JWT) {')
    expect(patchRouter(patched)).toBe(patched)
    expect(patchRouter('Deno.serve(() => new Response())')).toBeNull()
  })

  it('saves the setting, and asks for a restart only when the router changed', async () => {
    expect(await readJwtSetting('p-1', 'hook')).toBeNull()
    expect(await writeJwtSetting('p-1', 'hook', false)).toBe(true)
    expect(await readJwtSetting('p-1', 'hook')).toBe(false)
    expect(await writeJwtSetting('p-1', 'hook', true)).toBe(false)
    expect(await readJwtSetting('p-1', 'hook')).toBe(true)
    expect(readFileSync(main, 'utf8')).toContain('mustVerifyJwt')
    expect(await listFunctions('p-1')).toEqual([])
  })

  it('changes nothing when the router is unknown', async () => {
    writeFileSync(main, 'other')
    await expect(writeJwtSetting('p-1', 'hook', false)).rejects.toMatchObject({ status: 409 })
    expect(await readJwtSetting('p-1', 'hook')).toBeNull()
  })

  it('checks new functions, keeps live ones as they are, and ignores what a deleted one left', () => {
    const pick = (asked: boolean | undefined, own: boolean | null, live: boolean, restore = false) =>
      jwtSettingForDeploy({ asked, own, live, restore })
    expect(pick(undefined, null, false)).toBe(true)
    expect(pick(undefined, false, false)).toBe(true)
    expect(pick(undefined, false, false, true)).toBe(false)
    expect(pick(undefined, null, false, true)).toBe(true)
    expect(pick(undefined, null, true)).toBeNull()
    expect(pick(undefined, false, true)).toBe(false)
    expect(pick(false, true, true)).toBe(false)
  })
})
