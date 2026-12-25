import fs from 'node:fs/promises'
import path from 'node:path'

import {
  type MethodView,
  type ProviderInput,
  type ProviderView,
  ensureAuthProviderEnv,
  methodEnvEntry,
  methodViews,
  providerEnvEntries,
  providerKeys,
  providerViews,
  validateProviderInput,
} from '@/lib/auth-providers'
import { prisma } from '@/lib/db'
import { mergeEnvFile } from '@/lib/env-file'
import { getProjectsBasePath } from '@/lib/paths'
import { FAKE_MAILER_HOST } from '@/lib/platform-smtp'
import { recreateServices } from '@/lib/service-groups'

/**
 * A project's social sign-in providers: read from, and applied to, the project's own environment.
 *
 * Unlike the AI key (which Studio never needs to hold), GoTrue reads its provider secret from its own
 * environment, so the secret has to live in the project's `.env`. It is never returned to a client.
 */

async function projectEnv(projectId: string): Promise<{ slug: string; env: Record<string, string> } | null> {
  const project = await prisma.project.findUnique({
    where: { id: projectId },
    select: { slug: true, envVars: { select: { key: true, value: true } } },
  })
  if (!project) return null
  return { slug: project.slug, env: Object.fromEntries(project.envVars.map((e) => [e.key, e.value])) }
}

export interface AuthSettings {
  providers: ProviderView[]
  methods: MethodView[]
  /** False while the project still has the placeholder mail server, which delivers nothing. */
  mailReady: boolean
}

function settingsFrom(env: Record<string, string>): AuthSettings {
  return {
    providers: providerViews(env, env.API_EXTERNAL_URL ?? ''),
    methods: methodViews(env),
    mailReady: Boolean(env.SMTP_HOST) && env.SMTP_HOST !== FAKE_MAILER_HOST,
  }
}

export async function readAuthSettings(projectId: string): Promise<AuthSettings | null> {
  const found = await projectEnv(projectId)
  return found && settingsFrom(found.env)
}

export type AuthWrite = { method: string; enabled: boolean } | ProviderInput

/** The body both routes accept, or null when it is not usable. */
export function parseAuthWrite(body: unknown): AuthWrite | null {
  const b = body as Record<string, unknown> | null
  if (!b || typeof b.enabled !== 'boolean') return null
  if (typeof b.method === 'string') return { method: b.method, enabled: b.enabled }
  if (typeof b.provider !== 'string') return null
  return {
    provider: b.provider,
    enabled: b.enabled,
    clientId: typeof b.clientId === 'string' ? b.clientId : undefined,
    secret: typeof b.secret === 'string' && b.secret ? b.secret : undefined,
    url: typeof b.url === 'string' ? b.url : undefined,
  }
}

export type SaveAuthResult =
  | ({ ok: true; recreated: string[] } & AuthSettings)
  | { ok: false; error: string; status: number }

export async function saveAuthSetting(projectId: string, input: AuthWrite): Promise<SaveAuthResult> {
  const found = await projectEnv(projectId)
  if (!found) return { ok: false, error: 'No such project', status: 404 }

  const apiUrl = found.env.API_EXTERNAL_URL
  if (!apiUrl) {
    return { ok: false, error: 'This project has no public API URL yet; deploy it first.', status: 409 }
  }

  let entries: Record<string, string | null>
  if ('method' in input) {
    const entry = methodEnvEntry(input.method, input.enabled)
    if (!entry) return { ok: false, error: `Unknown sign-in method "${input.method}"`, status: 400 }
    if (input.method === 'phone' && input.enabled) {
      return { ok: false, error: 'Phone sign-in needs an SMS service, which this panel cannot connect yet.', status: 400 }
    }
    entries = entry
  } else {
    const keys = providerKeys(input.provider)
    const invalid = validateProviderInput(input, {
      hasSecret: Boolean(found.env[keys.secret]),
      hasClientId: Boolean(found.env[keys.clientId]),
      hasUrl: Boolean(found.env[keys.url]),
    })
    if (invalid) return { ok: false, error: invalid, status: 400 }
    entries = providerEnvEntries(input, apiUrl)
  }

  // The database is the panel's record; the file is what Docker reads. Both, so they cannot drift.
  for (const [key, value] of Object.entries(entries)) {
    if (value === null) continue
    await prisma.projectEnvVar.upsert({
      where: { projectId_key: { projectId, key } },
      update: { value },
      create: { projectId, key, value },
    })
  }

  const dockerDir = path.join(getProjectsBasePath(), found.slug, 'docker')
  await mergeEnvFile(path.join(dockerDir, '.env'), entries)

  // A project made before this feature has an auth service that would drop these variables.
  const composePath = path.join(dockerDir, 'docker-compose.yml')
  try {
    const compose = await fs.readFile(composePath, 'utf8')
    const ensured = ensureAuthProviderEnv(compose)
    if (ensured !== compose) await fs.writeFile(composePath, ensured)
  } catch {
    // No compose on disk: the recreate below finds no auth service and reports that.
  }

  // Only the auth container is recreated; the database and the API stay up.
  const recreated = await recreateServices(dockerDir, ['auth'])

  const written = Object.fromEntries(Object.entries(entries).filter(([, v]) => v !== null) as [string, string][])
  return { ok: true, recreated, ...settingsFrom({ ...found.env, ...written }) }
}
