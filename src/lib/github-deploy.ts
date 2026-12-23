import type { ProjectRepository } from '@prisma/client'

import { BackupNotReadyError, createDatabaseBackup, pruneBackups } from './backup'
import { prisma } from './db'
import { EdgeFunctionError, readFunctionFiles, restartFunctionsRuntime } from './edge-functions'
import { filesHash } from './function-files'
import { deployFunctionVersion } from './function-versions'
import { GithubError, pendingMigrations, readRepository, type Checkout, type RepositoryContent } from './github-repo'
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
  migrations: { version: string; name: string; file: string; late: boolean }[]
  functions: { name: string; change: 'new' | 'changed' | 'same' }[]
  notes: string[]
}

async function functionChange(slug: string, fn: RepositoryContent['functions'][number]) {
  try {
    return filesHash(await readFunctionFiles(slug, fn.name)) === filesHash(fn.files) ? 'same' : 'changed'
  } catch (error) {
    if (error instanceof EdgeFunctionError && error.status === 404) return 'new'
    throw error
  }
}

/** What a deployment of the newest commit would do. Changes nothing. */
export async function planDeployment(project: Project, repo: ProjectRepository): Promise<DeployPlan> {
  const checkout = await readRepository(repo)
  const applied = (await listTenantMigrations(project.slug)).map((m) => m.version)
  const { pending, late } = pendingMigrations(checkout.content.migrations, applied)
  return {
    commitSha: checkout.commitSha,
    commitMessage: checkout.commitMessage,
    migrations: pending.map((m) => ({ version: m.version, name: m.name, file: m.file, late: late.includes(m) })),
    functions: await Promise.all(
      checkout.content.functions.map(async (fn) => ({ name: fn.name, change: await functionChange(project.slug, fn) }))
    ),
    notes: checkout.content.notes,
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
  const applied = (await listTenantMigrations(project.slug)).map((m) => m.version)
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
  repo: ProjectRepository,
  request: { trigger: 'push' } | { trigger: 'manual'; commitSha: string; actorId: string; actorEmail: string | null }
): Promise<{ id: string }> {
  // A push that has not started yet will read the newest commit anyway.
  const waiting =
    request.trigger === 'push'
      ? await prisma.projectDeployment.findFirst({
          where: { projectId: repo.projectId, status: 'queued', trigger: 'push' },
          select: { id: true },
        })
      : null
  const row =
    waiting ??
    (await prisma.projectDeployment.create({
      data: { projectId: repo.projectId, repository: repo.repository, branch: repo.branch, ...request },
      select: { id: true },
    }))
  startWorker(repo.projectId)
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
    include: { project: { select: { id: true, slug: true, repository: true } } },
  })
  const lines: string[] = []
  const log = async (line: string) => {
    lines.push(line)
    await prisma.projectDeployment.update({ where: { id }, data: { log: lines.join('\n') } })
  }
  let ok = false
  try {
    const { repository: repo, ...project } = row.project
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
    await deployCheckout(project, checkout, { id: row.actorId, email: row.actorEmail }, log)
    await prisma.projectRepository.updateMany({ where: { id: repo.id }, data: { active: true } })
    ok = true
  } catch (error) {
    const expected =
      error instanceof GithubError ||
      error instanceof TenantSqlError ||
      error instanceof EdgeFunctionError ||
      error instanceof BackupNotReadyError
    if (!expected) console.error(`[github-deploy] ${row.project.slug} failed:`, error)
    lines.push(`Failed: ${expected ? error.message : 'internal error, see the panel log'}`)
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
  log: (line: string) => Promise<void>
): Promise<void> {
  await log(`Commit ${commitSha.slice(0, 7)}`)
  for (const note of content.notes) await log(note)

  if (content.migrations.length) {
    const applied = (await listTenantMigrations(project.slug)).map((m) => m.version)
    const { pending, late } = pendingMigrations(content.migrations, applied)
    if (pending.length) {
      const backup = await createDatabaseBackup(project, { reason: 'deploy' })
      await log(`Backup taken: ${backup.fileName}`)
      await pruneBackups(project.id)
    }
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

  let restart = false
  try {
    for (const { name, files } of content.functions) {
      const fn = await deployFunctionVersion(project, name, files, actor, { origin: 'github', commitSha })
      if (fn.changed && fn.replaced) restart = true
      await log(fn.changed ? `Deployed function ${name} (v${fn.version})` : `Function ${name} is unchanged`)
    }
  } finally {
    // A running worker may still hold replaced code, also when a later function failed.
    if (restart) await restartFunctionsRuntime(project.slug)
  }
}
