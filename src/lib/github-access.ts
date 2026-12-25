import type { ProjectRepository } from '@prisma/client'
import { NextRequest, NextResponse } from 'next/server'

import { forbidden, requireProjectPermission, type ProjectAccessSuccess } from './access'
import { hasPermission, type Permission } from './authz'
import { prisma } from './db'
import { EdgeFunctionError } from './edge-functions'
import { GithubError } from './github-repo'
import { TenantSqlError } from './tenant-sql'

/** A deploy runs SQL and changes functions, so it needs both permissions. */
export async function requireGithubAccess(
  request: NextRequest,
  projectId: string,
  extra?: Permission
): Promise<ProjectAccessSuccess | { response: NextResponse }> {
  const auth = await requireProjectPermission(request, projectId, 'project:deploy')
  if ('response' in auth) return { response: auth.response as NextResponse }
  for (const permission of ['db:sql', ...(extra ? [extra] : [])] as Permission[]) {
    if (!hasPermission(auth.access.permissions, permission)) return { response: forbidden(permission) }
  }
  return auth
}

export async function loadRepository(projectId: string): Promise<ProjectRepository> {
  const repo = await prisma.projectRepository.findUnique({ where: { projectId } })
  if (!repo) throw new GithubError('This project is not connected to a repository', 404)
  return repo
}

export function githubFailure(error: unknown): NextResponse {
  if (error instanceof GithubError || error instanceof EdgeFunctionError) {
    return NextResponse.json({ error: error.message }, { status: error.status })
  }
  if (error instanceof TenantSqlError) return NextResponse.json({ error: error.message }, { status: 400 })
  console.error('GitHub integration error:', error)
  return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
}

/** The commit a person reviewed, and whether they reviewed it with migrations. */
export async function reviewedDeploy(request: NextRequest): Promise<{ commitSha: string; runMigrations?: boolean }> {
  const body = await request.json().catch(() => null)
  const sha = body?.commitSha
  if (typeof sha !== 'string' || !/^[0-9a-f]{40,64}$/.test(sha)) throw new GithubError('commitSha is required')
  return { commitSha: sha, ...(typeof body.runMigrations === 'boolean' ? { runMigrations: body.runMigrations } : {}) }
}
