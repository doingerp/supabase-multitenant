import type { ProjectRepository } from '@prisma/client'

import { BackupNotReadyError } from './backup'
import { executeMerge } from './branch-merge'
import { prisma } from './db'
import { createVerifiedDeployBackup } from './deploy-backup'
import { EdgeFunctionError, readFunctionFiles, restartFunctionsRuntime } from './edge-functions'
import { filesHash } from './function-files'
import { verifiesJwt } from './function-jwt'
import { deployFunctionVersion } from './function-versions'
import { GithubError, pendingMigrations, readRepository, type Checkout, type RepositoryContent } from './github-repo'
import { deleteProject } from './project'
import {
  TenantSqlError,
  applyTenantMigration,
  listTenantMigrations,
  recordTenantMigrations,
  runTenantSql,
} from './tenant-sql'

/**
 * Deploying a project from its GitHub repository (spec 014 US3).
 *
 * A deployment always takes the branch's newest commit, whatever a webhook said, so repeated and
 * out-of-order deliveries are harmless. Order: read and check everything, back up, migrations, then
 * functions. The first failure stops it, so functions never run against a schema they do not expect.
 */

type Project = { id: string; slug: string }

/** Deployment records kept per project. */
const MAX_DEPLOYMENTS = 50

export interface DeployPlan {
  commitSha: string
  commitMessage: string
  /** Off: only edge functions are deployed, and `migrations` is empty. */
  runMigrations: boolean
  migrations: { version: string; name: string; file: string; late: boolean }[]
  functions: { name: string; change: 'new' | 'changed' | 'same'; verifyJwt: boolean }[]
  notes: string[]
}

async function functionPlan(project: Project, { name, files, verifyJwt }: RepositoryContent['functions'][number]) {
  try {
    const same = filesHash(await readFunctionFiles(project.slug, name)) === filesHash(files)
    const now = await verifiesJwt(project, name)
    const verify = verifyJwt ?? now
    return { name, change: same && verify === now ? ('same' as const) : ('changed' as const), verifyJwt: verify }
  } catch (error) {
    if (error instanceof EdgeFunctionError && error.status === 404) {
      return { name, change: 'new' as const, verifyJwt: verifyJwt ?? true }
    }
    throw error
  }
}

/** What a deployment of the newest commit would do. Changes nothing. */
export async function planDeployment(project: Project, repo: ProjectRepository): Promise<DeployPlan> {
  const checkout = await readRepository(repo)
  const applied = await listTenantMigrations(project.slug)
  const { pending, late } = pendingMigrations(repo.runMigrations ? checkout.content.migrations : [], applied)
  // A database copied from elsewhere often has the same migrations under the numbers of that place.
  const names = new Set(applied.map((m) => m.name))
  const known = pending.filter((m) => names.has(m.name)).length
  const copied = known
    ? [`${known} of these migrations were already applied here under another number. If this database is a copy, mark them as applied before you deploy.`]
    : []
  return {
    commitSha: checkout.commitSha,
    commitMessage: checkout.commitMessage,
    runMigrations: repo.runMigrations,
    migrations: pending.map((m) => ({ version: m.version, name: m.name, file: m.file, late: late.includes(m) })),
    functions: await Promise.all(checkout.content.functions.map((fn) => functionPlan(project, fn))),
    notes: [...copied, ...checkout.content.notes],
  }
}

/** Mark the reviewed commit's migrations as already applied, for a database that has them already. */
export async function markMigrationsApplied(
  project: Project,
  repo: ProjectRepository,
  commitSha: string
): Promise<string[]> {
  const checkout = await readRepository(repo)
  if (checkout.commitSha !== commitSha) throw new GithubError(MOVED, 409)
  const applied = await listTenantMigrations(project.slug)
  const { pending } = pendingMigrations(checkout.content.migrations, applied)
  await recordTenantMigrations(project.slug, pending)
  return pending.map((m) => m.version)
}

const MOVED = 'The branch has a newer commit than the one you reviewed. Check it again.'

// ---------------------------------------------------------------------------
// Queue
// ---------------------------------------------------------------------------

/** One worker per project. On globalThis because Next bundles each route on its own. */
const workers: Map<string, Promise<void>> = ((
  globalThis as { __smbtDeployWorkers?: Map<string, Promise<void>> }
).__smbtDeployWorkers ??= new Map())

export async function enqueueDeployment(
  target: { projectId: string; repository: string; branch: string },
  request:
    | { trigger: 'push' }
    | { trigger: 'manual'; commitSha: string; actorId: string; actorEmail: string | null }
    | { trigger: 'merge'; branchId: string; planHash: string; actorId: string | null; actorEmail: string | null }
): Promise<{ id: string }> {
  // A push that has not started yet will read the newest commit anyway.
  const waiting =
    request.trigger === 'push'
      ? await prisma.projectDeployment.findFirst({
          where: { projectId: target.projectId, status: 'queued', trigger: 'push' },
          select: { id: true },
        })
      : null
  const row =
    waiting ??
    (await prisma.projectDeployment.create({
      data: { projectId: target.projectId, repository: target.repository, branch: target.branch, ...request },
      select: { id: true },
    }))
  startWorker(target.projectId)
  return row
}

function startWorker(projectId: string): void {
  // Chained, not skipped, when one is busy: it may have looked at the queue just before this row.
  const previous = workers.get(projectId) ?? Promise.resolve()
  const next: Promise<void> = previous
    .then(() => drain(projectId))
    .catch((error) => console.error('[github-deploy] worker failed:', error))
    .finally(() => {
      if (workers.get(projectId) === next) workers.delete(projectId)
    })
  workers.set(projectId, next)
}

async function drain(projectId: string): Promise<void> {
  for (;;) {
    const row = await prisma.projectDeployment.findFirst({
      where: { projectId, status: 'queued' },
      orderBy: { createdAt: 'asc' },
      select: { id: true },
    })
    if (!row) return
    await runDeployment(row.id)
  }
}

/** At server start: a deployment cut off by a restart is failed, waiting ones run. */
export async function resumeDeployments(): Promise<void> {
  await prisma.projectDeployment.updateMany({
    where: { status: 'running' },
    data: { status: 'failed', finishedAt: new Date(), log: 'The panel restarted during this deployment. Deploy again.' },
  })
  // The same restart cuts off branches being made, and merges that had started.
  await prisma.projectBranch.updateMany({
    where: { status: 'creating' },
    data: { status: 'failed', error: 'The panel restarted while this branch was being made. Delete it and try again.' },
  })
  const merges = await prisma.projectDeployment.findMany({
    where: { status: 'queued', trigger: 'merge' },
    select: { branchId: true },
  })
  await prisma.projectBranch.updateMany({
    where: { status: 'merging', id: { notIn: merges.flatMap((m) => m.branchId ?? []) } },
    data: { status: 'ready', error: 'The panel restarted during the merge. Review it and merge again.' },
  })
  const waiting = await prisma.projectDeployment.findMany({
    where: { status: 'queued' },
    distinct: ['projectId'],
    select: { projectId: true },
  })
  for (const { projectId } of waiting) startWorker(projectId)
}

async function runDeployment(id: string): Promise<void> {
  const row = await prisma.projectDeployment.update({
    where: { id },
    data: { status: 'running' },
    include: {
      project: {
        select: {
          id: true,
          slug: true,
          repository: true,
          branch: { include: { parent: { select: { repository: true } } } },
        },
      },
    },
  })
  const lines: string[] = []
  const log = async (line: string) => {
    lines.push(line)
    await prisma.projectDeployment.update({ where: { id }, data: { log: lines.join('\n') } })
  }
  let ok = false
  let merged: { branchProjectId: string } | null = null
  try {
    const { id: projectId, slug, branch, repository: own } = row.project
    const project = { id: projectId, slug }
    const actor = { id: row.actorId, email: row.actorEmail }
    if (row.trigger === 'merge') {
      merged = await executeMerge(row.branchId as string, row.planHash, actor, log)
    } else {
      // A branch deploys its own git branch, with its parent's connection.
      const repo = branch
        ? branch.parent.repository && { ...branch.parent.repository, branch: branch.gitBranch ?? '' }
        : own
      if (!repo || repo.repository !== row.repository || repo.branch !== row.branch) {
        throw new GithubError('The repository connection was changed or removed')
      }
      if (row.trigger === 'push' && !repo.active) throw new GithubError('Pushes are off until the first deploy succeeds')
      const checkout = await readRepository(repo)
      if (row.trigger === 'manual' && row.commitSha !== checkout.commitSha) throw new GithubError(MOVED, 409)
      await prisma.projectDeployment.update({
        where: { id },
        data: { commitSha: checkout.commitSha, commitMessage: checkout.commitMessage },
      })
      await deployCheckout(project, checkout, actor, log, {
        disposable: branch !== null,
        runMigrations: repo.runMigrations,
        seed: branch && !branch.seeded ? checkout.content.seed : null,
      })
      if (branch) await prisma.projectBranch.updateMany({ where: { id: branch.id }, data: { seeded: true } })
      else await prisma.projectRepository.updateMany({ where: { id: repo.id }, data: { active: true } })
    }
    ok = true
  } catch (error) {
    const expected =
      error instanceof GithubError ||
      error instanceof TenantSqlError ||
      error instanceof EdgeFunctionError ||
      error instanceof BackupNotReadyError
    if (!expected) console.error(`[github-deploy] ${row.project.slug} failed:`, error)
    lines.push(`Failed: ${expected ? error.message : 'internal error, see the panel log'}`)
    if (row.trigger === 'merge') {
      await prisma.projectBranch.updateMany({
        where: { id: row.branchId as string },
        data: { status: 'ready', error: `The merge failed. ${lines.at(-1)}` },
      })
    }
  }
  if (merged) {
    // The merge is done whatever happens to the branch's project now.
    await prisma.projectBranch.updateMany({ where: { projectId: merged.branchProjectId }, data: { status: 'deleting' } })
    const removed = await deleteProject(merged.branchProjectId)
    lines.push(removed.success ? 'Removed the branch' : `The branch could not be removed: ${removed.error}`)
    if (!removed.success) {
      await prisma.projectBranch.updateMany({
        where: { projectId: merged.branchProjectId },
        data: { status: 'failed', error: 'Merged, but the branch could not be removed. Delete it.' },
      })
    }
  }
  await prisma.projectDeployment.update({
    where: { id },
    data: { status: ok ? 'succeeded' : 'failed', finishedAt: new Date(), log: lines.join('\n') },
  })
  const old = await prisma.projectDeployment.findMany({
    where: { projectId: row.projectId, status: { in: ['succeeded', 'failed'] } },
    orderBy: { createdAt: 'desc' },
    skip: MAX_DEPLOYMENTS,
    select: { id: true },
  })
  await prisma.projectDeployment.deleteMany({ where: { id: { in: old.map((d) => d.id) } } })
}

async function deployCheckout(
  project: Project,
  { commitSha, content }: Checkout,
  actor: { id: string | null; email: string | null },
  log: (line: string) => Promise<void>,
  options: { disposable: boolean; runMigrations: boolean; seed: string | null }
): Promise<void> {
  await log(`Commit ${commitSha.slice(0, 7)}`)
  for (const note of content.notes) await log(note)

  if (!options.runMigrations) await log('Migrations are off for this repository: only edge functions are deployed')
  else if (content.migrations.length) {
    const applied = await listTenantMigrations(project.slug)
    const { pending, late } = pendingMigrations(content.migrations, applied)
    if (pending.length && !options.disposable) await log(await createVerifiedDeployBackup(project))
    for (const m of pending) {
      try {
        await applyTenantMigration(project.slug, m.name, m.sql, m.version)
      } catch (error) {
        if (!(error instanceof TenantSqlError)) throw error
        throw new GithubError(`migration ${m.file} was rolled back, and nothing after it ran.\n${error.message}`)
      }
      await log(`Applied migration ${m.file}${late.includes(m) ? ' (older than the newest applied one)' : ''}`)
    }
    if (pending.length) await runTenantSql(project.slug, `notify pgrst, 'reload schema'`)
    else await log('No new migrations')
  }
  if (options.seed?.trim()) {
    await runTenantSql(project.slug, options.seed)
    await log('Ran seed.sql')
  }

  let restart = false
  try {
    for (const { name, files, verifyJwt } of content.functions) {
      const before = await verifiesJwt(project, name)
      const fn = await deployFunctionVersion(project, name, files, actor, { origin: 'github', commitSha, verifyJwt })
      if (fn.restart) restart = true
      await log(fn.changed ? `Deployed function ${name} (v${fn.version})` : `Function ${name} is unchanged`)
      const verify = await verifiesJwt(project, name)
      if (verify !== before || !fn.replaced) await log(`Function ${name}: JWT check ${verify ? 'on' : 'off, anyone can call it'}`)
    }
  } finally {
    // A running worker may still hold replaced code, also when a later function failed.
    if (restart) await restartFunctionsRuntime(project.slug)
  }
}
