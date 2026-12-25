import { NextRequest, NextResponse } from 'next/server'

import { recordAudit } from '@/lib/access'
import { githubFailure, loadRepository, requireGithubAccess, reviewedDeploy } from '@/lib/github-access'
import { markMigrationsApplied } from '@/lib/github-deploy'

/** POST { commitSha }: record the commit's new migrations as applied, without running them. */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const auth = await requireGithubAccess(request, id)
  if ('response' in auth) return auth.response
  try {
    const versions = await markMigrationsApplied(auth.project, await loadRepository(id), (await reviewedDeploy(request)).commitSha)
    await recordAudit({
      action: 'project.github.baseline',
      organizationId: auth.project.organizationId,
      actorId: auth.session.user.id,
      actorEmail: auth.session.user.email,
      targetType: 'project',
      targetId: id,
      metadata: { versions },
    })
    return NextResponse.json({ versions })
  } catch (error) {
    return githubFailure(error)
  }
}
