import { Prisma } from '@prisma/client'

import { prisma } from './db'
import {
  EdgeFunctionError,
  assertFunctionName,
  deleteFunction,
  deployFunction,
  listFunctions,
  readFunctionFiles,
  type DeployedFunction,
} from './edge-functions'
import { jwtSettingForDeploy, readJwtSetting, writeJwtSetting } from './function-jwt'
import { ENTRY, filesHash, filesSize, normalizeFiles, type FunctionFiles } from './function-files'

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

export type VersionOrigin = 'panel' | 'mcp' | 'github' | 'restore' | 'copy' | 'merge' | 'existing'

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
  commitSha: string | null
  createdByEmail: string | null
  createdAt: string
}

export interface PlannedVersion {
  version: number
  files: FunctionFiles
  origin: VersionOrigin
}

/**
 * Which rows to add when `next` replaces `live`. `next` is null for a delete, `live` is null when
 * nothing is deployed, `latest` is the newest recorded version.
 */
export function planVersions(input: {
  latest: { version: number; sha256: string } | null
  live: FunctionFiles | null
  next: { files: FunctionFiles; origin: VersionOrigin } | null
}): PlannedVersion[] {
  const { live, next } = input
  const planned: PlannedVersion[] = []
  let version = input.latest?.version ?? 0
  let newest = input.latest?.sha256 ?? null

  if (live !== null && filesHash(live) !== newest) {
    planned.push({ version: ++version, files: live, origin: 'existing' })
    newest = filesHash(live)
  }
  // Skip only a true no-op. Bringing a deleted function back is a deploy even if the code matches.
  if (next && (live === null || filesHash(next.files) !== newest)) {
    planned.push({ version: ++version, files: next.files, origin: next.origin })
  }
  return planned
}

type Project = { id: string; slug: string }

async function liveFiles(slug: string, name: string): Promise<FunctionFiles | null> {
  try {
    return await readFunctionFiles(slug, name)
  } catch (error) {
    if (error instanceof EdgeFunctionError && error.status === 404) return null
    throw error
  }
}

export interface DeployOptions {
  origin: Exclude<VersionOrigin, 'existing'>
  restoredFrom?: number
  commitSha?: string
  /** Keep the function's other live files, for an editor that shows only index.ts. */
  keepOtherFiles?: boolean
  /** Check the caller's JWT. Left out: keep the function's setting, or on for a new function. */
  verifyJwt?: boolean
}

async function lockFunctions(tx: Prisma.TransactionClient, projectId: string): Promise<void> {
  await tx.$executeRaw`select pg_advisory_xact_lock(hashtextextended(${`fn:${projectId}`}, 0))`
}

/**
 * Record the planned versions and run `change` (the disk write) in one transaction, so a failed
 * write leaves no version behind. The lock serializes changes to a project's functions, which share
 * one import map.
 */
async function recordChange<T>(
  project: Project,
  name: string,
  deploy: { files: FunctionFiles; options: DeployOptions } | null,
  actor: FunctionActor,
  change: (files: FunctionFiles, live: boolean) => Promise<T>
): Promise<{ result: T; version: number | null; changed: boolean }> {
  return prisma.$transaction(
    async (tx) => {
      await lockFunctions(tx, project.id)

      const latest = await tx.projectFunctionVersion.findFirst({
        where: { projectId: project.id, name },
        orderBy: { version: 'desc' },
        select: { version: true, sha256: true },
      })
      const live = await liveFiles(project.slug, name)
      const files = { ...(deploy?.options.keepOtherFiles ? live : null), ...deploy?.files }
      const planned = planVersions({ latest, live, next: deploy && { files, origin: deploy.options.origin } })
      for (const row of planned) {
        // Code found on disk was not written by whoever is deploying now.
        const found = row.origin === 'existing'
        const { [ENTRY]: source, ...others } = row.files
        await tx.projectFunctionVersion.create({
          data: {
            projectId: project.id,
            name,
            version: row.version,
            source,
            otherFiles: Object.keys(others).length ? others : Prisma.DbNull,
            sha256: filesHash(row.files),
            sizeBytes: filesSize(row.files),
            origin: row.origin,
            restoredFrom: found ? null : (deploy?.options.restoredFrom ?? null),
            commitSha: found ? null : (deploy?.options.commitSha ?? null),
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
      const changed = planned.some((p) => p.origin !== 'existing')
      return { result: await change(files, live !== null), version: newest, changed }
    },
    { maxWait: 10_000, timeout: 30_000 }
  )
}

export type VersionedDeploy = DeployedFunction & {
  version: number
  changed: boolean
  /** The runtime must restart: a worker may hold replaced code, or its router was updated. */
  restart: boolean
}

/** Deploy a function and record the version. Unchanged live code adds no version. */
export async function deployFunctionVersion(
  project: Project,
  name: unknown,
  input: FunctionFiles,
  actor: FunctionActor,
  options: DeployOptions
): Promise<VersionedDeploy> {
  const fnName = assertFunctionName(name)
  const files = normalizeFiles(Object.entries(input).map(([file, content]) => ({ name: file, content })))
  const { result, version, changed } = await recordChange(project, fnName, { files, options }, actor, async (all, live) => {
    const own = await readJwtSetting(project.slug, fnName)
    const verify = jwtSettingForDeploy({ asked: options.verifyJwt, own, live, restore: options.origin === 'restore' })
    // Close before the code goes live, open only after it did.
    const save = verify !== null && (verify !== own || !live)
    const closed = save && verify ? await writeJwtSetting(project.slug, fnName, true) : false
    const fn = await deployFunction(project.slug, fnName, all)
    const opened = save && !verify ? await writeJwtSetting(project.slug, fnName, false) : false
    return { fn, routerChanged: closed || opened }
  })
  const { fn, routerChanged } = result
  return { ...fn, version: version as number, changed, restart: (changed && fn.replaced) || routerChanged }
}

/** Turn a live function's JWT check on or off. True when the runtime must restart to follow it. */
export async function setFunctionVerifyJwt(project: Project, name: string, verify: boolean): Promise<boolean> {
  assertFunctionName(name)
  return prisma.$transaction(
    async (tx) => {
      await lockFunctions(tx, project.id)
      if ((await liveFiles(project.slug, name)) === null) {
        throw new EdgeFunctionError(`Function "${name}" does not exist`, 404)
      }
      return writeJwtSetting(project.slug, name, verify)
    },
    { maxWait: 10_000, timeout: 30_000 }
  )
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
      commitSha: true,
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

export async function readFunctionVersion(projectId: string, name: string, version: number): Promise<FunctionFiles> {
  assertFunctionName(name)
  const row = await prisma.projectFunctionVersion.findUnique({
    where: { projectId_name_version: { projectId, name, version } },
    select: { source: true, otherFiles: true },
  })
  if (!row) throw new EdgeFunctionError(`Version ${version} of "${name}" does not exist`, 404)
  return { ...(row.otherFiles as FunctionFiles | null), [ENTRY]: row.source }
}

/** Put an old version live again, as a new version. */
export async function restoreFunctionVersion(
  project: Project,
  name: string,
  version: number,
  actor: FunctionActor
): Promise<VersionedDeploy> {
  const files = await readFunctionVersion(project.id, name, version)
  return deployFunctionVersion(project, name, files, actor, { origin: 'restore', restoredFrom: version })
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
