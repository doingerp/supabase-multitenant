import { NextRequest, NextResponse } from 'next/server'

import { recordAudit, requireProjectPermission } from '@/lib/access'
import { EdgeFunctionError, restartFunctionsRuntime } from '@/lib/edge-functions'
import { parseVersion, restoreFunctionVersion } from '@/lib/function-versions'

interface RouteContext {
  params: Promise<{ id: string; name: string; version: string }>
}

/** POST: put an old version live again, as a new version (spec 014 US1). */
export async function POST(request: NextRequest, { params }: RouteContext) {
  const { id, name, version: raw } = await params
  const auth = await requireProjectPermission(request, id, 'project:deploy')
  if ('response' in auth && auth.response) return auth.response
  try {
    const restoredFrom = parseVersion(raw)
    const fn = await restoreFunctionVersion(auth.project, name, restoredFrom, {
      id: auth.session.user.id,
      email: auth.session.user.email ?? null,
    })
    if (fn.replaced) await restartFunctionsRuntime(auth.project.slug)
    await recordAudit({
      action: 'project.function.restore',
      organizationId: auth.project.organizationId,
      actorId: auth.session.user.id,
      actorEmail: auth.session.user.email,
      targetType: 'project',
      targetId: id,
      metadata: { name: fn.name, version: fn.version, restoredFrom },
    })
    return NextResponse.json({ function: fn })
  } catch (error) {
    if (error instanceof EdgeFunctionError) {
      return NextResponse.json({ error: error.message }, { status: error.status })
    }
    console.error('Function restore error:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
