import type { Prisma } from '@prisma/client'

import { prisma } from './db'

/** Branches of one project that may run at the same time. Each has its own database. */
export const MAX_ACTIVE_BRANCHES = 3

export const BRANCH_LIMIT_MESSAGE = `This project already has ${MAX_ACTIVE_BRANCHES} active branches. Merge, pause or delete one first.`

/** Branches that use memory: being made, or with a project that is not paused. */
export function countActiveBranches(
  parentId: string,
  options: { exceptProjectId?: string; db?: Prisma.TransactionClient } = {}
): Promise<number> {
  return (options.db ?? prisma).projectBranch.count({
    where: {
      parentId,
      OR: [
        { projectId: null, status: 'creating' },
        { project: { status: { not: 'paused' }, ...(options.exceptProjectId && { id: { not: options.exceptProjectId } }) } },
      ],
    },
  })
}

/** Starting a paused branch must not go around the limit. */
export async function assertMayStart(project: { id: string; status: string }): Promise<void> {
  if (project.status !== 'paused') return
  const branch = await prisma.projectBranch.findUnique({ where: { projectId: project.id }, select: { parentId: true } })
  if (!branch) return
  const others = await countActiveBranches(branch.parentId, { exceptProjectId: project.id })
  if (others >= MAX_ACTIVE_BRANCHES) throw new Error(BRANCH_LIMIT_MESSAGE)
}
