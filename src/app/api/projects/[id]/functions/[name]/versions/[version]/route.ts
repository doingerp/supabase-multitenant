import { NextRequest, NextResponse } from 'next/server'

import { requireProjectPermission } from '@/lib/access'
import { EdgeFunctionError } from '@/lib/edge-functions'
import { parseVersion, readFunctionVersion } from '@/lib/function-versions'

interface RouteContext {
  params: Promise<{ id: string; name: string; version: string }>
}

/** GET: the source of one version (spec 014 US1). */
export async function GET(request: NextRequest, { params }: RouteContext) {
  const { id, name, version: raw } = await params
  const auth = await requireProjectPermission(request, id, 'project:deploy')
  if ('response' in auth && auth.response) return auth.response
  try {
    const version = parseVersion(raw)
    return NextResponse.json({ name, version, source: await readFunctionVersion(auth.project.id, name, version) })
  } catch (error) {
    if (error instanceof EdgeFunctionError) {
      return NextResponse.json({ error: error.message }, { status: error.status })
    }
    console.error('Function version error:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
