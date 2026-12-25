import { NextRequest, NextResponse } from 'next/server'

import { recordAudit, requireProjectPermission } from '@/lib/access'
import { EdgeFunctionError, listFunctions, restartFunctionsRuntime } from '@/lib/edge-functions'
import { verifiesJwt } from '@/lib/function-jwt'
import { deployFunctionVersion, listDeletedFunctions } from '@/lib/function-versions'

interface RouteContext {
  params: Promise<{ id: string }>
}

function failure(error: unknown) {
  if (error instanceof EdgeFunctionError) {
    return NextResponse.json({ error: error.message }, { status: error.status })
  }
  console.error('Edge functions error:', error)
  return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
}

function isFiles(value: unknown): value is Record<string, string> {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    Object.values(value).every((v) => typeof v === 'string')
  )
}

/** GET: the project's deployed edge functions (#149). */
export async function GET(request: NextRequest, { params }: RouteContext) {
  const { id } = await params
  const auth = await requireProjectPermission(request, id, 'project:read')
  if ('response' in auth && auth.response) return auth.response
  try {
    const { project } = auth
    const functions = await Promise.all(
      (await listFunctions(project.slug)).map(async (f) => ({ ...f, verifyJwt: await verifiesJwt(project, f.name) }))
    )
    // History is extra: if it cannot be read, the deployed functions are still listed.
    const deleted = await listDeletedFunctions(auth.project).catch((error) => {
      console.error('Could not list deleted functions:', error)
      return []
    })
    return NextResponse.json({ functions, deleted })
  } catch (error) {
    return failure(error)
  }
}

/**
 * POST { name, files } replaces all of a function's files; { name, source } replaces index.ts only.
 * `verifyJwt` is optional: left out, the function keeps its setting, and a new one is checked.
 * It is served at /functions/v1/<name> at once.
 */
export async function POST(request: NextRequest, { params }: RouteContext) {
  const { id } = await params
  const auth = await requireProjectPermission(request, id, 'project:deploy')
  if ('response' in auth && auth.response) return auth.response

  let body: { name?: unknown; source?: unknown; files?: unknown; verifyJwt?: unknown }
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 })
  }
  if (body.verifyJwt !== undefined && typeof body.verifyJwt !== 'boolean') {
    return NextResponse.json({ error: 'verifyJwt must be true or false' }, { status: 400 })
  }
  try {
    const fn = await deployFunctionVersion(
      auth.project,
      body.name,
      isFiles(body.files) ? body.files : { 'index.ts': typeof body.source === 'string' ? body.source : '' },
      { id: auth.session.user.id, email: auth.session.user.email ?? null },
      { origin: 'panel', keepOtherFiles: !isFiles(body.files), verifyJwt: body.verifyJwt }
    )
    // A replaced function may still be held by a running worker; drop them so the new code serves.
    if (fn.restart) await restartFunctionsRuntime(auth.project.slug)
    await recordAudit({
      action: 'project.function.deploy',
      organizationId: auth.project.organizationId,
      actorId: auth.session.user.id,
      actorEmail: auth.session.user.email,
      targetType: 'project',
      targetId: id,
      metadata: { name: fn.name, version: fn.version, sizeBytes: fn.sizeBytes },
    })
    return NextResponse.json({ function: fn }, { status: 201 })
  } catch (error) {
    return failure(error)
  }
}
