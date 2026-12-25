import { createHash } from 'node:crypto'

import type { ProjectBranch } from '@prisma/client'

import { createVerifiedDeployBackup } from './deploy-backup'
import { prisma } from './db'
import { listFunctions, readFunctionFiles, restartFunctionsRuntime } from './edge-functions'
import { filesHash, type FunctionFiles } from './function-files'
import { verifiesJwt } from './function-jwt'
import { deployFunctionVersion } from './function-versions'
import { GithubError } from './github-repo'
import { readMigrationHistory } from './tenant-clone'
import { TenantSqlError, applyTenantMigration, runTenantSql } from './tenant-sql'

/**
 * Merging a branch into its parent (spec 014 US4): the branch's new migrations and changed functions,
 * never rows. Changes made to the branch's tables without a migration are not seen, as on Supabase
 * Cloud.
 */

export class BranchError extends GithubError {}

export interface MergePlan {
  /** Identifies exactly what was reviewed. */
  hash: string
  migrations: { version: string; name: string; sql: string; late: boolean }[]
  /** `conflict`: the parent changed the function too, since the branch was made. */
  functions: { name: string; change: 'new' | 'changed'; conflict: boolean }[]
  /** Migrations the parent has and the branch does not. */
  behind: string[]
}

type Project = { id: string; slug: string }
type Prepared = MergePlan & { files: Record<string, FunctionFiles> }

export async function functionHashes(slug: string): Promise<Record<string, { hash: string; files: FunctionFiles }>> {
  const out: Record<string, { hash: string; files: FunctionFiles }> = {}
  for (const { name } of await listFunctions(slug)) {
    const files = await readFunctionFiles(slug, name)
    out[name] = { hash: filesHash(files), files }
  }
  return out
}

/** Which functions the branch changed, given their hashes when it was made. */
export function changedFunctions(
  base: Record<string, string>,
  branch: Record<string, string>,
  parent: Record<string, string>
): MergePlan['functions'] {
  return Object.keys(branch)
    .sort()
    .filter((name) => branch[name] !== base[name] && branch[name] !== parent[name])
    .map((name) => ({
      name,
      change: name in parent ? ('changed' as const) : ('new' as const),
      conflict: parent[name] !== base[name],
    }))
}

const isNewer = (a: string, b: string) => (/^\d+$/.test(a) && /^\d+$/.test(b) ? BigInt(a) > BigInt(b) : a > b)

async function prepare(parent: Project, branchProject: Project, branch: ProjectBranch): Promise<Prepared> {
  const [ours, theirs, parentFns, branchFns] = await Promise.all([
    readMigrationHistory(parent.slug),
    readMigrationHistory(branchProject.slug),
    functionHashes(parent.slug),
    functionHashes(branchProject.slug),
  ])
  const inParent = new Set(ours.map((m) => m.version))
  const inBranch = new Set(theirs.map((m) => m.version))
  const migrations = theirs
    .filter((m) => !inParent.has(m.version))
    .sort((a, b) => (isNewer(a.version, b.version) ? 1 : -1))
    .map((m) => {
      if (!m.statements?.length) {
        throw new BranchError(`Migration ${m.version} has no SQL recorded in the branch, so it cannot be merged`)
      }
      return {
        version: m.version,
        name: m.name ?? '',
        // The Supabase CLI stores one entry per statement. The newline ends a trailing comment.
        sql: m.statements.length === 1 ? m.statements[0] : m.statements.map((s) => `${s}\n;`).join('\n'),
        late: ours.some((o) => isNewer(o.version, m.version)),
      }
    })
  const hashes = (fns: typeof parentFns) => Object.fromEntries(Object.entries(fns).map(([n, f]) => [n, f.hash]))
  const functions = changedFunctions(branch.baseFunctions as Record<string, string>, hashes(branchFns), hashes(parentFns))
  const hash = createHash('sha256')
    .update(
      JSON.stringify([migrations, functions.map((f) => [f, branchFns[f.name].hash, parentFns[f.name]?.hash ?? null])])
    )
    .digest('hex')
  return {
    hash,
    migrations,
    functions,
    behind: ours.filter((m) => !inBranch.has(m.version)).map((m) => `${m.version}${m.name ? `_${m.name}` : ''}`),
    files: Object.fromEntries(functions.map((f) => [f.name, branchFns[f.name].files])),
  }
}

async function load(branchId: string) {
  const branch = await prisma.projectBranch.findUnique({
    where: { id: branchId },
    include: { parent: { select: { id: true, slug: true } }, project: { select: { id: true, slug: true, status: true } } },
  })
  if (!branch?.project) throw new BranchError('This branch no longer exists', 404)
  if (branch.project.status === 'paused') throw new BranchError('The branch is paused. Resume it first.', 409)
  return { branch, parent: branch.parent, project: branch.project }
}

export async function planMerge(branchId: string): Promise<MergePlan> {
  const { branch, parent, project } = await load(branchId)
  const { hash, migrations, functions, behind } = await prepare(parent, project, branch)
  return { hash, migrations, functions, behind }
}

/** Apply a reviewed plan to the parent. Runs in the parent's deployment queue. */
export async function executeMerge(
  branchId: string,
  planHash: string | null,
  actor: { id: string | null; email: string | null },
  log: (line: string) => Promise<void>
): Promise<{ branchProjectId: string }> {
  const { branch, parent, project } = await load(branchId)
  const plan = await prepare(parent, project, branch)
  if (plan.hash !== planHash) {
    throw new BranchError('The branch or the project changed after you reviewed the merge. Review it again.', 409)
  }
  if (plan.migrations.length) await log(await createVerifiedDeployBackup(parent))

  for (const m of plan.migrations) {
    try {
      await applyTenantMigration(parent.slug, m.name, m.sql, m.version)
    } catch (error) {
      if (!(error instanceof TenantSqlError)) throw error
      throw new BranchError(`migration ${m.version}_${m.name} was rolled back, and nothing after it ran.\n${error.message}`)
    }
    await log(`Applied migration ${m.version}_${m.name}`)
  }
  if (plan.migrations.length) await runTenantSql(parent.slug, `notify pgrst, 'reload schema'`)

  let restart = false
  try {
    for (const { name, change } of plan.functions) {
      const fn = await deployFunctionVersion(parent, name, plan.files[name], actor, {
        origin: 'merge',
        // The project keeps its own setting for a function it already has.
        verifyJwt: change === 'new' ? await verifiesJwt(project, name) : undefined,
      })
      if (fn.restart) restart = true
      await log(`Deployed function ${name} (v${fn.version})`)
    }
  } finally {
    if (restart) await restartFunctionsRuntime(parent.slug)
  }
  return { branchProjectId: project.id }
}
