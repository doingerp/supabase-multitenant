import { promises as fs } from 'node:fs'
import path from 'node:path'

import { prisma } from './db'
import { EdgeFunctionError, assertFunctionName, functionsDir } from './edge-functions'

/**
 * Whether the runtime checks a caller's JWT, per function, as on Supabase Cloud.
 *
 * Supabase's self-hosted router has one switch for all functions. The panel adds a few lines to the
 * project's copy of it, which read `.verify-jwt/<name>` on every request, so a change needs no
 * restart. The files are outside the functions' own folders because those are swapped on a deploy.
 * A function without a file follows the project's FUNCTIONS_VERIFY_JWT, as before.
 */
const SETTINGS = '.verify-jwt'

const ANCHOR = "if (req.method !== 'OPTIONS' && VERIFY_JWT) {"
const PATCHED = "if (req.method !== 'OPTIONS' && (await mustVerifyJwt(service_name))) {"
const SERVE = /^Deno\.serve\(/m
const HELPER = `// Added by the panel: each function has its own setting. Anything unreadable counts as on.
async function mustVerifyJwt(name: string | undefined): Promise<boolean> {
  if (!name || name === 'main') return VERIFY_JWT
  if (name.startsWith('.')) return true
  try {
    return (await Deno.readTextFile(\`/home/deno/functions/${SETTINGS}/\${name}\`)).trim() !== 'false'
  } catch (e) {
    return e instanceof Deno.errors.NotFound ? VERIFY_JWT : true
  }
}

`

/** The router with a check per function, or null when it is not a version the panel knows. */
export function patchRouter(source: string): string | null {
  if (source.includes(PATCHED)) return source
  const known = source.split(ANCHOR).length === 2 && SERVE.test(source) && /\bservice_name\b/.test(source.split(ANCHOR)[0])
  if (!known) return null
  return source.replace(ANCHOR, () => PATCHED).replace(SERVE, (serve) => HELPER + serve)
}

async function writeAtomic(file: string, content: string): Promise<void> {
  const tmp = path.join(path.dirname(file), `.tmp-${process.pid}-${Date.now()}`)
  await fs.writeFile(tmp, content, { mode: 0o644 })
  await fs.rename(tmp, file)
}

/** Patch the project's router if needed. True when it changed, so the runtime must restart. */
export async function ensureJwtRouter(slug: string): Promise<boolean> {
  const file = path.join(functionsDir(slug), 'main', 'index.ts')
  const source = await fs.readFile(file, 'utf8').catch((error) => {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  })
  if (source === null) return false
  const patched = patchRouter(source)
  if (patched === null) {
    throw new EdgeFunctionError("This project's function runtime does not support a JWT setting per function", 409)
  }
  if (patched === source) return false
  await writeAtomic(file, patched)
  return true
}

/** The function's own setting, or null when it follows the project's. */
export async function readJwtSetting(slug: string, name: string): Promise<boolean | null> {
  assertFunctionName(name)
  try {
    return (await fs.readFile(path.join(functionsDir(slug), SETTINGS, name), 'utf8')).trim() !== 'false'
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
}

/** Save the function's own setting. True when the runtime must restart to follow it. */
export async function writeJwtSetting(slug: string, name: string, verify: boolean): Promise<boolean> {
  assertFunctionName(name)
  const restart = await ensureJwtRouter(slug)
  const dir = path.join(functionsDir(slug), SETTINGS)
  await fs.mkdir(dir, { recursive: true })
  await writeAtomic(path.join(dir, name), `${verify}\n`)
  return restart
}

/** What applies to a function now: its own setting, else the project's. */
export async function verifiesJwt(project: { id: string; slug: string }, name: string): Promise<boolean> {
  const own = await readJwtSetting(project.slug, name)
  if (own !== null) return own
  const row = await prisma.projectEnvVar.findFirst({
    where: { projectId: project.id, key: 'FUNCTIONS_VERIFY_JWT' },
    select: { value: true },
  })
  return row?.value === 'true'
}

/**
 * The setting a deploy should save; null leaves the function without one of its own.
 * A new function is checked unless told otherwise. A file left by a deleted function counts only
 * when that function is restored, never for a new one with the same name.
 */
export function jwtSettingForDeploy(input: {
  asked: boolean | undefined
  own: boolean | null
  live: boolean
  restore: boolean
}): boolean | null {
  if (input.asked !== undefined) return input.asked
  if (input.live) return input.own
  return (input.restore ? input.own : null) ?? true
}
