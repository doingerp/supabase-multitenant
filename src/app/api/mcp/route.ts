import { createMcpHandler } from '@modelcontextprotocol/server'

import { ApiTokenError, requirePlatformAccess } from '@/lib/api-tokens'
import { prisma } from '@/lib/db'
import { createPanelMcpServer } from '@/lib/mcp-server'

export const dynamic = 'force-dynamic'

function refuse(status: number, error: string) {
  return Response.json(
    { error },
    { status, headers: status === 401 ? { 'WWW-Authenticate': 'Bearer' } : undefined }
  )
}

/**
 * The MCP endpoint (spec 014 US2). Every request carries an API token; a browser session is not
 * accepted, so another site cannot drive it through a signed-in user. `?project_ref=<slug>` limits
 * a connection to one project and `?read_only=true` to looking, as on Supabase Cloud. Those are
 * chosen by the client: a token created for one project is limited whatever the URL says.
 */
async function handle(request: Request): Promise<Response> {
  try {
    const actor = await requirePlatformAccess(request, 'read', { allowProjectToken: true })
    if (actor.kind !== 'token') return refuse(401, 'Send an API token as `Authorization: Bearer <token>`')

    const params = new URL(request.url).searchParams
    const ref = params.get('project_ref')
    let projectSlug: string | null = null
    if (ref || actor.projectId) {
      const project = await prisma.project.findFirst({
        where: ref ? { OR: [{ slug: ref }, { id: ref }] } : { id: actor.projectId as string },
        select: { id: true, slug: true, branch: { select: { parentId: true } } },
      })
      // A token for a project also opens that project's branches.
      if (actor.projectId && project?.id !== actor.projectId && project?.branch?.parentId !== actor.projectId) {
        return refuse(403, 'This token is limited to another project')
      }
      if (!project) return refuse(404, 'No such project')
      projectSlug = project.slug
    }
    const readOnly = params.get('read_only') === 'true' || actor.scope === 'read'

    const handler = createMcpHandler(() => createPanelMcpServer({ actor, projectSlug, readOnly }))
    return await handler.fetch(request)
  } catch (error) {
    if (error instanceof ApiTokenError) return refuse(error.status, error.message)
    console.error('MCP error:', error)
    return refuse(500, 'Internal server error')
  }
}

export { handle as POST, handle as GET, handle as DELETE }
