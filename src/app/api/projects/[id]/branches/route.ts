import { NextRequest, NextResponse } from 'next/server'

import { recordAudit } from '@/lib/access'
import { MAX_ACTIVE_BRANCHES } from '@/lib/branch-limit'
import { createBranch, listBranches } from '@/lib/branches'
import { prisma } from '@/lib/db'
import { githubFailure, requireGithubAccess } from '@/lib/github-access'

interface RouteContext {
  params: Promise<{ id: string }>
}

/** GET: the project's branches and its newest merges. */
export async function GET(request: NextRequest, { params }: RouteContext) {
  const { id } = await params
  const auth = await requireGithubAccess(request, id)
  if ('response' in auth) return auth.response
  const [branches, merges, repo] = await Promise.all([
    listBranches(id),
    prisma.projectDeployment.findMany({
      where: { projectId: id, trigger: 'merge' },
      orderBy: { createdAt: 'desc' },
      take: 10,
      select: { id: true, branch: true, status: true, log: true, actorEmail: true, createdAt: true },
    }),
    prisma.projectRepository.findUnique({ where: { projectId: id }, select: { active: true, repository: true } }),
  ])
  return NextResponse.json({
    branches,
    merges,
    limit: MAX_ACTIVE_BRANCHES,
    repository: repo?.active ? repo.repository : null,
  })
}

/** POST { name, gitBranch? }: start making a branch. */
export async function POST(request: NextRequest, { params }: RouteContext) {
  const { id } = await params
  const auth = await requireGithubAccess(request, id)
  if ('response' in auth) return auth.response
  try {
    const body = await request.json().catch(() => null)
    const { user } = auth.session
    const branch = await createBranch(
      id,
      { name: body?.name, gitBranch: body?.gitBranch },
      { id: user.id, email: user.email ?? null }
    )
    await recordAudit({
      action: 'project.branch.create',
      organizationId: auth.project.organizationId,
      actorId: user.id,
      actorEmail: user.email,
      targetType: 'project',
      targetId: id,
      metadata: { name: branch.name, gitBranch: branch.gitBranch },
    })
    return NextResponse.json({ branch: { id: branch.id, name: branch.name, status: branch.status } }, { status: 202 })
  } catch (error) {
    return githubFailure(error)
  }
}
