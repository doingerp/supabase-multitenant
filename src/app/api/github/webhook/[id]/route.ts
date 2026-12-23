import type { ProjectRepository } from '@prisma/client'
import { NextRequest, NextResponse } from 'next/server'

import { createBranch, deleteBranchWhenMade } from '@/lib/branches'
import { prisma } from '@/lib/db'
import { enqueueDeployment } from '@/lib/github-deploy'
import { GithubError, signatureMatches } from '@/lib/github-repo'

interface Payload {
  ref?: unknown
  deleted?: unknown
  repository?: { full_name?: unknown }
  action?: unknown
  number?: unknown
  pull_request?: { base?: { ref?: unknown }; head?: { ref?: unknown; repo?: { full_name?: unknown } | null } }
}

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
  if (event !== 'push' && event !== 'pull_request') return answer('Ignored: only pushes and pull requests are used')
  let payload: Payload
  try {
    payload = JSON.parse(body.toString('utf8'))
  } catch {
    return answer('Set the webhook content type to application/json', 400)
  }
  if (String(payload.repository?.full_name).toLowerCase() !== repo.repository.toLowerCase()) {
    return answer(`Ignored: this project deploys from ${repo.repository}`)
  }
  if (event === 'pull_request') return pullRequest(repo, payload)

  const gitBranch = /^refs\/heads\/(.+)$/.exec(String(payload.ref))?.[1]
  if (!gitBranch || payload.deleted === true) return answer('Ignored: not a push to a branch')
  if (!repo.active) return answer('Ignored: run the first deploy in the panel to turn on pushes')
  if (gitBranch === repo.branch) {
    await enqueueDeployment(repo, { trigger: 'push' })
    return answer('Deploying')
  }
  const branch = await prisma.projectBranch.findFirst({ where: { parentId: id, gitBranch } })
  if (!branch) return answer(`Ignored: only pushes to ${repo.branch}, or to a git branch with a panel branch, deploy`)
  // One that is still being made reads the newest commit when it is done.
  if (branch.status !== 'ready' || !branch.projectId) return answer(`Ignored: the branch "${branch.name}" is ${branch.status}`)
  await enqueueDeployment({ projectId: branch.projectId, repository: repo.repository, branch: gitBranch }, { trigger: 'push' })
  return answer(`Deploying to the branch "${branch.name}"`)
}

/** Make a branch when a pull request opens, and remove it when that closes. Off unless turned on. */
async function pullRequest(repo: ProjectRepository, payload: Payload) {
  const { action, number, pull_request: pr } = payload
  if (typeof number !== 'number' || !Number.isInteger(number) || !pr) return answer('Invalid payload', 400)
  const parentId = repo.projectId

  if (action === 'closed') {
    const branch = await prisma.projectBranch.findFirst({ where: { parentId, prNumber: number } })
    if (!branch) return answer('Ignored: this pull request has no branch')
    // Takes longer than GitHub waits. A merged pull request reaches the main project as a push.
    void deleteBranchWhenMade(branch).catch((error) => console.error(`[github] could not remove branch ${branch.name}:`, error))
    return answer(`Removing the branch "${branch.name}"`)
  }
  if (action !== 'opened' && action !== 'reopened') return answer('Ignored: nothing to do for this action')
  if (!repo.active || !repo.prBranches) return answer('Ignored: branches for pull requests are off')
  if (pr.base?.ref !== repo.branch) return answer(`Ignored: only pull requests into ${repo.branch} get a branch`)
  // Anyone can open a pull request from a fork, so its code must never run here.
  if (String(pr.head?.repo?.full_name).toLowerCase() !== repo.repository.toLowerCase()) {
    return answer('Ignored: pull requests from forks do not get a branch')
  }
  try {
    const branch = await createBranch(
      parentId,
      { name: `pr-${number}`, gitBranch: pr.head?.ref, prNumber: number },
      { id: null, email: null }
    )
    return answer(`Making the branch "${branch.name}"`)
  } catch (error) {
    if (!(error instanceof GithubError)) throw error
    // Nobody reads webhook answers, so say it where deployments are shown.
    await prisma.projectDeployment.create({
      data: {
        projectId: parentId,
        trigger: 'push',
        status: 'failed',
        repository: repo.repository,
        branch: repo.branch,
        commitMessage: `Branch for pull request #${number}`,
        log: `Not made: ${error.message}`,
        finishedAt: new Date(),
      },
    })
    return answer(`Not made: ${error.message}`)
  }
}
