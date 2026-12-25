import { execFileSync } from 'node:child_process'
import { createHmac } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { diskLayout, fromDiskLayout, importScope, normalizeFiles, parseJsonc } from '../src/lib/function-files'
import {
  generateDeployKey,
  parseBranch,
  parseDirectory,
  parseRepository,
  pendingMigrations,
  readSupabaseFolder, readVerifyJwt,
  signatureMatches,
} from '../src/lib/github-repo'
import { withoutOuterTransaction } from '../src/lib/tenant-sql'

let dir: string
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'smbt-test-'))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

function put(files: Record<string, string | Buffer>) {
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, name)), { recursive: true })
    writeFileSync(path.join(dir, name), content)
  }
}

describe('repository input (spec 014 US3)', () => {
  it('accepts names and pasted URLs, and nothing that could reach git as an option or a path', () => {
    expect(parseRepository('acme/app')).toBe('acme/app')
    expect(parseRepository('https://github.com/acme/app.git')).toBe('acme/app')
    expect(parseRepository('git@github.com:acme/app.git')).toBe('acme/app')
    for (const bad of ['', 'acme', '-x/app', 'a/..', 'a/b/c', 'a/b c', 'https://evil.test/a/b', 'a/$(id)', null]) {
      expect(() => parseRepository(bad), String(bad)).toThrow()
    }
    expect(parseBranch('feat/x-1')).toBe('feat/x-1')
    for (const bad of ['', '-x', 'a..b', 'a b', 'a:b', '/a', 'a/', 'a.lock']) expect(() => parseBranch(bad), bad).toThrow()
    expect(parseDirectory('./apps/db/supabase/')).toBe('apps/db/supabase')
    for (const bad of ['', '..', '../x', '/etc', 'a/../b', '.git', 'a*']) expect(() => parseDirectory(bad), bad).toThrow()
  })

  it('checks webhook signatures over the exact bytes', () => {
    const body = Buffer.from('{"a":1}')
    const good = `sha256=${createHmac('sha256', 's').update(body).digest('hex')}`
    expect(signatureMatches('s', body, good)).toBe(true)
    expect(signatureMatches('other', body, good)).toBe(false)
    expect(signatureMatches('s', Buffer.from('{"a":2}'), good)).toBe(false)
    for (const bad of [null, '', 'sha256=', good.slice(0, -1)]) expect(signatureMatches('s', body, bad)).toBe(false)
  })

  it('makes keys that OpenSSH reads', () => {
    const key = generateDeployKey('test')
    writeFileSync(path.join(dir, 'key'), key.privateKey, { mode: 0o600 })
    const derived = execFileSync('ssh-keygen', ['-y', '-f', path.join(dir, 'key')]).toString()
    expect(derived.trim().split(' ').slice(0, 2)).toEqual(key.publicKey.split(' ').slice(0, 2))
  })
})

describe('reading a repository', () => {
  it('orders migrations by number, and gives shared code only to functions that use it', async () => {
    put({
      'migrations/20260102_b.sql': 'select 2',
      'migrations/3_a.sql': 'select 1',
      'migrations/readme.md': 'x',
      'functions/_shared/cors.ts': 'export const c = 1',
      'functions/one/index.ts': "import { c } from '../_shared/cors.ts'",
      'functions/two/index.ts': 'x',
      'functions/empty/notes.txt': 'x',
      'config.toml': '[functions.one]\nverify_jwt = false',
    })
    const content = await readSupabaseFolder(dir)
    expect(content.migrations.map((m) => m.version)).toEqual(['3', '20260102'])
    expect(content.functions.map((f) => [f.name, Object.keys(f.files).sort()])).toEqual([
      ['one', ['../_shared/cors.ts', 'index.ts']],
      ['two', ['index.ts']],
    ])
    expect(content.notes.join('\n')).toMatch(/readme\.md[\s\S]*empty/)
    expect(content.functions.map((f) => f.verifyJwt)).toEqual([false, undefined])
  })

  it('reads verify_jwt per function, and counts what it cannot read', () => {
    const { settings, unread } = readVerifyJwt(
      [
        '[api]', 'verify_jwt = false',
        '[functions.a]', '# verify_jwt = true', 'verify_jwt = false # webhook', 'schedule = "* * * * *"',
        '[functions."b-2"]', 'enabled = true', 'verify_jwt=true',
        '[functions.c]', 'verify_jwt = "false"',
        '[auth]', 'x = 1',
      ].join('\r\n')
    )
    expect([...settings]).toEqual([['a', false], ['b-2', true]])
    expect(unread).toBe(2)
    expect(readVerifyJwt('[functions]\na = { verify_jwt = false }')).toEqual({ settings: new Map(), unread: 1 })
  })

  it('stops on anything it would get wrong', async () => {
    put({ 'functions/f/index.ts': 'x', 'functions/f/logo.png': Buffer.from([0x89, 0x50, 0xff, 0]) })
    await expect(readSupabaseFolder(dir)).rejects.toThrow(/logo\.png is not a text file/)
    rmSync(path.join(dir, 'functions'), { recursive: true })
    put({ 'functions/main/index.ts': 'x' })
    await expect(readSupabaseFolder(dir)).rejects.toThrow(/reserved/)
  })

  it('never follows a link', async () => {
    put({ 'functions/f/index.ts': 'x' })
    symlinkSync('/etc/passwd', path.join(dir, 'functions/f/leak.ts'))
    expect(Object.keys((await readSupabaseFolder(dir)).functions[0].files)).toEqual(['index.ts'])
  })

  it('finds what has not run yet, and what is older than the newest that has', () => {
    const all = ['1', '2', '10'].map((version) => ({ version, name: 'x', file: 'x', sql: '' }))
    const { pending, late } = pendingMigrations(all, [{ version: '2', name: 'x' }])
    expect(pending.map((m) => m.version)).toEqual(['1', '10'])
    expect(late.map((m) => m.version)).toEqual(['1'])
  })

  it('runs every file of one number once, whatever was there first', async () => {
    put({ 'migrations/5_b.sql': 'b', 'migrations/5_a.sql': 'a', 'migrations/5_c.sql': 'c', 'migrations/6_d.sql': 'd' })
    const { migrations, notes } = await readSupabaseFolder(dir)
    expect(migrations.map((m) => m.file)).toEqual(['5_a.sql', '5_b.sql', '5_c.sql', '6_d.sql'])
    expect(notes).toEqual(['Same migration number, so they run in this order: 5_a.sql, 5_b.sql, 5_c.sql'])
    const todo = (applied: { version: string; name?: string }[], all = migrations) =>
      pendingMigrations(all, applied).pending.map((m) => `${m.file}=${m.version}`)

    expect(todo([])).toEqual(['5_a.sql=5', '5_b.sql=5_b', '5_c.sql=5_c', '6_d.sql=6'])
    // stopped halfway, and a file that joined a number already used
    expect(todo([{ version: '5', name: 'a' }, { version: '5_b', name: 'b' }])).toEqual(['5_c.sql=5_c', '6_d.sql=6'])
    expect(todo([{ version: '5', name: 'b' }, { version: '6', name: 'd' }])).toEqual(['5_a.sql=5_a', '5_c.sql=5_c'])
    // all done, also after the others were removed or renumbered
    const done = [{ version: '5', name: 'a' }, { version: '5_b', name: 'b' }, { version: '5_c', name: 'c' }, { version: '6', name: 'd' }]
    expect(todo(done)).toEqual([])
    expect(todo(done, migrations.filter((m) => m.name === 'c'))).toEqual([])
    expect(pendingMigrations(migrations, [{ version: '5', name: 'a' }, { version: '6' }]).late.map((m) => m.version)).toEqual(['5_b', '5_c'])
    // nobody can say which file this was
    expect(() => todo([{ version: '5', name: 'old' }])).toThrow(/not clear which one ran/)
    expect(() => todo([{ version: '5' }])).toThrow(/not clear/)
  })
})

describe('function files', () => {
  const files = { 'index.ts': 'a', 'lib/x.ts': 'b', '../_shared/s.ts': 'c' }

  it('keeps shared code inside the function on disk, and reads it back the same', () => {
    const disk = diskLayout('fn', files)
    expect(Object.keys(disk).every((n) => !n.includes('..'))).toBe(true)
    expect(fromDiskLayout('fn', disk)).toEqual(files)
    expect(diskLayout('fn', { 'index.ts': 'a' })).toEqual({ 'index.ts': 'a' })
  })

  it('refuses names that leave the function', () => {
    for (const bad of ['../x.ts', '../../x/y.ts', '/etc/x', 'a/../../b', '.env', '_src/x.ts', 'a//b', '../../_shared/s.ts']) {
      expect(() => normalizeFiles([{ name: 'index.ts', content: 'a' }, { name: bad, content: 'b' }]), bad).toThrow()
    }
    expect(() => normalizeFiles([{ name: 'other.ts', content: 'a' }])).toThrow(/index\.ts/)
  })

  it('points relative imports at the files on disk', () => {
    const config = '{ // comment\n "imports": { "std": "jsr:@std/x", "@/": "./lib/", "s": "../_shared/s.ts", }, }'
    expect(importScope('fn', { ...files, 'deno.json': config })).toEqual({
      std: 'jsr:@std/x',
      '@/': './fn/_src/fn/lib/',
      s: './fn/_src/_shared/s.ts',
    })
    expect(() => importScope('fn', { 'index.ts': 'a', 'deno.json': '{"imports":{"x":"../other/y.ts"}}' })).toThrow()
    expect(parseJsonc('{"u":"https://x/y", /* c */ "a":[1,],}')).toEqual({ u: 'https://x/y', a: [1] })
  })
})

describe('migration files', () => {
  it('drops only a BEGIN and COMMIT around the whole file', () => {
    expect(withoutOuterTransaction('-- x\nBEGIN;\nselect 1;\nCOMMIT;\n').trim()).toBe('-- x\n\nselect 1;')
    const body = 'do $$ begin perform 1; end $$;'
    expect(withoutOuterTransaction(body)).toBe(body)
    expect(withoutOuterTransaction('select 1; commit;')).toBe('select 1; commit;')
  })
})
