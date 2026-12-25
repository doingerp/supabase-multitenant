import { NextRequest, NextResponse } from 'next/server'

import { recordAudit, requireProjectPermission } from '@/lib/access'
import {
  EdgeFunctionError,
  functionLogs,
  readFunctionFiles,
  restartFunctionsRuntime,
} from '@/lib/edge-functions'
import { verifiesJwt } from '@/lib/function-jwt'
import { deleteFunctionKeepingHistory, setFunctionVerifyJwt } from '@/lib/function-versions'

interface RouteContext {
  params: Promise<{ id: string; name: string }>
}

function failure(error: unknown) {
  if (error instanceof EdgeFunctionError) {
    return NextResponse.json({ error: error.message }, { status: error.status })
  }
  console.error('Edge function error:', error)
  return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
}

/** GET: one function's source and its recent log lines (#149). */
export async function GET(request: NextRequest, { params }: RouteContext) {
  const { id, name } = await params
  const auth = await requireProjectPermission(request, id, 'project:deploy')
  if ('response' in auth && auth.response) return auth.response
  try {
    const files = await readFunctionFiles(auth.project.slug, name)
    const logs = await functionLogs(auth.project.slug, name)
    return NextResponse.json({ name, source: files['index.ts'], files, logs, verifyJwt: await verifiesJwt(auth.project, name) })
  } catch (error) {
    return failure(error)
  }
}

/** PATCH { verifyJwt }: whether callers need a valid key or login. Applies at once. */
export async function PATCH(request: NextRequest, { params }: RouteContext) {
  const { id, name } = await params
  const auth = await requireProjectPermission(request, id, 'project:deploy')
  if ('response' in auth && auth.response) return auth.response
  const body = await request.json().catch(() => null)
  if (typeof body?.verifyJwt !== 'boolean') {
    return NextResponse.json({ error: 'verifyJwt must be true or false' }, { status: 400 })
  }
  try {
    const restart = await setFunctionVerifyJwt(auth.project, name, body.verifyJwt)
    if (restart) await restartFunctionsRuntime(auth.project.slug)
    await recordAudit({
      action: 'project.function.verify_jwt',
      organizationId: auth.project.organizationId,
      actorId: auth.session.user.id,
      actorEmail: auth.session.user.email,
      targetType: 'project',
      targetId: id,
      metadata: { name, verifyJwt: body.verifyJwt },
    })
    return NextResponse.json({ name, verifyJwt: body.verifyJwt })
  } catch (error) {
    return failure(error)
  }
}

/** DELETE: remove the function; /functions/v1/<name> stops answering. */
export async function DELETE(request: NextRequest, { params }: RouteContext) {
  const { id, name } = await params
  const auth = await requireProjectPermission(request, id, 'project:deploy')
  if ('response' in auth && auth.response) return auth.response
  try {
    await deleteFunctionKeepingHistory(auth.project, name, {
      id: auth.session.user.id,
      email: auth.session.user.email ?? null,
    })
    // Otherwise a running worker keeps answering for the deleted function.
    await restartFunctionsRuntime(auth.project.slug)
    await recordAudit({
      action: 'project.function.delete',
      organizationId: auth.project.organizationId,
      actorId: auth.session.user.id,
      actorEmail: auth.session.user.email,
      targetType: 'project',
      targetId: id,
      metadata: { name },
    })
    return NextResponse.json({ success: true })
  } catch (error) {
    return failure(error)
  }
}
