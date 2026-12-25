import { NextRequest, NextResponse } from 'next/server'

import { recordAudit, requirePanelOwner } from '@/lib/access'
import { prisma } from '@/lib/db'
import { parseOffsiteKey } from '@/lib/offsite'
import { fetchOffsiteFile, listOffsiteFiles, offsiteDownloadUrl, offsiteError, offsiteState, readOffsiteConfig } from '@/lib/offsite-runtime'

/** The copies in the bucket. `?download=<key>` redirects to a short-lived link for one file. */
export async function GET(request: NextRequest) {
  const auth = await requirePanelOwner(request)
  if (auth.response) return auth.response
  try {
    const config = await readOffsiteConfig()
    if (!config) return NextResponse.json({ files: [] })
    const key = request.nextUrl.searchParams.get('download')
    if (key) {
      const url = await offsiteDownloadUrl(config, key)
      return url ? NextResponse.redirect(url) : NextResponse.json({ error: 'No such copy' }, { status: 404 })
    }
    const files = await listOffsiteFiles(config)
    return NextResponse.json({ files: files.sort((a, b) => b.stamp.localeCompare(a.stamp) || a.key.localeCompare(b.key)) })
  } catch (error) {
    return NextResponse.json({ error: offsiteError(error) }, { status: 502 })
  }
}

/** Load one copy into a project's backups: `{"key": "...", "projectId": "..."}`. It restores nothing. */
export async function POST(request: NextRequest) {
  const auth = await requirePanelOwner(request)
  if (auth.response) return auth.response
  try {
    const body = (await request.json().catch(() => null)) as { key?: unknown; projectId?: unknown } | null
    const config = await readOffsiteConfig()
    const file = config && typeof body?.key === 'string' ? parseOffsiteKey(config.prefix, body.key) : null
    if (!config || !file || file.kind === 'functions') return NextResponse.json({ error: 'No such copy' }, { status: 404 })
    const project =
      typeof body?.projectId === 'string'
        ? await prisma.project.findUnique({ where: { id: body.projectId }, select: { id: true, slug: true, name: true, organizationId: true } })
        : null
    if (!project) return NextResponse.json({ error: 'Choose a project' }, { status: 400 })
    if (offsiteState.fetching && !offsiteState.fetching.done) {
      return NextResponse.json({ error: 'Another copy is being loaded. Wait until it is finished.' }, { status: 409 })
    }

    const job = { fileName: file.fileName, project: project.name, done: false, error: null as string | null }
    offsiteState.fetching = job
    void fetchOffsiteFile(config, file.key, project)
      .catch((error) => {
        job.error = offsiteError(error)
      })
      .finally(() => {
        job.done = true
      })
    await recordAudit({
      action: 'project.backup_import',
      organizationId: project.organizationId,
      actorId: auth.session.user.id,
      actorEmail: auth.session.user.email,
      targetType: 'project',
      targetId: project.id,
      metadata: { from: file.fileName },
    })
    return NextResponse.json({ fetching: job }, { status: 202 })
  } catch (error) {
    return NextResponse.json({ error: offsiteError(error) }, { status: 500 })
  }
}
