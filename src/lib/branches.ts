import { Prisma, type ProjectBranch } from '@prisma/client'

import { runWithStdin } from './exec-stdin'
import { BRANCH_LIMIT_MESSAGE, MAX_ACTIVE_BRANCHES, countActiveBranches } from './branch-limit'
import { BranchError, functionHashes, planMerge } from './branch-merge'
import { prisma } from './db'
import { verifiesJwt } from './function-jwt'
import { deployFunctionVersion } from './function-versions'
import { enqueueDeployment } from './github-deploy'
import { parseBranch } from './github-repo'
import { createProject, deleteProject, deployProject, updateProjectEnvVars } from './project'
import { parseEnabledGroups } from './service-groups'
import { PER_PROJECT_OPTIONAL } from './slim-compose'
import { cloneStructure } from './tenant-clone'
import { tenantContainerName } from './gateway'

/** Branches: small projects with a copy of another project's structure (spec 014 US4). */

export interface Actor {
  id: string | null
  email: string | null
}

/** Settings a branch takes over. Never secrets: a branch has its own keys. */
const COPIED_ENV = [
  'PGRST_DB_SCHEMAS',
  'SBMT_DATA_API',
  'SBMT_EXPOSE_NEW_TABLES',
  'SBMT_AUTO_RLS',
  'FUNCTIONS_VERIFY_JWT',
  'JWT_EXPIRY',
  'DISABLE_SIGNUP',
  'ENABLE_EMAIL_SIGNUP',
  'ENABLE_EMAIL_AUTOCONFIRM',
  'ENABLE_ANONYMOUS_USERS',
  'ENABLE_PHONE_SIGNUP',
  'ENABLE_PHONE_AUTOCONFIRM',
]

export function parseBranchName(input: unknown): string {
  const name = String(input ?? '').trim()
  if (!/^[A-Za-z0-9][A-Za-z0-9 ._/-]{0,59}$/.test(name)) {
    throw new BranchError('A branch name needs 1 to 60 letters, digits, spaces or . _ / -')
  }
  return name
}

/** Branch projects are started one at a time: each start is heavy, and takes a free gateway slot. */
const state = globalThis as { __smbtBranchCreation?: Promise<void> }

/** Reserve the branch and start making it. It is usable once its status is `ready`. */
export async function createBranch(
  parentId: string,
  input: { name: unknown; gitBranch?: unknown; prNumber?: number },
  actor: Actor
): Promise<ProjectBranch> {
  const name = parseBranchName(input.name)
  const gitBranch = input.gitBranch ? parseBranch(input.gitBranch) : null
  const parent = await prisma.project.findUnique({ where: { id: parentId }, include: { branch: true, repository: true } })
  if (!parent) throw new BranchError('No such project', 404)
  if (parent.branch) throw new BranchError('This project is a branch itself. Make branches from its parent.')
  if (parent.status === 'paused') throw new BranchError('The project is paused. Resume it first.', 409)
  if (gitBranch) {
    if (!parent.repository?.active) {
      throw new BranchError('Connect a GitHub repository and run its first deploy before using a git branch')
    }
    if (gitBranch === parent.repository.branch) {
      throw new BranchError(`${gitBranch} already deploys to the main project. Choose another git branch.`)
    }
    const used = await prisma.projectBranch.findFirst({ where: { parentId, gitBranch }, select: { name: true } })
    if (used) throw new BranchError(`${gitBranch} already deploys to the branch "${used.name}"`, 409)
  }

  const branch = await prisma
    .$transaction(async (tx) => {
      await tx.$executeRaw`select pg_advisory_xact_lock(hashtextextended(${`branch:${parentId}`}, 0))`
      if ((await countActiveBranches(parentId, { db: tx })) >= MAX_ACTIVE_BRANCHES) {
        throw new BranchError(BRANCH_LIMIT_MESSAGE, 409)
      }
      return tx.projectBranch.create({
        data: { parentId, name, gitBranch, prNumber: input.prNumber, createdById: actor.id, createdByEmail: actor.email },
      })
    })
    .catch((error) => {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new BranchError(`There is already a branch named "${name}"`, 409)
      }
      throw error
    })

  state.__smbtBranchCreation = (state.__smbtBranchCreation ?? Promise.resolve())
    .then(() => build(branch.id, actor))
    .catch((error) => console.error('[branches] creation failed:', error))
  return branch
}

async function build(branchId: string, actor: Actor): Promise<void> {
  const notes: string[] = []
  try {
    const branch = await prisma.projectBranch.findUniqueOrThrow({
      where: { id: branchId },
      include: { parent: { include: { envVars: true, repository: true } } },
    })
    const { parent } = branch
    const env = Object.fromEntries(parent.envVars.map((v) => [v.key, v.value]))
    const enabled = parseEnabledGroups(env.ENABLED_SERVICES)

    // The name becomes part of host names, which have a length limit. The full one is set after.
    const short = (s: string) => s.slice(0, 16).replace(/[^A-Za-z0-9]+$/, '')
    const make = (suffix: string) =>
      createProject(`${short(parent.name)}-${short(branch.name)}${suffix}`, parent.ownerId, undefined, {
        organizationId: parent.organizationId,
        enabledServices: PER_PROJECT_OPTIONAL.filter((s) => enabled.includes(s)),
      })
    // Two long branch names can be the same once shortened; nobody chose this name, so number it.
    let made = await make('')
    for (let n = 2; n <= 20 && 'nameTaken' in made; n++) made = await make(`-${n}`)
    if (!made.success || !made.project) throw new BranchError(made.error ?? 'The project could not be created')
    const project = made.project
    await prisma.projectBranch.update({ where: { id: branchId }, data: { projectId: project.id } })
    await prisma.project.update({ where: { id: project.id }, data: { name: `${parent.name} / ${branch.name}` } })

    const copied = Object.fromEntries(COPIED_ENV.filter((key) => key in env).map((key) => [key, env[key]]))
    const saved = await updateProjectEnvVars(project.id, copied)
    if (!saved.success) throw new BranchError(saved.error ?? 'The settings could not be copied')

    const started = await deployProject(project.id)
    if (!started.success) throw new BranchError(started.error ?? 'The branch could not be started')
    await cloneStructure(parent.slug, project.slug, async (line) => void notes.push(line))
    // The data API started before the copied schemas existed.
    await runWithStdin('docker', ['restart', tenantContainerName(project.slug, 'rest')], '', { timeoutMs: 60_000 })

    const functions = await functionHashes(parent.slug)
    for (const [name, { files }] of Object.entries(functions)) {
      await deployFunctionVersion(project, name, files, actor, { origin: 'copy', verifyJwt: await verifiesJwt(parent, name) })
    }
    await prisma.projectBranch.update({
      where: { id: branchId },
      data: {
        status: 'ready',
        error: notes.join('\n') || null,
        baseFunctions: Object.fromEntries(Object.entries(functions).map(([name, { hash }]) => [name, hash])),
      },
    })
    if (branch.gitBranch && parent.repository) {
      await enqueueDeployment(
        { projectId: project.id, repository: parent.repository.repository, branch: branch.gitBranch },
        { trigger: 'push' }
      )
    }
  } catch (error) {
    console.error('[branches] could not make a branch:', error)
    const message = error instanceof Error ? error.message : String(error)
    await prisma.projectBranch.updateMany({
      where: { id: branchId },
      data: { status: 'failed', error: [message, ...notes].join('\n') },
    })
  }
}

/** Queue a reviewed merge. On success the branch and its project are removed. */
export async function requestMerge(branch: ProjectBranch, planHash: string, actor: Actor): Promise<{ id: string }> {
  // Fail now rather than in the queue when the review is already out of date.
  if ((await planMerge(branch.id)).hash !== planHash) {
    throw new BranchError('The branch or the project changed after you reviewed the merge. Review it again.', 409)
  }
  const claimed = await prisma.projectBranch.updateMany({
    where: { id: branch.id, status: 'ready' },
    data: { status: 'merging', error: null },
  })
  if (!claimed.count) throw new BranchError(`The branch is ${branch.status}. Try again when it is ready.`, 409)
  return enqueueDeployment(
    { projectId: branch.parentId, repository: '', branch: branch.name },
    { trigger: 'merge', branchId: branch.id, planHash, actorId: actor.id, actorEmail: actor.email }
  )
}

/** For a closed pull request: a branch still being made is removed when it is done. */
export async function deleteBranchWhenMade(branch: ProjectBranch): Promise<void> {
  if (branch.status === 'creating') await state.__smbtBranchCreation
  await deleteBranch(branch)
}

/** Remove a branch with its database. The parent is not touched. */
export async function deleteBranch(branch: ProjectBranch): Promise<void> {
  const claimed = await prisma.projectBranch.updateMany({
    where: { id: branch.id, status: { in: ['ready', 'failed', 'deleting'] } },
    data: { status: 'deleting' },
  })
  if (!claimed.count) throw new BranchError('The branch is being created or merged. Try again when that is done.', 409)
  // Read again: a branch that was being made has its project by now.
  const { projectId } = await prisma.projectBranch.findUniqueOrThrow({ where: { id: branch.id } })
  if (projectId) {
    const result = await deleteProject(projectId)
    if (!result.success) {
      await prisma.projectBranch.updateMany({ where: { id: branch.id }, data: { status: 'failed', error: result.error } })
      throw new BranchError(result.error ?? 'The branch could not be deleted', 500)
    }
  }
  await prisma.projectBranch.deleteMany({ where: { id: branch.id } })
}

export async function loadBranch(parentId: string, branchId: string): Promise<ProjectBranch> {
  const branch = await prisma.projectBranch.findFirst({ where: { id: branchId, parentId } })
  if (!branch) throw new BranchError('No such branch', 404)
  return branch
}

export async function listBranches(parentId: string) {
  const rows = await prisma.projectBranch.findMany({
    where: { parentId },
    orderBy: { createdAt: 'asc' },
    include: { project: { select: { id: true, slug: true, status: true } } },
  })
  return rows.map((b) => ({
    id: b.id,
    name: b.name,
    projectId: b.project?.id ?? null,
    slug: b.project?.slug ?? null,
    gitBranch: b.gitBranch,
    prNumber: b.prNumber,
    status: b.status === 'ready' && b.project?.status === 'paused' ? 'paused' : b.status,
    error: b.error,
    createdByEmail: b.createdByEmail,
    createdAt: b.createdAt.toISOString(),
  }))
}
