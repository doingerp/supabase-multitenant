import { createHash } from 'node:crypto'

import type { Prisma } from '@prisma/client'

import { prisma } from './db'
import {
  EdgeFunctionError,
  assertFunctionName,
  assertFunctionSource,
  deleteFunction,
  deployFunction,
  listFunctions,
  readFunctionSource,
  type DeployedFunction,
} from './edge-functions'

/**
 * Edge function history (spec 014 US1).
 *
 * The folder on disk stays what the runtime serves; the table is the record of what was served.
 * Every path that changes live code goes through here. Before live code is overwritten or removed,
 * it is saved if the table does not already have it as the newest version, which covers functions
 * deployed before this table existed and files edited by hand.
 */

/** Versions kept per function. */
export const MAX_VERSIONS = 50

export type VersionOrigin = 'panel' | 'restore' | 'existing'

export interface FunctionActor {
  id: string | null
  email: string | null
}

export interface FunctionVersionInfo {
  version: number
  sizeBytes: number
  sha256: string
  origin: string
  restoredFrom: number | null
  createdByEmail: string | null
  createdAt: string
}

export interface PlannedVersion {
  version: number
  source: string
  origin: VersionOrigin
}

export function sourceHash(source: string): string {
  return createHash('sha256').update(source, 'utf8').digest('hex')
}

/**
 * Which rows to add when `next` replaces `live`. `next` is null for a delete, `live` is null when
 * nothing is deployed, `latest` is the newest recorded version.
 */
export function planVersions(input: {
  latest: { version: number; sha256: string } | null
  live: string | null
  next: { source: string; origin: VersionOrigin } | null
}): PlannedVersion[] {
  const { live, next } = input
  const planned: PlannedVersion[] = []
  let version = input.latest?.version ?? 0
  let newest = input.latest?.sha256 ?? null

  if (live !== null && sourceHash(live) !== newest) {
    planned.push({ version: ++version, source: live, origin: 'existing' })
    newest = sourceHash(live)
  }
  // Skip only a true no-op. Bringing a deleted function back is a deploy even if the code matches.
  if (next && (live === null || sourceHash(next.source) !== newest)) {
    planned.push({ version: ++version, source: next.source, origin: next.origin })
  }
  return planned
}

type Project = { id: string; slug: string }

async function liveSource(slug: string, name: string): Promise<string | null> {
  try {
    return await readFunctionSource(slug, name)
  } catch (error) {
    if (error instanceof EdgeFunctionError && error.status === 404) return null
    throw error
  }
}

/**
 * Record the planned versions and run `change` (the disk write) in one transaction, so a failed
 * write leaves no version behind. The lock serializes changes to one function.
 */
async function recordChange<T>(
  project: Project,
  name: string,
  next: { source: string; origin: VersionOrigin; restoredFrom?: number } | null,
  actor: FunctionActor,
  change: () => Promise<T>
): Promise<{ result: T; version: number | null }> {
  return prisma.$transaction(
    async (tx: Prisma.TransactionClient) => {
      await tx.$executeRaw`select pg_advisory_xact_lock(hashtextextended(${`fn:${project.id}:${name}`}, 0))`

      const latest = await tx.projectFunctionVersion.findFirst({
        where: { projectId: project.id, name },
        orderBy: { version: 'desc' },
        select: { version: true, sha256: true },
      })
      const planned = planVersions({ latest, live: await liveSource(project.slug, name), next })
      for (const row of planned) {
        // Code found on disk was not written by whoever is deploying now.
        const found = row.origin === 'existing'
        await tx.projectFunctionVersion.create({
          data: {
            projectId: project.id,
            name,
            version: row.version,
            source: row.source,
            sha256: sourceHash(row.source),
            sizeBytes: Buffer.byteLength(row.source, 'utf8'),
            origin: row.origin,
            restoredFrom: found ? null : (next?.restoredFrom ?? null),
            createdById: found ? null : actor.id,
            createdByEmail: found ? null : actor.email,
          },
        })
      }
      const newest = planned.at(-1)?.version ?? latest?.version ?? null
      if (newest !== null) {
        await tx.projectFunctionVersion.deleteMany({
          where: { projectId: project.id, name, version: { lte: newest - MAX_VERSIONS } },
        })
      }
      return { result: await change(), version: newest }
    },
    { maxWait: 10_000, timeout: 30_000 }
  )
}

export type VersionedDeploy = DeployedFunction & { version: number }

/** Deploy a function and record the version. Unchanged live code adds no version. */
export async function deployFunctionVersion(
  project: Project,
  name: unknown,
  source: unknown,
  actor: FunctionActor,
  restoredFrom?: number
): Promise<VersionedDeploy> {
  const fnName = assertFunctionName(name)
  const code = assertFunctionSource(source)
  const { result, version } = await recordChange(
    project,
    fnName,
    { source: code, origin: restoredFrom === undefined ? 'panel' : 'restore', restoredFrom },
    actor,
    () => deployFunction(project.slug, fnName, code)
  )
  return { ...result, version: version as number }
}

/** Delete a function's live code. Its history stays, so it can be restored. */
export async function deleteFunctionKeepingHistory(
  project: Project,
  name: string,
  actor: FunctionActor
): Promise<void> {
  assertFunctionName(name)
  await recordChange(project, name, null, actor, () => deleteFunction(project.slug, name))
}

export async function listFunctionVersions(projectId: string, name: string): Promise<FunctionVersionInfo[]> {
  assertFunctionName(name)
  const rows = await prisma.projectFunctionVersion.findMany({
    where: { projectId, name },
    orderBy: { version: 'desc' },
    select: {
      version: true,
      sizeBytes: true,
      sha256: true,
      origin: true,
      restoredFrom: true,
      createdByEmail: true,
      createdAt: true,
    },
  })
  return rows.map((r) => ({ ...r, createdAt: r.createdAt.toISOString() }))
}

/** Parse a version from a URL segment. */
export function parseVersion(value: string): number {
  const version = /^[1-9]\d{0,8}$/.test(value) ? Number(value) : NaN
  if (Number.isNaN(version)) throw new EdgeFunctionError('Version must be a positive whole number')
  return version
}

export async function readFunctionVersion(projectId: string, name: string, version: number): Promise<string> {
  assertFunctionName(name)
  const row = await prisma.projectFunctionVersion.findUnique({
    where: { projectId_name_version: { projectId, name, version } },
    select: { source: true },
  })
  if (!row) throw new EdgeFunctionError(`Version ${version} of "${name}" does not exist`, 404)
  return row.source
}

/** Put an old version live again, as a new version. */
export async function restoreFunctionVersion(
  project: Project,
  name: string,
  version: number,
  actor: FunctionActor
): Promise<VersionedDeploy> {
  const source = await readFunctionVersion(project.id, name, version)
  return deployFunctionVersion(project, name, source, actor, version)
}

/** Names that have history but are no longer deployed. */
export async function listDeletedFunctions(project: Project): Promise<string[]> {
  const [rows, live] = await Promise.all([
    prisma.projectFunctionVersion.findMany({
      where: { projectId: project.id },
      distinct: ['name'],
      orderBy: { name: 'asc' },
      select: { name: true },
    }),
    listFunctions(project.slug),
  ])
  const deployed = new Set(live.map((f) => f.name))
  return rows.map((r) => r.name).filter((name) => !deployed.has(name))
}
