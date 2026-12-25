import { NextRequest, NextResponse } from 'next/server'

import { recordAudit, requireProjectPermission } from '@/lib/access'
import { readImportState, startCloudImport } from '@/lib/cloud-import'
import { parseCloudUrl } from '@/lib/cloud-source'

interface RouteContext {
  params: Promise<{ id: string }>
}

/**
 * Import a Supabase Cloud project into this one. It replaces the content, so it needs `backup:restore`, and
 * for a project that is not empty also its name in `overwrite`.
 */

export async function GET(request: NextRequest, { params }: RouteContext) {
  const { id } = await params
  try {
    const auth = await requireProjectPermission(request, id, 'backup:restore')
    if (auth.response) return auth.response
    return NextResponse.json({ import: await readImportState(id) })
  } catch (error) {
    console.error('Read import error:', error instanceof Error ? error.message : error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

export async function POST(request: NextRequest, { params }: RouteContext) {
  const { id } = await params
  try {
    const auth = await requireProjectPermission(request, id, 'backup:restore')
    if (auth.response) return auth.response

    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null
    const parsed = parseCloudUrl(typeof body?.connection === 'string' ? body.connection : '')
    if ('error' in parsed) return NextResponse.json({ error: parsed.error }, { status: 400 })
    const withData = body?.withData === true
    const serviceKey = typeof body?.serviceKey === 'string' ? body.serviceKey.trim() : ''
    if (serviceKey && !/^[\w.-]+$/.test(serviceKey)) return NextResponse.json({ error: 'The service role key is not valid' }, { status: 400 })

    if (body?.overwrite !== undefined && body.overwrite !== auth.project.name) {
      return NextResponse.json({ error: 'Type the name of this project to overwrite it' }, { status: 400 })
    }
    const overwrite = body?.overwrite !== undefined

    const project = { id: auth.project.id, slug: auth.project.slug, status: auth.project.status }
    const started = await startCloudImport(project, { source: parsed.source, withData, serviceKey: serviceKey || null, overwrite })
    if (!started.ok) return NextResponse.json({ error: started.error, content: started.content }, { status: started.status })
    await recordAudit({
      action: 'project.cloud_import',
      organizationId: auth.project.organizationId,
      actorId: auth.session.user.id,
      actorEmail: auth.session.user.email,
      targetType: 'project',
      targetId: id,
      metadata: { from: parsed.source.ref, withData, withFiles: Boolean(serviceKey), overwrite },
    })
    return NextResponse.json({ import: started.state }, { status: 202 })
  } catch (error) {
    console.error('Cloud import error:', error instanceof Error ? error.message : error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
