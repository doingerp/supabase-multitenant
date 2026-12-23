import { exec } from 'node:child_process'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'

import { EdgeFunctionError } from './edge-function-error'
import {
  ENTRY,
  diskLayout,
  filesSize,
  fromDiskLayout,
  importScope,
  normalizeFiles,
  parseJsonc,
  type FunctionFiles,
} from './function-files'
import { getProjectsBasePath } from './paths'

const execAsync = promisify(exec)

/**
 * Edge functions managed from the panel (#149).
 *
 * The edge runtime's `main` router serves `/functions/v1/<name>` by starting a worker for the
 * folder `volumes/functions/<name>` on each request, so deploying is writing that folder and
 * deleting is removing it. No container restart is needed for a new or changed function.
 */

/** Folders that belong to the runtime, not to the user. */
const RESERVED = new Set(['main'])

export const FUNCTION_NAME = /^[a-z0-9][a-z0-9_-]{0,62}$/

export { EdgeFunctionError }

/** Validate a function name: lowercase letters, digits, `-` and `_`, and never a runtime folder. */
export function assertFunctionName(name: unknown): string {
  if (typeof name !== 'string' || !FUNCTION_NAME.test(name)) {
    throw new EdgeFunctionError(
      'Function names use lowercase letters, digits, "-" and "_", start with a letter or digit, and are at most 63 characters'
    )
  }
  if (RESERVED.has(name)) throw new EdgeFunctionError(`"${name}" is reserved by the edge runtime`)
  return name
}

export function functionsDir(slug: string): string {
  return path.join(getProjectsBasePath(), slug, 'docker', 'volumes', 'functions')
}

export interface EdgeFunctionInfo {
  name: string
  updatedAt: string
  sizeBytes: number
}

export interface DeployedFunction extends EdgeFunctionInfo {
  /** An earlier version existed, so running workers may still hold it. */
  replaced: boolean
}

export async function listFunctions(slug: string): Promise<EdgeFunctionInfo[]> {
  const dir = functionsDir(slug)
  let entries: import('node:fs').Dirent[]
  try {
    entries = await fs.readdir(dir, { withFileTypes: true })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
  const out: EdgeFunctionInfo[] = []
  for (const entry of entries) {
    if (!entry.isDirectory() || RESERVED.has(entry.name) || !FUNCTION_NAME.test(entry.name)) continue
    const index = path.join(dir, entry.name, 'index.ts')
    try {
      const stat = await fs.stat(index)
      const sizeBytes = await folderSize(path.join(dir, entry.name))
      out.push({ name: entry.name, updatedAt: stat.mtime.toISOString(), sizeBytes })
    } catch {
      // A folder without index.ts is not a deployable function.
    }
  }
  return out.sort((a, b) => a.name.localeCompare(b.name))
}

/** Regular files under a folder, as `/`-separated paths. Links and hidden files are left out. */
async function walk(dir: string, prefix = ''): Promise<string[]> {
  const out: string[] = []
  for (const entry of await fs.readdir(path.join(dir, prefix), { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue
    const name = prefix ? `${prefix}/${entry.name}` : entry.name
    if (entry.isDirectory()) out.push(...(await walk(dir, name)))
    else if (entry.isFile()) out.push(name)
  }
  return out
}

async function folderSize(dir: string): Promise<number> {
  const sizes = await Promise.all((await walk(dir)).map(async (f) => (await fs.stat(path.join(dir, f))).size))
  return sizes.reduce((a, b) => a + b, 0)
}

/** All files of a deployed function, named as they were deployed. */
export async function readFunctionFiles(slug: string, name: string): Promise<FunctionFiles> {
  assertFunctionName(name)
  const dir = path.join(functionsDir(slug), name)
  const exists = await fs.access(path.join(dir, ENTRY)).then(() => true).catch(() => false)
  if (!exists) throw new EdgeFunctionError(`Function "${name}" does not exist`, 404)
  const disk: FunctionFiles = {}
  for (const file of await walk(dir)) disk[file] = await fs.readFile(path.join(dir, file), 'utf8')
  return fromDiskLayout(name, disk)
}

export async function readFunctionSource(slug: string, name: string): Promise<string> {
  return (await readFunctionFiles(slug, name))[ENTRY]
}

/** Set or remove a function's scope in the import map the runtime uses for all functions. */
async function writeImportScope(slug: string, name: string, scope: Record<string, string> | null): Promise<void> {
  const file = path.join(functionsDir(slug), 'deno.jsonc')
  const text = await fs.readFile(file, 'utf8').catch((error) => {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return '{}'
    throw error
  })
  const key = `./${name}/`
  let config: Record<string, unknown>
  try {
    config = parseJsonc(text)
  } catch {
    if (!scope && !text.includes(key)) return
    throw new EdgeFunctionError('functions/deno.jsonc on the server is not valid JSON', 500)
  }
  const scopes = { ...(config.scopes as Record<string, unknown> | undefined) }
  if (JSON.stringify(scopes[key] ?? null) === JSON.stringify(scope)) return
  if (scope) scopes[key] = scope
  else delete scopes[key]
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`
  await fs.writeFile(tmp, `${JSON.stringify({ ...config, scopes }, null, 2)}\n`, { mode: 0o644 })
  await fs.rename(tmp, file)
}

/** Projects made from an older Supabase copy have a runtime router without an import map. */
async function assertImportMapUsed(slug: string): Promise<void> {
  const router = await fs.readFile(path.join(functionsDir(slug), 'main', ENTRY), 'utf8').catch(() => '')
  if (!router.includes('deno.jsonc')) {
    throw new EdgeFunctionError(
      "This project's function runtime is too old to use imports from a deno.json. Import packages by URL, npm: or jsr: in the code."
    )
  }
}

/**
 * Write (create or replace) a function, swapping its whole folder in one step. This keeps no
 * history: callers that change live code use `deployFunctionVersion` in `function-versions.ts`.
 */
export async function deployFunction(
  slug: string,
  name: string,
  input: string | FunctionFiles
): Promise<DeployedFunction> {
  assertFunctionName(name)
  const files = normalizeFiles(
    typeof input === 'string'
      ? [{ name: ENTRY, content: input }]
      : Object.entries(input).map(([file, content]) => ({ name: file, content }))
  )
  const scope = importScope(name, files)
  if (scope) await assertImportMapUsed(slug)

  const base = functionsDir(slug)
  const target = path.join(base, name)
  const id = `${process.pid}-${Date.now()}`
  const fresh = path.join(base, `.new-${name}-${id}`)
  const old = path.join(base, `.old-${name}-${id}`)
  await fs.mkdir(base, { recursive: true })
  let replaced = false
  try {
    for (const [file, content] of Object.entries(diskLayout(name, files))) {
      const full = path.join(fresh, file)
      await fs.mkdir(path.dirname(full), { recursive: true })
      await fs.writeFile(full, content, { mode: 0o644 })
    }
    try {
      await fs.rename(target, old)
      replaced = true
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
    try {
      await fs.rename(fresh, target)
      await writeImportScope(slug, name, scope)
    } catch (error) {
      await fs.rm(target, { recursive: true, force: true })
      if (replaced) await fs.rename(old, target)
      throw error
    }
  } finally {
    await fs.rm(fresh, { recursive: true, force: true })
    await fs.rm(old, { recursive: true, force: true })
  }
  const stat = await fs.stat(path.join(target, ENTRY))
  return { name, updatedAt: stat.mtime.toISOString(), sizeBytes: filesSize(files), replaced }
}

/**
 * Drop every running worker so a replaced or deleted function stops serving its old code.
 *
 * The runtime's `main` router reuses a function's worker for up to a minute (no `forceCreate`),
 * so without this a deleted function keeps answering and a redeploy keeps the old code. A new
 * function needs no restart. Best-effort: a project with the functions service off has nothing
 * to restart.
 */
export async function restartFunctionsRuntime(slug: string): Promise<boolean> {
  const container = `${slug}-edge-functions`
  try {
    await execAsync(`docker restart --time 5 ${container}`, { timeout: 60000 })
  } catch {
    return false
  }
  for (let i = 0; i < 30; i++) {
    try {
      const { stdout } = await execAsync(
        `docker inspect --format '{{.State.Status}}|{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}' ${container}`,
        { timeout: 10000 }
      )
      const [status, health] = stdout.trim().split('|')
      if (status === 'running' && (health === 'healthy' || health === 'none')) return true
    } catch {
      // keep waiting
    }
    await new Promise((r) => setTimeout(r, 1000))
  }
  return true
}

export async function deleteFunction(slug: string, name: string): Promise<void> {
  assertFunctionName(name)
  const dir = path.join(functionsDir(slug), name)
  try {
    await fs.access(path.join(dir, 'index.ts'))
  } catch {
    throw new EdgeFunctionError(`Function "${name}" does not exist`, 404)
  }
  await fs.rm(dir, { recursive: true, force: true })
  await writeImportScope(slug, name, null)
}

/**
 * Recent log lines from the project's edge runtime that mention this function.
 * The runtime names the function's folder when it boots a worker and when the worker logs.
 */
export function linesForFunction(log: string, name: string, limit = 50): string[] {
  const needle = new RegExp(`(^|[^a-z0-9_-])${name.replace(/[-]/g, '\\-')}([^a-z0-9_-]|$)`)
  return log
    .split('\n')
    .filter((line) => line.trim() !== '' && needle.test(line))
    .slice(-limit)
}

export async function functionLogs(slug: string, name: string, limit = 50): Promise<string[]> {
  assertFunctionName(name)
  try {
    const { stdout, stderr } = await execAsync(
      `docker logs --tail 2000 --timestamps ${slug}-edge-functions`,
      { timeout: 15000, maxBuffer: 8 * 1024 * 1024 }
    )
    return linesForFunction(`${stdout}\n${stderr}`, name, limit)
  } catch {
    return []
  }
}
