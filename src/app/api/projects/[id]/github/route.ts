import { randomBytes } from 'node:crypto'

import { Prisma } from '@prisma/client'
import { NextRequest, NextResponse } from 'next/server'

import { recordAudit } from '@/lib/access'
import { prisma } from '@/lib/db'
import { githubFailure, loadRepository, requireGithubAccess } from '@/lib/github-access'
import { GithubError, generateDeployKey, parseBranch, parseDirectory, parseRepository } from '@/lib/github-repo'

interface RouteContext {
  params: Promise<{ id: string }>
}

/** What may leave the server: never the private key or the webhook secret. */
const PUBLIC = { repository: true, branch: true, directory: true, publicKey: true, active: true, runMigrations: true, prBranches: true, createdAt: true }

/** GET: the connection and its newest deployments. */
export async function GET(request: NextRequest, { params }: RouteContext) {
  const { id } = await params
  const auth = await requireGithubAccess(request, id)
  if ('response' in auth) return auth.response
  const [connection, deployments] = await Promise.all([
    prisma.projectRepository.findUnique({ where: { projectId: id }, select: PUBLIC }),
    prisma.projectDeployment.findMany({ where: { projectId: id }, orderBy: { createdAt: 'desc' }, take: 20 }),
  ])
  return NextResponse.json({ connection, deployments })
}

/** POST { repository, branch, directory }: connect. The webhook secret is in this answer only. */
export async function POST(request: NextRequest, { params }: RouteContext) {
  const { id } = await params
  const auth = await requireGithubAccess(request, id, 'project:update')
  if ('response' in auth) return auth.response
  try {
    const body = await request.json().catch(() => null)
    const input = {
      repository: parseRepository(body?.repository),
      branch: parseBranch(body?.branch ?? 'main'),
      directory: parseDirectory(body?.directory ?? 'supabase'),
      runMigrations: body?.runMigrations !== false,
    }
    if (await prisma.projectBranch.findUnique({ where: { projectId: id }, select: { id: true } })) {
      throw new GithubError('This project is a branch. Connect the repository to its parent.')
    }
    const webhookSecret = randomBytes(32).toString('hex')
    const connection = await prisma.projectRepository
      .create({
        data: { projectId: id, ...input, ...generateDeployKey(`supabase-panel-${auth.project.slug}`), webhookSecret },
        select: PUBLIC,
      })
      .catch((error) => {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
          throw new GithubError('This project is already connected to a repository. Disconnect it first.', 409)
        }
        throw error
      })
    await recordAudit({
      action: 'project.github.connect',
      organizationId: auth.project.organizationId,
      actorId: auth.session.user.id,
      actorEmail: auth.session.user.email,
      targetType: 'project',
      targetId: id,
      metadata: input,
    })
    return NextResponse.json({ connection, webhookSecret }, { status: 201 })
  } catch (error) {
    return githubFailure(error)
  }
}

/**
 * PATCH { prBranches } or { runMigrations }: turn branches for pull requests, or migrations, on or off.
 * Turning migrations on pauses pushes until a person has reviewed a deploy: by then many may be waiting.
 */
export async function PATCH(request: NextRequest, { params }: RouteContext) {
  const { id } = await params
  const auth = await requireGithubAccess(request, id, 'project:update')
  if ('response' in auth) return auth.response
  try {
    const body = await request.json().catch(() => null)
    const setting = (['prBranches', 'runMigrations'] as const).find((key) => typeof body?.[key] === 'boolean')
    if (!setting) throw new GithubError('prBranches or runMigrations must be true or false')
    const repo = await loadRepository(id)
    const value = body[setting] as boolean
    if (setting === 'runMigrations') {
      const busy = await prisma.projectDeployment.count({ where: { projectId: id, status: { in: ['queued', 'running'] } } })
      if (busy) throw new GithubError('A deployment is running. Change this when it is done.', 409)
    }
    const review = setting === 'runMigrations' && value && !repo.runMigrations
    const data = { [setting]: value, ...(review ? { active: false } : {}) }
    const connection = await prisma.projectRepository.update({ where: { id: repo.id }, data, select: PUBLIC })
    await recordAudit({
      action: setting === 'prBranches' ? 'project.github.pr_branches' : 'project.github.run_migrations',
      organizationId: auth.project.organizationId,
      actorId: auth.session.user.id,
      actorEmail: auth.session.user.email,
      targetType: 'project',
      targetId: id,
      metadata: { [setting]: value },
    })
    return NextResponse.json({ connection })
  } catch (error) {
    return githubFailure(error)
  }
}

/** DELETE: forget the repository and its key. What was deployed stays. */
export async function DELETE(request: NextRequest, { params }: RouteContext) {
  const { id } = await params
  const auth = await requireGithubAccess(request, id, 'project:update')
  if ('response' in auth) return auth.response
  try {
    const repo = await loadRepository(id)
    await prisma.projectRepository.deleteMany({ where: { id: repo.id } })
    await recordAudit({
      action: 'project.github.disconnect',
      organizationId: auth.project.organizationId,
      actorId: auth.session.user.id,
      actorEmail: auth.session.user.email,
      targetType: 'project',
      targetId: id,
      metadata: { repository: repo.repository },
    })
    return NextResponse.json({ ok: true })
  } catch (error) {
    return githubFailure(error)
  }
}
