import { NextRequest, NextResponse } from 'next/server'

import { recordAudit } from '@/lib/access'
import { deleteBranch, loadBranch } from '@/lib/branches'
import { githubFailure, requireGithubAccess } from '@/lib/github-access'

/** DELETE: remove a branch with its database. The parent is not touched. */
export async function DELETE(request: NextRequest, { params }: { params: Promise<{ id: string; branchId: string }> }) {
  const { id, branchId } = await params
  const auth = await requireGithubAccess(request, id)
  if ('response' in auth) return auth.response
  try {
    const branch = await loadBranch(id, branchId)
    await deleteBranch(branch)
    await recordAudit({
      action: 'project.branch.delete',
      organizationId: auth.project.organizationId,
      actorId: auth.session.user.id,
      actorEmail: auth.session.user.email,
      targetType: 'project',
      targetId: id,
      metadata: { name: branch.name },
    })
    return NextResponse.json({ ok: true })
  } catch (error) {
    return githubFailure(error)
  }
}
