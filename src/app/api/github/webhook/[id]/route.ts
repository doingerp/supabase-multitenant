import { NextRequest, NextResponse } from 'next/server'

import { prisma } from '@/lib/db'
import { enqueueDeployment } from '@/lib/github-deploy'
import { signatureMatches } from '@/lib/github-repo'

/** GitHub sends at most 25 MB. */
const MAX_BODY = 25 * 1024 * 1024

async function readBody(request: NextRequest): Promise<Buffer | null> {
  const chunks: Uint8Array[] = []
  let size = 0
  const reader = request.body?.getReader()
  while (reader) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > MAX_BODY) {
      await reader.cancel()
      return null
    }
    chunks.push(value)
  }
  return Buffer.concat(chunks)
}

const answer = (message: string, status = 202) => NextResponse.json({ message }, { status })

/**
 * GitHub's webhook for one project (spec 014 US3). The signature is the only authentication. The
 * payload only says that something was pushed: the code itself is read from GitHub with the deploy key.
 */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  // One answer for an unknown project and a wrong signature, so neither can be probed.
  const refused = answer('Invalid signature', 401)
  const signature = request.headers.get('x-hub-signature-256')
  if (!signature) return refused
  const repo = await prisma.projectRepository.findUnique({ where: { projectId: id } })
  if (!repo) return refused
  const body = await readBody(request)
  if (!body) return answer('Payload too large', 413)
  if (!signatureMatches(repo.webhookSecret, body, signature)) return refused

  const event = request.headers.get('x-github-event')
  if (event === 'ping') return answer('Connected', 200)
  if (event !== 'push') return answer('Ignored: only pushes deploy')
  let payload: { ref?: unknown; deleted?: unknown; repository?: { full_name?: unknown } }
  try {
    payload = JSON.parse(body.toString('utf8'))
  } catch {
    return answer('Set the webhook content type to application/json', 400)
  }
  if (String(payload.repository?.full_name).toLowerCase() !== repo.repository.toLowerCase()) {
    return answer(`Ignored: this project deploys from ${repo.repository}`)
  }
  if (payload.ref !== `refs/heads/${repo.branch}` || payload.deleted === true) {
    return answer(`Ignored: only pushes to ${repo.branch} deploy`)
  }
  if (!repo.active) return answer('Ignored: run the first deploy in the panel to turn on pushes')
  await enqueueDeployment(repo, { trigger: 'push' })
  return answer('Deploying')
}
