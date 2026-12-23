import { NextRequest, NextResponse } from 'next/server'

import { recordAudit } from '@/lib/access'
import { githubFailure, loadRepository, requireGithubAccess, reviewedCommit } from '@/lib/github-access'
import { enqueueDeployment } from '@/lib/github-deploy'

/** POST { commitSha }: deploy the reviewed commit. It fails if the branch has moved since. */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const auth = await requireGithubAccess(request, id)
  if ('response' in auth) return auth.response
  try {
    const commitSha = await reviewedCommit(request)
    const repo = await loadRepository(id)
    const deployment = await enqueueDeployment(repo, {
      trigger: 'manual',
      commitSha,
      actorId: auth.session.user.id,
      actorEmail: auth.session.user.email ?? null,
    })
    await recordAudit({
      action: 'project.github.deploy',
      organizationId: auth.project.organizationId,
      actorId: auth.session.user.id,
      actorEmail: auth.session.user.email,
      targetType: 'project',
      targetId: id,
      metadata: { repository: repo.repository, commitSha },
    })
    return NextResponse.json({ deployment }, { status: 202 })
  } catch (error) {
    return githubFailure(error)
  }
}
