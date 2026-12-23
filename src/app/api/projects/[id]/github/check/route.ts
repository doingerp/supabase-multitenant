import { NextRequest, NextResponse } from 'next/server'

import { githubFailure, loadRepository, requireGithubAccess } from '@/lib/github-access'
import { planDeployment } from '@/lib/github-deploy'

/** POST: read the repository and say what a deploy would do. Changes nothing. */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const auth = await requireGithubAccess(request, id)
  if ('response' in auth) return auth.response
  try {
    return NextResponse.json({ plan: await planDeployment(auth.project, await loadRepository(id)) })
  } catch (error) {
    return githubFailure(error)
  }
}
