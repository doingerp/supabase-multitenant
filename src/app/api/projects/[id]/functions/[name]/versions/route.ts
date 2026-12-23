import { NextRequest, NextResponse } from 'next/server'

import { requireProjectPermission } from '@/lib/access'
import { EdgeFunctionError } from '@/lib/edge-functions'
import { listFunctionVersions } from '@/lib/function-versions'

interface RouteContext {
  params: Promise<{ id: string; name: string }>
}

/** GET: a function's versions, newest first, without source (spec 014 US1). */
export async function GET(request: NextRequest, { params }: RouteContext) {
  const { id, name } = await params
  const auth = await requireProjectPermission(request, id, 'project:deploy')
  if ('response' in auth && auth.response) return auth.response
  try {
    return NextResponse.json({ versions: await listFunctionVersions(auth.project.id, name) })
  } catch (error) {
    if (error instanceof EdgeFunctionError) {
      return NextResponse.json({ error: error.message }, { status: error.status })
    }
    console.error('Function versions error:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
