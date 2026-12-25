import { NextRequest, NextResponse } from 'next/server'

import { recordAudit, requirePanelOwner } from '@/lib/access'
import { DEFAULT_KEEP, type OffsiteConfig } from '@/lib/offsite'
import { offsitePass, offsiteState, readOffsiteConfig, removeOffsiteConfig, saveOffsiteConfig } from '@/lib/offsite-runtime'

/** Where backups are copied to outside this server. Panel owner only; the secret is write-only. */

function view(config: OffsiteConfig | null) {
  if (!config) return { configured: false, keep: DEFAULT_KEEP, running: offsiteState.running, fetching: offsiteState.fetching }
  const { secretAccessKey, ...rest } = config
  return { configured: true, hasSecret: Boolean(secretAccessKey), ...rest, running: offsiteState.running, fetching: offsiteState.fetching }
}

function failed(error: unknown) {
  console.error('Off-server backups error:', error instanceof Error ? error.message : error)
  return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
}

export async function GET(request: NextRequest) {
  try {
    const auth = await requirePanelOwner(request)
    if (auth.response) return auth.response
    return NextResponse.json(view(await readOffsiteConfig()))
  } catch (error) {
    return failed(error)
  }
}

/** Save the settings after testing them, and send the first copies. `{"run": true}` only sends copies. */
export async function POST(request: NextRequest) {
  try {
    const auth = await requirePanelOwner(request)
    if (auth.response) return auth.response
    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null
    if (!body) return NextResponse.json({ error: 'Send the settings as JSON' }, { status: 400 })

    if (body.run !== true) {
      const saved = await saveOffsiteConfig(body)
      if ('error' in saved) return NextResponse.json({ error: saved.error }, { status: 400 })
      await recordAudit({
        action: 'system.offsite_write',
        actorId: auth.session.user.id,
        actorEmail: auth.session.user.email,
        targetType: 'system',
        metadata: { endpoint: saved.config.endpoint, bucket: saved.config.bucket, prefix: saved.config.prefix, keep: saved.config.keep },
      })
    }
    // Large projects take longer than a request may.
    void offsitePass().catch((error) => console.error('[offsite] pass failed:', error instanceof Error ? error.message : error))
    return NextResponse.json({ ...view(await readOffsiteConfig()), running: true })
  } catch (error) {
    return failed(error)
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const auth = await requirePanelOwner(request)
    if (auth.response) return auth.response
    await removeOffsiteConfig()
    await recordAudit({ action: 'system.offsite_remove', actorId: auth.session.user.id, actorEmail: auth.session.user.email, targetType: 'system' })
    return NextResponse.json(view(null))
  } catch (error) {
    return failed(error)
  }
}
