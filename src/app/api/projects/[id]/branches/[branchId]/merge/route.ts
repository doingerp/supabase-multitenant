import { NextRequest, NextResponse } from 'next/server'

import { recordAudit } from '@/lib/access'
import { BranchError, planMerge } from '@/lib/branch-merge'
import { loadBranch, requestMerge } from '@/lib/branches'
import { githubFailure, requireGithubAccess } from '@/lib/github-access'

interface RouteContext {
  params: Promise<{ id: string; branchId: string }>
}

/** GET: what merging the branch would change in the project. */
export async function GET(request: NextRequest, { params }: RouteContext) {
  const { id, branchId } = await params
  const auth = await requireGithubAccess(request, id)
  if ('response' in auth) return auth.response
  try {
    const branch = await loadBranch(id, branchId)
    return NextResponse.json({ plan: await planMerge(branch.id) })
  } catch (error) {
    return githubFailure(error)
  }
}

/** POST { hash }: merge exactly the reviewed plan, then remove the branch. */
export async function POST(request: NextRequest, { params }: RouteContext) {
  const { id, branchId } = await params
  const auth = await requireGithubAccess(request, id)
  if ('response' in auth) return auth.response
  try {
    const hash = (await request.json().catch(() => null))?.hash
    if (typeof hash !== 'string') throw new BranchError('hash is required')
    const branch = await loadBranch(id, branchId)
    const { user } = auth.session
    const deployment = await requestMerge(branch, hash, { id: user.id, email: user.email ?? null })
    await recordAudit({
      action: 'project.branch.merge',
      organizationId: auth.project.organizationId,
      actorId: user.id,
      actorEmail: user.email,
      targetType: 'project',
      targetId: id,
      metadata: { name: branch.name },
    })
    return NextResponse.json({ deployment }, { status: 202 })
  } catch (error) {
    return githubFailure(error)
  }
}
