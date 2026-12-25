import { dbContainerName, tenantDatabaseName } from './backup'
import { runWithStdin } from './exec-stdin'
import { TenantSqlError, cleanSqlError, ensureHistoryTable, runTenantSql, sqlLiteral } from './tenant-sql'

/**
 * Copy the structure of one project's database into another, new one (spec 014 US4). No rows of the
 * parent are read except its migration history.
 *
 * Copied: every schema that is not Supabase's own, with its owners, grants and default privileges;
 * extensions; roles without a login; and what people attach to Supabase's own tables: triggers (a
 * profile row on sign-up), storage and realtime policies, realtime tables, event triggers.
 *
 * It runs as the admin role, because the copy must keep the parent's owners. The dump comes from
 * pg_dump in the parent's container, whose `\restrict` line stops psql commands hidden in names.
 */

/** Supabase's own schemas: every project already has them. */
export const PLATFORM_SCHEMAS = [
  'auth', 'storage', 'realtime', '_realtime', 'extensions', 'graphql', 'graphql_public', 'vault', 'pgsodium',
  'pgsodium_masks', 'supabase_functions', 'supabase_migrations', 'pgbouncer', 'net', 'cron', 'information_schema',
  '_analytics', '_supavisor',
]

const quoted = (names: string[]) => names.map((n) => `'${n}'`).join(', ')

export async function admin(slug: string, args: string[], input = '', timeoutMs = 120_000) {
  return runWithStdin('docker', ['exec', '-i', dbContainerName(slug), ...args], input, { timeoutMs })
}

export async function adminSql(slug: string, sql: string): Promise<string> {
  const database = await tenantDatabaseName(slug)
  const { code, stdout, stderr } = await admin(
    slug,
    ['psql', '-X', '-q', '-tA', '-U', 'supabase_admin', '-d', database, '-v', 'ON_ERROR_STOP=1', '-f', '-'],
    sql
  )
  if (code !== 0) throw new TenantSqlError(cleanSqlError(stderr))
  return stdout.trim()
}

export async function adminJson<T>(slug: string, query: string): Promise<T[]> {
  return JSON.parse(await adminSql(slug, `select coalesce(json_agg(row_to_json(q)), '[]') from (${query}) q;`)) as T[]
}

/** A new project's Auth and Storage add their columns at first start, and views may use them. */
async function waitForPlatformTables(parent: string, branch: string): Promise<void> {
  const columns = `select count(*)::int as n from information_schema.columns
    where (table_schema, table_name) in (('auth', 'users'), ('storage', 'objects'))`
  const count = async (slug: string) => (await adminJson<{ n: number }>(slug, columns))[0].n
  const wanted = await count(parent)
  for (let i = 0; i < 60; i++) {
    const have = await count(branch).catch(() => 0) // still starting
    if (have >= wanted) return
    await new Promise((resolve) => setTimeout(resolve, 2000))
  }
  // Not fatal by itself: whatever really is missing fails with its own message below.
}

/** Statements that rebuild what hangs on Supabase's own tables, with a label for each. */
const ATTACHED = (schemas: string) => `
select 'trigger ' || t.tgname as label,
       format('drop trigger if exists %I on %s; ', t.tgname, t.tgrelid::regclass) || pg_get_triggerdef(t.oid) as sql
  from pg_trigger t
  join pg_class c on c.oid = t.tgrelid join pg_namespace n on n.oid = c.relnamespace
  join pg_proc p on p.oid = t.tgfoid join pg_namespace pn on pn.oid = p.pronamespace
 where not t.tgisinternal and n.nspname in ('auth', 'storage', 'realtime') and pn.nspname in (${schemas})
union all
select 'policy ' || policyname,
       format('drop policy if exists %I on %I.%I; create policy %I on %I.%I as %s for %s to %s', policyname, schemaname,
              tablename, policyname, schemaname, tablename, permissive, cmd,
              (select string_agg(case r when 'public' then 'public' else quote_ident(r) end, ', ') from unnest(roles) r))
       || coalesce(' using (' || qual || ')', '') || coalesce(' with check (' || with_check || ')', '')
  from pg_policies where schemaname in ('storage', 'realtime')
union all
select 'realtime table ' || tablename,
       format('alter publication supabase_realtime add table %I.%I', schemaname, tablename)
  from pg_publication_tables where pubname = 'supabase_realtime' and schemaname in (${schemas})
union all
select 'event trigger ' || e.evtname,
       format('create event trigger %I on %s %s execute function %I.%I()', e.evtname, e.evtevent,
              coalesce('when tag in (' || (select string_agg(quote_literal(x), ', ') from unnest(e.evttags) x) || ')', ''),
              pn.nspname, p.proname)
  from pg_event_trigger e join pg_proc p on p.oid = e.evtfoid join pg_namespace pn on pn.oid = p.pronamespace
 where pn.nspname in (${schemas})`

/** Where a structure is read from: another project here, or a database elsewhere (`cloud-import`). */
export interface StructureSource {
  json<T>(query: string): Promise<T[]>
  /** pg_dump --schema-only of these schemas, already quoted. */
  dumpSchema(idents: string[]): Promise<string>
  /** Changes SQL before it runs here, such as the address of the old project. */
  rewrite?(sql: string): string
}

export async function cloneStructure(parent: string, branch: string, log: (line: string) => Promise<void>): Promise<void> {
  await waitForPlatformTables(parent, branch)
  const database = await tenantDatabaseName(parent)
  await copyStructure(
    {
      json: (query) => adminJson(parent, query),
      async dumpSchema(idents) {
        const dump = await admin(parent, [
          'pg_dump', '--schema-only', '-U', 'supabase_admin', '-d', database, ...idents.map((i) => `--schema=${i}`),
        ])
        if (dump.code !== 0) throw new TenantSqlError(`The parent's structure could not be read: ${dump.stderr.trim().slice(-300)}`)
        return dump.stdout
      },
    },
    branch,
    log
  )
}

/** The schemas that belong to the person, `public` included, and not to Supabase or an extension. */
export const OWN_SCHEMAS = `select n.nspname as name from pg_namespace n
        where n.nspname !~ '^pg_' and n.nspname not in (${quoted(PLATFORM_SCHEMAS)})
          and not exists (select 1 from pg_depend d
                           where d.classid = 'pg_namespace'::regclass and d.objid = n.oid and d.deptype = 'e')
        order by 1`

/** Copy the structure into `branch`, whose own `public` schema is replaced. Returns the schemas copied. */
export async function copyStructure(
  source: StructureSource,
  branch: string,
  log: (line: string) => Promise<void>
): Promise<string[]> {
  const rewrite = source.rewrite ?? ((sql: string) => sql)

  const schemas = (await source.json<{ name: string }>(OWN_SCHEMAS)).map((s) => s.name)
  const schemaList = schemas.map((s) => sqlLiteral(s)).join(', ')

  // A fresh `public`, so its default privileges are the parent's and not this new project's.
  await adminSql(
    branch,
    `set client_min_messages = warning;
drop schema public cascade;
create schema public authorization pg_database_owner;
grant usage on schema public to public;`
  )

  const attempt = async (label: string, sql: string) => {
    try {
      await adminSql(branch, `set client_min_messages = warning; ${sql};`)
    } catch (error) {
      await log(`Not copied: ${label} (${error instanceof Error ? error.message.split('\n')[0] : error})`)
    }
  }

  const roles = await source.json<{ sql: string }>(
    `select format('create role %I nologin', rolname) as sql, rolname from pg_roles where rolname !~ '^pg_'`
  )
  const existing = new Set(
    (await adminJson<{ sql: string }>(branch, `select format('create role %I nologin', rolname) as sql from pg_roles`)).map(
      (r) => r.sql
    )
  )
  for (const { sql } of roles) if (!existing.has(sql)) await attempt(sql, sql)

  const extensions = await source.json<{ name: string; schema: string; ident: string; schema_ident: string }>(
    `select extname as name, nspname as schema, quote_ident(extname) as ident, quote_ident(nspname) as schema_ident
       from pg_extension e join pg_namespace n on n.oid = e.extnamespace where extname <> 'plpgsql'`
  )
  for (const e of extensions) {
    const custom = schemas.includes(e.schema) ? `create schema if not exists ${e.schema_ident}; ` : ''
    await attempt(
      `extension ${e.name}`,
      `${custom}create extension if not exists ${e.ident} with schema ${e.schema_ident} cascade`
    )
  }

  const idents = await source.json<{ i: string }>(
    `select quote_ident(nspname) as i from pg_namespace where nspname in (${schemaList})`
  )
  const dump = rewrite(await source.dumpSchema(idents.map(({ i }) => i)))
  const target = await tenantDatabaseName(branch)
  const restored = await admin(
    branch,
    ['psql', '-X', '-q', '-1', '-U', 'supabase_admin', '-d', target, '-v', 'ON_ERROR_STOP=1', '-f', '-'],
    dump.replace(/^CREATE SCHEMA (?!IF NOT)(.+;)$/gm, 'CREATE SCHEMA IF NOT EXISTS $1')
  )
  if (restored.code !== 0) throw new TenantSqlError(`The structure could not be copied: ${cleanSqlError(restored.stderr)}`)

  for (const { label, sql } of await source.json<{ label: string; sql: string }>(ATTACHED(schemaList))) {
    await attempt(label, rewrite(sql))
  }
  await copyHistory(source, branch)
  return schemas
}

export interface HistoryRow {
  version: string
  name: string | null
  statements: string[] | null
}

/** Applied migrations with their SQL, oldest first. */
export async function readMigrationHistory(slug: string): Promise<HistoryRow[]> {
  const [{ exists }] = await runTenantSql<{ exists: boolean }>(
    slug,
    `select to_regclass('supabase_migrations.schema_migrations') is not null as exists`,
    { readOnly: true }
  )
  if (!exists) return []
  await ensureHistoryTable(slug) // an older table may lack columns
  return runTenantSql<HistoryRow>(
    slug,
    'select version, name, statements from supabase_migrations.schema_migrations order by version',
    { readOnly: true }
  )
}

async function copyHistory(source: StructureSource, branch: string): Promise<void> {
  const columns = (
    await source.json<{ c: string }>(
      `select column_name as c from information_schema.columns
        where table_schema = 'supabase_migrations' and table_name = 'schema_migrations'`
    )
  ).map(({ c }) => c)
  // An older table may lack these two.
  const column = (name: string, type: string) => (columns.includes(name) ? name : `null::${type} as ${name}`)
  const rows = columns.length
    ? await source.json<HistoryRow>(
        `select version, ${column('name', 'text')}, ${column('statements', 'text[]')}
           from supabase_migrations.schema_migrations order by version`
      )
    : []
  await ensureHistoryTable(branch)
  if (!rows.length) return
  await runTenantSql(
    branch,
    `insert into supabase_migrations.schema_migrations (version, name, statements)
     select version, name, statements from json_to_recordset(${sqlLiteral(JSON.stringify(rows))}::json)
       as r(version text, name text, statements text[])`
  )
}
