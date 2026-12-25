import { execFile, spawn } from 'node:child_process'
import { createWriteStream, promises as fs } from 'node:fs'
import path from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { promisify } from 'node:util'

import { DEFAULT_SCHEMAS, createDatabaseBackup, createStorageBackup, dbContainerName, tenantDatabaseName } from '@/lib/backup'
import { type CloudSource, describeContent, rewriteAddress, safeObjectPath } from '@/lib/cloud-source'
import { prisma } from '@/lib/db'
import { runWithStdin } from '@/lib/exec-stdin'
import { AUTO_RLS_FUNCTION, AUTO_RLS_KEY, AUTO_RLS_SQL } from '@/lib/new-project-options'
import { getProjectVolumesPath } from '@/lib/paths'
import { type StructureSource, OWN_SCHEMAS, adminJson, adminSql, copyStructure } from '@/lib/tenant-clone'
import { cleanSqlError, sqlLiteral } from '@/lib/tenant-sql'

/**
 * Import a Supabase Cloud project into a project here. One that is not empty is replaced, but only when the
 * person asked for that, and after a backup of it.
 *
 * The clients (psql, pg_dump) run in the new project's own database container, so they match its
 * Postgres. The Cloud side is only read, inside read-only transactions. Rows are loaded with
 * `session_replication_role = replica`, so no trigger runs: importing a customer must not greet them.
 */

const execFileAsync = promisify(execFile)

export interface ImportStep {
  text: string
  level: 'info' | 'warning'
}

export interface ImportState {
  /** The old content is gone, so starting again after a failure loses nothing more. */
  cleared?: boolean
  status: 'running' | 'done' | 'failed'
  ref: string
  withData: boolean
  withFiles: boolean
  phase: string
  steps: ImportStep[]
  error: string | null
  startedAt: string
  finishedAt: string | null
}

export interface ImportOptions {
  /** Replace a project that is not empty. */
  overwrite?: boolean
  source: CloudSource
  withData: boolean
  /** The Cloud project's service role key. With it, the uploaded files are copied. */
  serviceKey: string | null
}

// One per project, on the process: the routes are separate bundles.
const holder = globalThis as unknown as { __cloudImports?: Map<string, ImportState> }
const running: Map<string, ImportState> = (holder.__cloudImports ??= new Map())

const settingKey = (projectId: string) => `import:${projectId}`

async function persist(projectId: string, state: ImportState): Promise<void> {
  const value = JSON.stringify(state)
  await prisma.panelSettings.upsert({
    where: { key: settingKey(projectId) },
    update: { value },
    create: { key: settingKey(projectId), value },
  })
}

export async function readImportState(projectId: string): Promise<ImportState | null> {
  const live = running.get(projectId)
  if (live) return live
  const row = await prisma.panelSettings.findUnique({ where: { key: settingKey(projectId) } })
  if (!row) return null
  const state = JSON.parse(row.value) as ImportState
  // Saved as running, but no longer in this process: the panel restarted in between.
  if (state.status === 'running') return { ...state, status: 'failed', error: 'The panel restarted during the import. Start it again.' }
  return state
}

// ---------------------------------------------------------------------------
// Talking to both databases
// ---------------------------------------------------------------------------

/** docker exec with the password in the environment, never in an argument another process can read. */
function cloudCommand(slug: string, source: CloudSource, tool: string, args: string[]) {
  return {
    args: [
      'exec', '-i', '-e', 'PGPASSWORD', '-e', 'PGSSLMODE=require', '-e', 'PGCONNECT_TIMEOUT=15', dbContainerName(slug),
      tool, '-h', source.host, '-p', String(source.port), '-U', source.user, '-d', source.database, ...args,
    ],
    env: { ...process.env, PGPASSWORD: source.password },
  }
}

export function cloudError(stderr: string): string {
  if (/password authentication failed|SASL|Wrong password/i.test(stderr)) return 'Supabase refused the database password'
  if (/tenant or user not found/i.test(stderr)) return 'Supabase does not know this project in that region. Copy the connection string again.'
  if (/could not translate host name/i.test(stderr)) return 'The address of the pooler does not exist. Copy the connection string again.'
  if (/server version mismatch/i.test(stderr)) return 'The Cloud project runs a newer Postgres than this server. Update this server first.'
  return cleanSqlError(stderr) || 'Supabase closed the connection'
}

async function cloudSql(slug: string, source: CloudSource, sql: string): Promise<string> {
  const command = cloudCommand(slug, source, 'psql', ['-X', '-q', '-tA', '-v', 'ON_ERROR_STOP=1', '-f', '-'])
  const { code, stdout, stderr } = await runWithStdin('docker', command.args, `begin transaction read only;\n${sql};\ncommit;\n`, {
    env: command.env,
    timeoutMs: 120_000,
  })
  if (code !== 0) throw new Error(cloudError(stderr))
  return stdout.trim()
}

async function cloudJson<T>(slug: string, source: CloudSource, query: string): Promise<T[]> {
  return JSON.parse(await cloudSql(slug, source, `select coalesce(json_agg(row_to_json(q)), '[]') from (${query}) q`)) as T[]
}

/**
 * Stream a Cloud command's output into the project as one transaction.
 *
 * COMMIT is written only after the sender ended well. If it breaks off, psql sees the end of its input
 * without a COMMIT, and Postgres undoes everything.
 */
async function loadFromCloud(
  slug: string, source: CloudSource, tool: string, args: string[], before: string, after: string
): Promise<void> {
  const database = await tenantDatabaseName(slug)
  const from = cloudCommand(slug, source, tool, args)
  const reader = spawn('docker', from.args, { env: from.env, stdio: ['ignore', 'pipe', 'pipe'] })
  const writer = spawn(
    'docker',
    ['exec', '-i', dbContainerName(slug), 'psql', '-X', '-q', '-U', 'supabase_admin', '-d', database, '-v', 'ON_ERROR_STOP=1', '-f', '-'],
    { stdio: ['pipe', 'ignore', 'pipe'] }
  )
  let readError = ''
  let writeError = ''
  reader.stderr.on('data', (c) => (readError = (readError + c).slice(-4000)))
  writer.stderr.on('data', (c) => (writeError = (writeError + c).slice(-4000)))
  writer.stdin.on('error', () => undefined) // psql stopped; its exit code says why
  const closed = (child: ReturnType<typeof spawn>) =>
    new Promise<number>((resolve, reject) => {
      child.on('error', reject)
      child.on('close', (code) => resolve(code ?? 1))
    })
  const written = closed(writer).then((code) => {
    if (code !== 0) reader.kill()
    return code
  })
  const read = closed(reader)

  writer.stdin.write(`begin;\nset local session_replication_role = replica;\n${before}\n`)
  reader.stdout.pipe(writer.stdin, { end: false })
  const readCode = await read
  // No line break first: inside a COPY an empty line would be one more row.
  if (readCode === 0) writer.stdin.end(`${after}\ncommit;\n`)
  else writer.stdin.end()
  const writeCode = await written
  if (writeCode !== 0) throw new Error(cleanSqlError(writeError) || 'The rows could not be written')
  if (readCode !== 0) throw new Error(cloudError(readError))
}

/** Copy one of Supabase's own tables, using the columns both sides have. */
async function copyPlatformTable(slug: string, source: CloudSource, schema: string, table: string): Promise<void> {
  const query = `select quote_ident(column_name) as name from information_schema.columns
    where table_schema = ${sqlLiteral(schema)} and table_name = ${sqlLiteral(table)} and is_generated = 'NEVER' order by ordinal_position`
  const [there, here] = await Promise.all([
    cloudJson<{ name: string }>(slug, source, query),
    adminJson<{ name: string }>(slug, query),
  ])
  const own = new Set(here.map((c) => c.name))
  const columns = there.map((c) => c.name).filter((c) => own.has(c)).join(', ')
  await loadFromCloud(
    slug, source, 'psql',
    ['-X', '-q', '-v', 'ON_ERROR_STOP=1', '-c', `copy (select ${columns} from ${schema}.${table}) to stdout`],
    `copy ${schema}.${table} (${columns}) from stdin;`,
    '\\.'
  )
}

// ---------------------------------------------------------------------------
// The import
// ---------------------------------------------------------------------------

/** `content` is set when the project is not empty: the person may then ask to overwrite it. */
export type StartResult = { ok: true; state: ImportState } | { ok: false; status: number; error: string; content?: string }

interface Project {
  id: string
  slug: string
  status: string
}

export async function startCloudImport(project: Project, options: ImportOptions): Promise<StartResult> {
  if (running.has(project.id)) return { ok: false, status: 409, error: 'An import is already running' }
  if (project.status !== 'active') return { ok: false, status: 409, error: 'Deploy the project first, and wait until it runs' }
  const apiUrl = await prisma.projectEnvVar.findUnique({
    where: { projectId_key: { projectId: project.id, key: 'API_EXTERNAL_URL' } },
    select: { value: true },
  })
  if (!apiUrl?.value) return { ok: false, status: 409, error: 'This project has no public API address yet' }

  const previous = await readImportState(project.id)
  const state: ImportState = {
    status: 'running', ref: options.source.ref, withData: options.withData, withFiles: Boolean(options.serviceKey),
    phase: 'Checking both projects', steps: [], error: null, startedAt: new Date().toISOString(), finishedAt: null,
  }
  let backupFirst = false
  running.set(project.id, state)
  try {
    // Before anything is written, so these answers reach the person at once.
    const content = await contentOf(project.slug)
    // What a failed import left behind may go. If it failed before that, the content is still the person's.
    const leftover = previous?.status === 'failed' && previous.cleared === true
    if (content && !leftover && !options.overwrite) {
      running.delete(project.id)
      return { ok: false, status: 409, error: `This project is not empty: it has ${content}.`, content }
    }
    state.cleared = leftover
    backupFirst = Boolean(content) && !leftover
    await check(project.slug, options.source)
    if (options.serviceKey) await checkServiceKey(project.slug, options.source, options.serviceKey)
    await persist(project.id, state)
  } catch (error) {
    running.delete(project.id)
    return { ok: false, status: 400, error: error instanceof Error ? error.message : 'The check failed' }
  }

  void importProject(project, options, apiUrl.value, state, backupFirst)
    .then(
      () => {
        state.status = 'done'
        state.phase = 'Finished'
      },
      (error) => {
        state.status = 'failed'
        state.error = error instanceof Error ? error.message : 'The import failed'
      }
    )
    .then(async () => {
      state.finishedAt = new Date().toISOString()
      await persist(project.id, state)
      running.delete(project.id)
    })
    .catch((error) => console.error('[cloud-import] state not saved:', error instanceof Error ? error.message : error))
  return { ok: true, state }
}

/** What is in the project, in words, or '' when it is empty. */
async function contentOf(slug: string): Promise<string> {
  try {
    const [found] = await adminJson<{ tables: number; functions: number; users: number; buckets: number; cron: boolean }>(
      slug,
      `with own as (select to_regnamespace(quote_ident(name)) as oid from (${OWN_SCHEMAS}) s)
       select (select count(*) from pg_class c where relnamespace in (select oid from own) and relkind in ('r', 'p', 'v', 'm', 'f')
                 and not exists (select 1 from pg_depend d where d.classid = 'pg_class'::regclass and d.objid = c.oid and d.deptype = 'e'))::int as tables,
              (select count(*) from pg_proc p where p.pronamespace in (select oid from own)
                 and p.proname <> ${sqlLiteral(AUTO_RLS_FUNCTION)}
                 and not exists (select 1 from pg_depend d where d.classid = 'pg_proc'::regclass and d.objid = p.oid and d.deptype = 'e'))::int as functions,
              (select count(*) from auth.users)::int as users, (select count(*) from storage.buckets)::int as buckets,
              to_regclass('cron.job') is not null as cron`
    )
    const [{ n: jobs }] = found.cron ? await adminJson<{ n: number }>(slug, 'select count(*)::int as n from cron.job') : [{ n: 0 }]
    return describeContent({ ...found, jobs })
  } catch {
    throw new Error('The database of this project is not ready. Deploy it, wait a minute and try again.')
  }
}

async function check(slug: string, source: CloudSource): Promise<void> {
  const wanted = await cloudJson<{ name: string }>(slug, source, 'select extname as name from pg_extension')
  const available = new Set((await adminJson<{ name: string }>(slug, 'select name from pg_available_extensions')).map((e) => e.name))
  const missing = wanted.map((e) => e.name).filter((name) => !available.has(name))
  if (missing.length) throw new Error(`This server does not have these extensions: ${missing.join(', ')}. Nothing was imported.`)
}

/**
 * Supabase answers a wrong key, or the anon key, like a visitor: files "do not exist", and no bucket is
 * listed. So a key is right when it sees the buckets that the database has.
 */
async function checkServiceKey(slug: string, source: CloudSource, key: string): Promise<void> {
  const [{ n }] = await cloudJson<{ n: number }>(slug, source, 'select count(*)::int as n from storage.buckets')
  if (!n) return
  const response = await fetch(`https://${source.ref}.supabase.co/storage/v1/bucket`, {
    headers: { apikey: key, authorization: `Bearer ${key}` },
    redirect: 'error',
  }).catch(() => {
    throw new Error('The files of the Cloud project cannot be reached')
  })
  const buckets: unknown = await response.json().catch(() => null)
  if (!response.ok || !Array.isArray(buckets) || buckets.length === 0) {
    throw new Error('Supabase refused the service role key. Copy the service_role key, not the anon key. Nothing was imported.')
  }
}

/** Where the Storage service keeps this project's files: one folder per bucket. */
async function filesPath(project: Project): Promise<string> {
  const row = await prisma.projectEnvVar.findFirst({ where: { projectId: project.id, key: 'GLOBAL_S3_BUCKET' }, select: { value: true } })
  return path.join(getProjectVolumesPath(project.slug), 'storage', row?.value?.trim() || 'stub', project.slug)
}

/** The rows of the files are gone, so the files would only fill the disk. */
async function clearFiles(project: Project): Promise<void> {
  const base = await filesPath(project)
  const buckets = await fs.readdir(base).catch(() => [])
  for (const bucket of buckets) await fs.rm(path.join(base, bucket), { recursive: true, force: true })
}

async function importProject(project: Project, options: ImportOptions, apiUrl: string, state: ImportState, backupFirst: boolean): Promise<void> {
  const { slug } = project
  const { source, withData, serviceKey } = options
  const info = (text: string) => void state.steps.push({ text, level: 'info' })
  const warn = (text: string) => void state.steps.push({ text, level: 'warning' })
  const phase = async (text: string) => {
    state.phase = text
    await persist(project.id, state)
  }

  let addresses = 0
  const rewrite = (sql: string) => {
    const result = rewriteAddress(sql, source.ref, apiUrl)
    addresses += result.count
    return result.sql
  }

  const ownSchemas = (await adminJson<{ name: string }>(slug, OWN_SCHEMAS)).map((s) => s.name)
  if (backupFirst) {
    await phase('Making a backup of this project')
    try {
      await createDatabaseBackup(project, { schemas: [...new Set([...DEFAULT_SCHEMAS, ...ownSchemas])], reason: 'overwrite' })
      await createStorageBackup(project, { reason: 'overwrite' })
    } catch (error) {
      throw new Error(`The backup failed, so nothing was overwritten. ${error instanceof Error ? error.message : ''}`.trim())
    }
    info('A backup of the old content was made. It is in the list of backups.')
  }

  // From here on the old content goes: a new project has none, and otherwise it was agreed to.
  state.cleared = true
  await phase('Clearing this project')
  const others = ownSchemas.filter((name) => name !== 'public')
  if (others.length) {
    await adminSql(
      slug,
      `set client_min_messages = warning;
do $$ declare s text; begin
  foreach s in array array[${others.map((name) => sqlLiteral(name)).join(', ')}] loop execute format('drop schema if exists %I cascade', s); end loop;
end $$;`
    )
  }
  await adminSql(
    slug,
    `set client_min_messages = warning; set session_replication_role = replica;
truncate auth.users, auth.identities, storage.buckets, storage.objects cascade;
do $$ begin
  if to_regclass('cron.job') is not null then perform cron.unschedule(jobid) from cron.job; end if;
  if to_regclass('supabase_migrations.schema_migrations') is not null then truncate supabase_migrations.schema_migrations; end if;
end $$;`
  )

  await clearFiles(project)

  await phase('Copying the structure')
  const structure: StructureSource = {
    json: (query) => cloudJson(slug, source, query),
    async dumpSchema(idents) {
      // Schemas other than public are not emptied by copyStructure.
      for (const ident of idents.filter((i) => i !== 'public')) {
        await adminSql(slug, `set client_min_messages = warning; drop schema if exists ${ident} cascade`)
      }
      const command = cloudCommand(slug, source, 'pg_dump', ['--schema-only', ...idents.map((i) => `--schema=${i}`)])
      const dump = await runWithStdin('docker', command.args, '', { env: command.env, timeoutMs: 300_000 })
      if (dump.code !== 0) throw new Error(cloudError(dump.stderr))
      return dump.stdout
    },
    rewrite,
  }
  const schemas = await copyStructure(structure, slug, async (line) => warn(line))
  const schemaList = schemas.map((s) => sqlLiteral(s)).join(', ')

  await phase('Copying the buckets')
  await copyPlatformTable(slug, source, 'storage', 'buckets')
  await importJobs(slug, source, rewrite, info, warn)

  if (withData) {
    await phase('Copying the rows')
    const idents = await cloudJson<{ i: string }>(slug, source, `select quote_ident(nspname) as i from pg_namespace where nspname in (${schemaList})`)
    await loadFromCloud(slug, source, 'pg_dump', ['--data-only', '--no-owner', ...idents.map(({ i }) => `--schema=${i}`)], '', '')
    await phase('Copying the users')
    await copyPlatformTable(slug, source, 'auth', 'users')
    await copyPlatformTable(slug, source, 'auth', 'identities')
  }
  if (serviceKey) {
    await phase('Copying the files')
    await copyFiles(project, source, serviceKey, state, info, warn)
  }

  await phase('Comparing both projects')
  await compare(slug, source, schemaList, withData, info, warn)
  if (addresses) info(`The address of the old project was replaced in ${addresses} places`)
  await remarks(slug, source, schemaList, warn)

  // The import replaced `public`, and with it the "Automatic RLS" this project was created with.
  const autoRls = await prisma.projectEnvVar.findUnique({
    where: { projectId_key: { projectId: project.id, key: AUTO_RLS_KEY } },
    select: { value: true },
  })
  if (autoRls?.value === 'true') await adminSql(slug, AUTO_RLS_SQL)
}

async function importJobs(
  slug: string, source: CloudSource, rewrite: (sql: string) => string, info: (t: string) => void, warn: (t: string) => void
): Promise<void> {
  const [{ exists }] = await cloudJson<{ exists: boolean }>(slug, source, "select to_regclass('cron.job') is not null as exists")
  if (!exists) return
  const jobs = await cloudJson<{ id: number; name: string | null; schedule: string; command: string }>(
    slug, source, 'select jobid as id, jobname as name, schedule, command from cron.job order by jobid'
  )
  let added = 0
  for (const job of jobs) {
    const name = job.name ?? `cloud-job-${job.id}`
    try {
      // The last argument is `active`: never on, not even for a moment.
      await adminSql(
        slug,
        `select cron.schedule_in_database(${[name, job.schedule, rewrite(job.command)].map((v) => sqlLiteral(v)).join(', ')}, current_database(), 'postgres', false)`
      )
      added++
    } catch (error) {
      warn(`Not copied: scheduled job ${name} (${error instanceof Error ? error.message.split('\n')[0] : error})`)
    }
  }
  if (added) info(`${added} scheduled jobs copied, all switched off. Switch them on in Studio → Integrations → Cron.`)
}

interface StoredObject {
  bucket: string
  name: string
  version: string | null
  size: number
  type: string | null
  cache: string | null
}

async function copyFiles(
  project: Project, source: CloudSource, serviceKey: string, state: ImportState, info: (t: string) => void, warn: (t: string) => void
): Promise<void> {
  const { slug } = project
  const PAGE = 5000
  const objects: StoredObject[] = []
  for (let offset = 0; ; offset += PAGE) {
    const page = await cloudJson<StoredObject>(
      slug, source,
      `select bucket_id as bucket, name, version, coalesce((metadata->>'size')::bigint, 0) as size, metadata->>'mimetype' as type,
              metadata->>'cacheControl' as cache from storage.objects order by id limit ${PAGE} offset ${offset}`
    )
    objects.push(...page)
    if (page.length < PAGE) break
  }
  const total = objects.reduce((sum, o) => sum + o.size, 0)
  const root = path.join(getProjectVolumesPath(slug), 'storage')
  const disk = await fs.statfs(root)
  if (total > disk.bavail * disk.bsize * 0.8) {
    throw new Error(`The files need ${Math.ceil(total / 1024 ** 3)} GB, and this server does not have enough free space`)
  }
  const base = await filesPath(project)

  const failed: string[] = []
  let done = 0
  const queue = [...objects]
  const worker = async () => {
    for (let object = queue.shift(); object; object = queue.shift()) {
      try {
        await copyFile(base, source.ref, serviceKey, object)
        state.phase = `Copying the files (${++done} of ${objects.length})`
      } catch (error) {
        failed.push(`${object.bucket}/${object.name}: ${error instanceof Error ? error.message : error}`)
        // A wrong key fails for every file: stop at once.
        if (error instanceof KeyRefused) throw error
      }
    }
  }
  await Promise.all([1, 2, 3, 4].map(worker))
  await copyPlatformTable(slug, source, 'storage', 'objects')
  info(`${done} of ${objects.length} files copied`)
  for (const line of failed.slice(0, 20)) warn(`File not copied: ${line}`)
  if (failed.length > 20) warn(`${failed.length - 20} more files were not copied`)
}

class KeyRefused extends Error {}

async function copyFile(base: string, ref: string, key: string, object: StoredObject): Promise<void> {
  const relative = safeObjectPath(object.bucket, object.name, object.version)
  if (!relative) throw new Error('its name is not allowed')
  const target = path.join(base, relative)
  const url = `https://${ref}.supabase.co/storage/v1/object/${[object.bucket, ...object.name.split('/')].map(encodeURIComponent).join('/')}`
  const response = await fetch(url, { headers: { apikey: key, authorization: `Bearer ${key}` }, redirect: 'error' })
  if (response.status === 401 || response.status === 403 || (response.status === 400 && /jws|jwt|signature/i.test(await response.clone().text()))) {
    throw new KeyRefused('Supabase refused the service role key')
  }
  if (!response.ok || !response.body) throw new Error(`Supabase answered ${response.status}`)
  await fs.mkdir(path.dirname(target), { recursive: true })
  await pipeline(Readable.fromWeb(response.body as never), createWriteStream(target))
  const { size } = await fs.stat(target)
  if (size !== object.size) throw new Error(`${size} of ${object.size} bytes arrived`)
  // Where the Storage service keeps the type and cache setting of a file on disk.
  await execFileAsync('setfattr', ['-n', 'user.supabase.content-type', '-v', object.type || 'application/octet-stream', target])
  if (object.cache) await execFileAsync('setfattr', ['-n', 'user.supabase.cache-control', '-v', object.cache, target])
}

async function compare(
  slug: string, source: CloudSource, schemaList: string, withData: boolean, info: (t: string) => void, warn: (t: string) => void
): Promise<void> {
  const own = (oid: string) => `not exists (select 1 from pg_depend d where d.objid = ${oid} and d.deptype = 'e')`
  const query = `
    select 'tables' as what, count(*)::int as n from pg_class c join pg_namespace s on s.oid = relnamespace where nspname in (${schemaList}) and relkind in ('r', 'p') and ${own('c.oid')}
    union all select 'views', count(*)::int from pg_class c join pg_namespace s on s.oid = relnamespace where nspname in (${schemaList}) and relkind in ('v', 'm') and ${own('c.oid')}
    union all select 'indexes', count(*)::int from pg_indexes where schemaname in (${schemaList})
    union all select 'functions', count(*)::int from pg_proc p join pg_namespace s on s.oid = pronamespace where nspname in (${schemaList}) and ${own('p.oid')}
    union all select 'policies', count(*)::int from pg_policies where schemaname in (${schemaList}, 'storage')
    union all select 'triggers', count(*)::int from pg_trigger t join pg_class c on c.oid = tgrelid join pg_namespace s on s.oid = relnamespace where nspname in (${schemaList}) and not tgisinternal`
  const [there, here] = await Promise.all([
    cloudJson<{ what: string; n: number }>(slug, source, query),
    adminJson<{ what: string; n: number }>(slug, query),
  ])
  for (const { what, n } of there) {
    const now = here.find((h) => h.what === what)?.n ?? 0
    if (now === n) info(`${n} ${what} copied`)
    else warn(`${what}: ${n} in Cloud, ${now} here`)
  }
  if (!withData) return

  const tables = `select format('%I.%I', nspname, relname) as t from pg_class c join pg_namespace s on s.oid = relnamespace
    where (nspname in (${schemaList}) and relkind = 'r' and ${own('c.oid')}) or c.oid in (to_regclass('auth.users'), to_regclass('auth.identities')) order by 1`
  const names = (await adminJson<{ t: string }>(slug, tables)).map(({ t }) => t)
  const counts = names.map((t) => `select ${sqlLiteral(t)} as t, count(*)::bigint as n from ${t}`).join(' union all ')
  const [rowsThere, rowsHere] = await Promise.all([
    cloudJson<{ t: string; n: number }>(slug, source, counts),
    adminJson<{ t: string; n: number }>(slug, counts),
  ])
  const byName = new Map(rowsHere.map((r) => [r.t, r.n]))
  const different = rowsThere.filter((r) => byName.get(r.t) !== r.n)
  info(`${rowsHere.reduce((sum, r) => sum + r.n, 0)} rows in ${names.length} tables; ${names.length - different.length} tables have the same number as Cloud`)
  for (const r of different) warn(`Rows of ${r.t}: ${r.n} in Cloud, ${byName.get(r.t)} here. The app may have written to Cloud during the import.`)
}

/** What the person still has to do. */
async function remarks(slug: string, source: CloudSource, schemaList: string, warn: (t: string) => void): Promise<void> {
  const secrets = await cloudJson<{ name: string | null }>(slug, source, 'select name from vault.secrets order by name').catch(() => [])
  if (secrets.length) {
    warn(`Vault values are not copied. Add them in Studio → Integrations → Vault: ${secrets.map((s) => s.name ?? '(no name)').join(', ')}`)
  }
  const outside = await adminJson<{ name: string }>(
    slug,
    `select p.proname as name from pg_proc p join pg_namespace s on s.oid = pronamespace
      where nspname in (${schemaList}) and prosrc ~* 'net\\.http_|http_post|http_get|https?://' order by 1`
  )
  if (outside.length) warn(`These database functions call web addresses when they run: ${outside.map((f) => f.name).join(', ')}`)
}
