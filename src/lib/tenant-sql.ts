import { randomBytes } from 'node:crypto'

import { runWithStdin } from './exec-stdin'
import { dbContainerName, tenantDatabaseName } from './backup'

/**
 * SQL against a project's database with rows back as JSON, for the MCP server (spec 014 US2).
 *
 * The caller's text never reaches psql as commands. It travels as a quoted literal that the server
 * runs with EXECUTE, which gives three things at once:
 *  - psql meta-commands (`\!`, `\copy`, `\connect`) in the text are inert;
 *  - COMMIT and ROLLBACK are refused, so a read-only transaction stays read-only;
 *  - everything in one call succeeds or fails together.
 * The price: statements that cannot run in a transaction (VACUUM, CREATE INDEX CONCURRENTLY) are
 * refused by Postgres. It connects as `postgres`, which is not a superuser in these images.
 */

export class TenantSqlError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'TenantSqlError'
  }
}

/** Quote text as a SQL literal with a dollar tag the text cannot contain. */
export function sqlLiteral(text: string): string {
  let tag: string
  do tag = `$q${randomBytes(8).toString('hex')}$`
  while (text.includes(tag))
  return `${tag}${text}${tag}`
}

/** The query without surrounding space and closing semicolons. */
function trimmed(query: string): string {
  return query.trim().replace(/(\s*;)+$/, '')
}

function withoutLeadingComments(query: string): string {
  return query.replace(/^(\s+|--[^\n]*(\n|$)|\/\*[\s\S]*?\*\/)+/, '')
}

/** A form of the query that returns its rows as one JSON array, or null when it returns none. */
export function jsonRowsQuery(query: string): string | null {
  const body = trimmed(query)
  const start = withoutLeadingComments(body)
  if (/^(insert|update|delete|merge)\b/i.test(start)) {
    if (!/\breturning\b/i.test(start)) return null
    return `with _r as (\n${body}\n) select json_agg(row_to_json(_r)) from _r`
  }
  if (/^(select|with|values|table)\b/i.test(start)) {
    return `select json_agg(row_to_json(_r)) from (\n${body}\n) _r`
  }
  return null
}

const NOTE = 'Several statements ran. Rows are returned only when a call holds a single statement.'

/** The psql script for one call. Its only output is a JSON array. */
export function buildScript(
  query: string,
  options: { parameters?: unknown[]; readOnly?: boolean } = {}
): string {
  const plain = trimmed(query)
  const wrapped = jsonRowsQuery(query)
  const using = options.parameters?.length
    ? ` using ${options.parameters.map((p) => (p === null ? 'null::text' : `${sqlLiteral(String(p))}::text`)).join(', ')}`
    : ''
  const several = plain.includes(';')
  const runPlain = `execute ${sqlLiteral(plain)}${using}; r := ${
    several ? `json_build_array(json_build_object('note', ${sqlLiteral(NOTE)}))` : 'null'
  };`
  // If the wrapped form is not valid SQL (several statements, SELECT INTO), its attempt is rolled
  // back and the text runs as written, so nothing runs twice.
  const run = wrapped
    ? `begin
    execute ${sqlLiteral(wrapped)} into r${using};
  exception when syntax_error or feature_not_supported then
    ${runPlain}
  end;`
    : runPlain
  const body = `
declare r json;
begin
  ${run}
  perform set_config('smbt.result', coalesce(r::text, '[]'), true);
end `
  return `begin${options.readOnly ? ' read only' : ''};
set local statement_timeout = '100s';
do ${sqlLiteral(body)};
select current_setting('smbt.result');
commit;
`
}

/** psql's error, detail and hint, without the lines that quote our wrapper. */
export function cleanSqlError(stderr: string): string {
  const lines = stderr.split('\n').map((l) => l.replace(/^psql:<stdin>:\d+:\s*/, ''))
  const start = Math.max(0, lines.findIndex((l) => /^(ERROR|FATAL):/.test(l)))
  const length = lines.slice(start).findIndex((l) => /^(QUERY|CONTEXT):/.test(l))
  const kept = lines
    .slice(start, length === -1 ? undefined : start + length)
    .filter((l) => !/^LINE \d+:/.test(l) && !/^\s*\^\s*$/.test(l))
  return kept.join('\n').trim() || 'The query failed'
}

const NOT_RUNNING = 'The project database is not running. Resume or deploy the project first.'

/** Results above this are refused rather than cut short. */
const MAX_RESULT_CHARS = 8 * 1024 * 1024

export async function runTenantSql<T = Record<string, unknown>>(
  slug: string,
  query: string,
  options: { parameters?: unknown[]; readOnly?: boolean } = {}
): Promise<T[]> {
  if (!query.trim()) throw new TenantSqlError('The query is empty')
  if (query.includes('\0')) throw new TenantSqlError('The query must be text')
  const database = await tenantDatabaseName(slug).catch(() => {
    throw new TenantSqlError(NOT_RUNNING)
  })
  const result = await runWithStdin(
    'docker',
    ['exec', '-i', dbContainerName(slug), 'psql', '-X', '-q', '-tA', '-U', 'postgres', '-d', database, '-v', 'ON_ERROR_STOP=1', '-f', '-'],
    buildScript(query, options),
    { timeoutMs: 120_000 }
  )
  if (result.stdout.length > MAX_RESULT_CHARS) {
    throw new TenantSqlError('The result is too large. Select fewer rows or columns.')
  }
  if (result.code !== 0) throw new TenantSqlError(cleanSqlError(result.stderr))
  try {
    return JSON.parse(result.stdout) as T[]
  } catch {
    throw new TenantSqlError('The database returned no readable result')
  }
}

export interface TenantMigration {
  version: string
  name?: string
}

export async function listTenantMigrations(slug: string): Promise<TenantMigration[]> {
  const [{ exists }] = await runTenantSql<{ exists: boolean }>(
    slug,
    `select to_regclass('supabase_migrations.schema_migrations') is not null as exists`,
    { readOnly: true }
  )
  if (!exists) return []
  const rows = await runTenantSql<{ version: string; name: string | null }>(
    slug,
    'select version, name from supabase_migrations.schema_migrations order by version',
    { readOnly: true }
  )
  return rows.map((r) => ({ version: r.version, ...(r.name ? { name: r.name } : {}) }))
}

/**
 * The migration history table, owned by `postgres`. In these projects `postgres` does not own the
 * database and cannot create a schema, so this fixed text (nothing from a caller) runs as the admin.
 */
const HISTORY_TABLE_SQL = `
set client_min_messages = warning;
begin;
create schema if not exists supabase_migrations authorization postgres;
create table if not exists supabase_migrations.schema_migrations (version text not null primary key);
alter table supabase_migrations.schema_migrations add column if not exists statements text[];
alter table supabase_migrations.schema_migrations add column if not exists name text;
grant usage on schema supabase_migrations to postgres;
grant select, insert, update, delete on supabase_migrations.schema_migrations to postgres;
-- As on Supabase Cloud, a migration may create schemas.
do $$ begin execute format('grant create on database %I to postgres', current_database()); end $$;
commit;
`

export async function ensureHistoryTable(slug: string): Promise<void> {
  const database = await tenantDatabaseName(slug).catch(() => {
    throw new TenantSqlError(NOT_RUNNING)
  })
  const { code, stderr } = await runWithStdin(
    'docker',
    ['exec', '-i', dbContainerName(slug), 'psql', '-X', '-q', '-U', 'supabase_admin', '-d', database, '-v', 'ON_ERROR_STOP=1', '-f', '-'],
    HISTORY_TABLE_SQL,
    { timeoutMs: 30_000 }
  )
  if (code !== 0) throw new TenantSqlError(cleanSqlError(stderr))
}

/**
 * A migration file without a BEGIN/COMMIT pair around all of it. The runner has its own transaction
 * and refuses transaction commands.
 */
export function withoutOuterTransaction(query: string): string {
  const open = /^((?:\s+|--[^\n]*\n|\/\*[\s\S]*?\*\/)*)(?:begin(?:\s+(?:transaction|work))?|start\s+transaction)\s*;/i
  const close = /\b(?:commit|end)(?:\s+(?:transaction|work))?\s*;(?:\s+|--[^\n]*(?:\n|$)|\/\*[\s\S]*?\*\/)*$/i
  return open.test(query) && close.test(query) ? query.replace(open, '$1').replace(close, '') : query
}

/** Record migrations as applied without running them. */
export async function recordTenantMigrations(
  slug: string,
  migrations: { version: string; name: string; sql: string }[]
): Promise<void> {
  if (!migrations.length) return
  await ensureHistoryTable(slug)
  const rows = migrations.map((m) => `(${sqlLiteral(m.version)}, ${sqlLiteral(m.name)}, array[${sqlLiteral(m.sql)}])`)
  await runTenantSql(
    slug,
    `insert into supabase_migrations.schema_migrations (version, name, statements) values ${rows.join(', ')} on conflict (version) do nothing`
  )
}

/** Run a migration and record it in the table the Supabase CLI and Studio use, in one transaction. */
export async function applyTenantMigration(
  slug: string,
  name: string,
  query: string,
  version?: string
): Promise<void> {
  if (!query.trim()) throw new TenantSqlError('The migration is empty')
  await ensureHistoryTable(slug)
  await runTenantSql(
    slug,
    `do ${sqlLiteral(`begin execute ${sqlLiteral(withoutOuterTransaction(query))}; end`)};
insert into supabase_migrations.schema_migrations (version, name, statements)
values (${version ? sqlLiteral(version) : "to_char(now() at time zone 'utc', 'YYYYMMDDHH24MISS')"}, ${sqlLiteral(name)}, array[${sqlLiteral(query)}])`
  )
}
