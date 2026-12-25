import { NextRequest, NextResponse } from 'next/server'

import { recordAudit } from '@/lib/access'
import { githubFailure, loadRepository, requireGithubAccess, reviewedDeploy } from '@/lib/github-access'
import { enqueueDeployment } from '@/lib/github-deploy'
import { GithubError } from '@/lib/github-repo'

/**
 * POST { commitSha, runMigrations }: deploy the reviewed commit. It fails if the branch has moved since, or if
 * somebody changed whether migrations run.
 */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const auth = await requireGithubAccess(request, id)
  if ('response' in auth) return auth.response
  try {
    const { commitSha, runMigrations } = await reviewedDeploy(request)
    const repo = await loadRepository(id)
    if (runMigrations !== undefined && runMigrations !== repo.runMigrations) {
      throw new GithubError('What this repository deploys was changed after you checked it. Check it again.', 409)
    }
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
      metadata: { repository: repo.repository, commitSha, runMigrations: repo.runMigrations },
    })
    return NextResponse.json({ deployment }, { status: 202 })
  } catch (error) {
    return githubFailure(error)
  }
}
