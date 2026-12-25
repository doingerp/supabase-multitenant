import { spawn } from 'node:child_process'
import { createHmac, generateKeyPairSync, randomBytes, timingSafeEqual } from 'node:crypto'
import { isUtf8 } from 'node:buffer'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { EdgeFunctionError } from './edge-function-error'
import { FUNCTION_NAME } from './edge-functions'
import { importScope, normalizeFiles, type FunctionFiles, reachableShared } from './function-files'
import { writeSecretFile } from './secret-file'

/** Reading a project's GitHub repository (spec 014 US3). Nothing here changes a project. */

export class GithubError extends Error {
  constructor(
    message: string,
    readonly status = 400
  ) {
    super(message)
    this.name = 'GithubError'
  }
}

// ---------------------------------------------------------------------------
// Input
// ---------------------------------------------------------------------------

/** `owner/name`, also from a pasted GitHub URL. */
export function parseRepository(input: unknown): string {
  const text = String(input ?? '')
    .trim()
    .replace(/^(https?:\/\/(www\.)?github\.com\/|git@github\.com:)/i, '')
    .replace(/\/+$/, '')
    .replace(/\.git$/, '')
  if (!/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/(?!\.{1,2}$)[A-Za-z0-9._-]{1,100}$/.test(text)) {
    throw new GithubError('Enter the repository as owner/name')
  }
  return text
}

export function parseBranch(input: unknown): string {
  const text = String(input ?? '').trim()
  const valid =
    /^[A-Za-z0-9_][A-Za-z0-9._/#+-]{0,199}$/.test(text) && !/\.\.|\/\/|\/\.|\.lock(\/|$)|[./]$/.test(text)
  if (!valid) throw new GithubError('Enter a valid branch name')
  return text
}

export function parseDirectory(input: unknown): string {
  const text = String(input ?? '').trim().replace(/^(\.\/)+|\/+$/g, '')
  const valid = text.length <= 200 && text.split('/').every((p) => /^[A-Za-z0-9_][A-Za-z0-9._-]*$/.test(p))
  if (!valid) throw new GithubError('Enter the folder that holds migrations and functions, such as supabase')
  return text
}

/** Check GitHub's `X-Hub-Signature-256` over the exact bytes received. */
export function signatureMatches(secret: string, body: Buffer, header: string | null): boolean {
  if (!header) return false
  const expected = Buffer.from(`sha256=${createHmac('sha256', secret).update(body).digest('hex')}`)
  const given = Buffer.from(header)
  return given.length === expected.length && timingSafeEqual(given, expected)
}

// ---------------------------------------------------------------------------
// Deploy key
// ---------------------------------------------------------------------------

function sshString(value: string | Buffer): Buffer {
  const data = Buffer.from(value as string)
  const length = Buffer.alloc(4)
  length.writeUInt32BE(data.length)
  return Buffer.concat([length, data])
}

/** A new ed25519 key pair in OpenSSH's formats, which Node cannot export itself. */
export function generateDeployKey(comment: string): { publicKey: string; privateKey: string } {
  const jwk = generateKeyPairSync('ed25519').privateKey.export({ format: 'jwk' })
  const pub = Buffer.from(jwk.x as string, 'base64url')
  const seed = Buffer.from(jwk.d as string, 'base64url')
  const blob = Buffer.concat([sshString('ssh-ed25519'), sshString(pub)])
  const check = randomBytes(4)
  let secret = Buffer.concat([check, check, blob, sshString(Buffer.concat([seed, pub])), sshString(comment)])
  const padding = (8 - (secret.length % 8)) % 8
  secret = Buffer.concat([secret, Buffer.from(Array.from({ length: padding }, (_, i) => i + 1))])
  const file = Buffer.concat([
    Buffer.from('openssh-key-v1\0'),
    sshString('none'),
    sshString('none'),
    sshString(''),
    Buffer.from([0, 0, 0, 1]),
    sshString(blob),
    sshString(secret),
  ])
  const body = file.toString('base64').replace(/(.{70})/g, '$1\n').trimEnd()
  return {
    publicKey: `ssh-ed25519 ${blob.toString('base64')} ${comment}`,
    privateKey: `-----BEGIN OPENSSH PRIVATE KEY-----\n${body}\n-----END OPENSSH PRIVATE KEY-----\n`,
  }
}

// ---------------------------------------------------------------------------
// Fetch
// ---------------------------------------------------------------------------

/** From https://api.github.com/meta. Pinned, so a fetch cannot be answered by anyone else. */
const GITHUB_HOST_KEY =
  'github.com ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl\n'

function explainGitError(stderr: string, branch: string): string {
  if (/Permission denied \(publickey|Repository not found|does not exist/i.test(stderr)) {
    return 'GitHub refused access. Add the deploy key to the repository, and check the repository name.'
  }
  if (/couldn't find remote ref/i.test(stderr)) return `The repository has no branch "${branch}"`
  if (/Could not resolve|timed out|Connection refused|unreachable/i.test(stderr)) {
    return 'GitHub could not be reached over SSH (port 22) from this server'
  }
  return `Git failed: ${stderr.trim().split('\n').slice(-3).join(' ').slice(0, 300)}`
}

function git(args: string[], cwd: string, env: NodeJS.ProcessEnv): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn('git', args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'], timeout: 120_000 })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (c) => (stdout += String(c)))
    child.stderr.on('data', (c) => (stderr = (stderr + String(c)).slice(-8000)))
    child.on('error', reject)
    child.on('close', (code) => resolve({ code: code ?? 1, stdout, stderr: code === null ? 'timed out' : stderr }))
  })
}

export interface RepositoryRef {
  repository: string
  branch: string
  directory: string
  privateKey: string
}

export interface Checkout {
  commitSha: string
  commitMessage: string
  content: RepositoryContent
}

/** Fetch the branch's newest commit, read the Supabase folder, and remove every trace again. */
export async function readRepository(ref: RepositoryRef): Promise<Checkout> {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'smbt-git-'))
  try {
    const key = path.join(tmp, 'key')
    const hosts = path.join(tmp, 'known_hosts')
    const work = path.join(tmp, 'work')
    await writeSecretFile(key, ref.privateKey)
    await fs.writeFile(hosts, GITHUB_HOST_KEY)
    await fs.mkdir(work)
    const env: NodeJS.ProcessEnv = {
      NODE_ENV: process.env.NODE_ENV,
      PATH: process.env.PATH,
      HOME: tmp,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_TERMINAL_PROMPT: '0',
      GIT_ALLOW_PROTOCOL: 'ssh',
      GIT_SSH_COMMAND:
        `ssh -F /dev/null -i "${key}" -o IdentitiesOnly=yes -o BatchMode=yes -o ConnectTimeout=15 ` +
        `-o StrictHostKeyChecking=yes -o UserKnownHostsFile="${hosts}" -o GlobalKnownHostsFile=/dev/null`,
    }
    const run = async (...args: string[]) => {
      const result = await git(args, work, env)
      if (result.code !== 0) throw new GithubError(explainGitError(result.stderr, ref.branch), 502)
      return result.stdout
    }
    await run('init', '-q')
    // Links are checked out as plain text, so a repository cannot point at files on this server.
    await run('config', 'core.symlinks', 'false')
    await run('remote', 'add', 'origin', `git@github.com:${ref.repository}.git`)
    await run('sparse-checkout', 'set', '--no-cone', `/${ref.directory}/`)
    await run('fetch', '-q', '--depth', '1', '--no-tags', '--filter=blob:none', 'origin', `refs/heads/${ref.branch}`)
    await run('checkout', '-q', '--detach', 'FETCH_HEAD')
    const [commitSha, commitMessage] = (await run('log', '-1', '--format=%H%n%s')).split('\n')
    const folder = path.join(work, ref.directory)
    const found = await fs.stat(folder).then((s) => s.isDirectory()).catch(() => false)
    if (!found) throw new GithubError(`The branch "${ref.branch}" has no folder "${ref.directory}"`)
    const content = await readSupabaseFolder(folder)
    return { commitSha, commitMessage: commitMessage.slice(0, 500), content }
  } finally {
    await fs.rm(tmp, { recursive: true, force: true })
  }
}

// ---------------------------------------------------------------------------
// Content
// ---------------------------------------------------------------------------

export interface Migration {
  version: string
  name: string
  file: string
  sql: string
}

export interface RepositoryContent {
  migrations: Migration[]
  /** `verifyJwt` only when config.toml sets it. */
  functions: { name: string; files: FunctionFiles; verifyJwt?: boolean }[]
  /** seed.sql, run once in a new branch and never in the main project. */
  seed: string | null
  /** Things in the folder the panel does not use, to be shown rather than dropped silently. */
  notes: string[]
}

async function entries(dir: string) {
  try {
    return (await fs.readdir(dir, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
}

/** Read a source file, refusing what would be damaged by handling it as text. */
async function readText(full: string, label: string): Promise<string> {
  const { size } = await fs.stat(full)
  if (size > 4 * 1024 * 1024) throw new GithubError(`${label} is larger than 4 MiB`)
  const data = await fs.readFile(full)
  if (data.includes(0) || !isUtf8(data)) throw new GithubError(`${label} is not a text file`)
  return data.toString('utf8')
}

async function readFolder(dir: string, prefix: string): Promise<{ name: string; content: string }[]> {
  const out: { name: string; content: string }[] = []
  for (const entry of await entries(dir)) {
    if (entry.name.startsWith('.') || entry.name === 'node_modules') continue
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) out.push(...(await readFolder(full, `${prefix}${entry.name}/`)))
    else if (entry.isFile()) {
      out.push({ name: `${prefix}${entry.name}`, content: await readText(full, `${prefix}${entry.name}`) })
    }
  }
  return out
}

/**
 * The verify_jwt lines of config.toml, in the form Supabase's CLI writes. Lines in another form are
 * counted, not guessed: those functions keep their setting, or are checked if they are new.
 */
export function readVerifyJwt(config: string): { settings: Map<string, boolean>; unread: number } {
  const settings = new Map<string, boolean>()
  let unread = 0
  let fn: string | null = null
  for (const line of config.split(/\r?\n/)) {
    if (/^\s*#/.test(line)) continue
    if (/^\s*\[/.test(line)) {
      const header = /^\s*\[\s*functions\s*\.\s*(?:"([^"]+)"|'([^']+)'|([\w-]+))\s*\]\s*(?:#.*)?$/.exec(line)
      fn = header ? (header[1] ?? header[2] ?? header[3]) : null
    }
    if (!/\bverify_jwt\b/.test(line.replace(/#.*$/, ''))) continue
    const value = /^\s*verify_jwt\s*=\s*(true|false)\s*(?:#.*)?$/.exec(line)
    if (fn && value) settings.set(fn, value[1] === 'true')
    else unread++
  }
  return { settings, unread }
}

/** Read and check everything before anything is deployed, so a bad file stops the whole deploy. */
export async function readSupabaseFolder(dir: string): Promise<RepositoryContent> {
  const content: RepositoryContent = { migrations: [], functions: [], seed: null, notes: [] }

  for (const entry of await entries(path.join(dir, 'migrations'))) {
    if (!entry.isFile() || entry.name.startsWith('.')) continue
    const match = /^(\d{1,20})_(.+)\.sql$/.exec(entry.name)
    if (!match) {
      content.notes.push(`Ignored migrations/${entry.name}: the name is not <number>_<name>.sql`)
      continue
    }
    const [, version, name] = match
    const sql = await readText(path.join(dir, 'migrations', entry.name), `migrations/${entry.name}`)
    content.migrations.push({ version, name, file: entry.name, sql })
  }
  // Files with the same number run in the order of their names.
  content.migrations.sort((a, b) =>
    a.version === b.version ? (a.file < b.file ? -1 : 1) : BigInt(a.version) < BigInt(b.version) ? -1 : 1
  )
  const twins = new Map<string, string[]>()
  for (const m of content.migrations) twins.set(m.version, [...(twins.get(m.version) ?? []), m.file])
  for (const files of twins.values()) {
    if (files.length > 1) content.notes.push(`Same migration number, so they run in this order: ${files.join(', ')}`)
  }

  const root = path.join(dir, 'functions')
  const folders = (await entries(root)).filter((e) => e.isDirectory() && !e.name.startsWith('.'))
  // Supabase's convention: folders starting with an underscore hold shared code.
  const shared = (
    await Promise.all(
      folders.filter((e) => e.name.startsWith('_')).map((e) => readFolder(path.join(root, e.name), `../${e.name}/`))
    )
  ).flat()
  for (const { name } of folders.filter((e) => !e.name.startsWith('_'))) {
    const own = await readFolder(path.join(root, name), '')
    if (!own.some((f) => f.name === 'index.ts')) {
      content.notes.push(`Ignored functions/${name}: it has no index.ts`)
      continue
    }
    if (!FUNCTION_NAME.test(name) || name === 'main') {
      throw new GithubError(`functions/${name}: use lowercase letters, digits, "-" and "_"; "main" is reserved`)
    }
    try {
      const files = normalizeFiles([...own, ...reachableShared(own, shared)])
      importScope(name, files)
      content.functions.push({ name, files })
    } catch (error) {
      if (error instanceof EdgeFunctionError) throw new GithubError(`functions/${name}: ${error.message}`)
      throw error
    }
  }

  for (const file of ['deno.json', 'deno.jsonc', 'import_map.json']) {
    const exists = await fs.access(path.join(root, file)).then(() => true).catch(() => false)
    if (exists) content.notes.push(`Ignored functions/${file}: put imports in a deno.json in each function's folder`)
  }
  if ((await entries(dir)).some((e) => e.isFile() && e.name === 'seed.sql')) {
    content.seed = await readText(path.join(dir, 'seed.sql'), 'seed.sql')
  }
  const config = await fs.readFile(path.join(dir, 'config.toml'), 'utf8').catch(() => '')
  const jwt = readVerifyJwt(config)
  for (const fn of content.functions) fn.verifyJwt = jwt.settings.get(fn.name)
  if (jwt.unread) {
    content.notes.push(
      `Could not read ${jwt.unread} verify_jwt line(s) in config.toml: write them as [functions.<name>] and verify_jwt = true or false`
    )
  }
  return content
}

/**
 * Migrations not in the project's history yet, in the order they run.
 *
 * The history holds one row per number, but people do give two files the same number. The first one that
 * runs is recorded under the number, as the Supabase CLI does, and every other one as `<number>_<name>`.
 * `version` in the result is what to record.
 */
export function pendingMigrations(
  all: Migration[],
  applied: { version: string; name?: string | null }[]
): { pending: Migration[]; late: Migration[] } {
  const history = new Map(applied.map((m) => [m.version, m.name ?? '']))
  const groups = new Map<string, Migration[]>()
  for (const m of all) groups.set(m.version, [...(groups.get(m.version) ?? []), m])

  const pending: Migration[] = []
  for (const [version, files] of groups) {
    const own = (m: Migration) => `${version}_${m.name}`
    if (files.length === 1) {
      if (!history.has(version) && !history.has(own(files[0]))) pending.push(files[0])
      continue
    }
    const recorded = history.get(version)
    if (recorded !== undefined && !files.some((m) => m.name === recorded)) {
      throw new GithubError(
        `Migration ${version} was already applied under the name "${recorded}", but the files with this number are ` +
          `${files.map((m) => m.file).join(' and ')}. It is not clear which one ran: give the file that ran its old name again`
      )
    }
    let free = recorded === undefined
    for (const m of files) {
      if (m.name === recorded || history.has(own(m))) continue
      pending.push(free ? m : { ...m, version: own(m) })
      free = false
    }
  }

  const number = (version: string) => BigInt(/^\d+/.exec(version)?.[0] ?? 0)
  const newest = applied.reduce((max, m) => (number(m.version) > max ? number(m.version) : max), BigInt(0))
  return { pending, late: pending.filter((m) => number(m.version) < newest) }
}
