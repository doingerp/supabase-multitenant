import { redirect } from 'next/navigation'

import { getSessionUser } from '@/lib/auth'
import { prisma } from '@/lib/db'

export const dynamic = 'force-dynamic'

/**
 * Projects are created inside an organization. With one organization there is nothing to choose;
 * otherwise the organizations page is where one is picked, or made first.
 */
export default async function CreateProjectPage() {
  const user = await getSessionUser()
  if (!user) redirect('/auth/login?next=/dashboard/create-project')

  const organizations = await prisma.organization.findMany({
    where: { OR: [{ ownerId: user.id }, { members: { some: { userId: user.id } } }] },
    select: { id: true },
    take: 2,
  })
  redirect(organizations.length === 1 ? `/org/${organizations[0].id}?new=1` : '/organizations?new=project')
}
