/** Reading the details of a Supabase Cloud project from what a person pastes. Pure. */

export interface CloudSource {
  ref: string
  host: string
  port: number
  user: string
  password: string
  database: string
}

export function parseCloudUrl(text: string): { source: CloudSource } | { error: string } {
  // A password from the dashboard may hold characters that a URL does not allow, so it is taken as the
  // text between the first `:` after the user and the last `@`.
  const match = /^postgres(?:ql)?:\/\/([^:/@]+):(.*)@([^@/:?]+)(?::(\d+))?(?:\/([^?]*))?(?:\?.*)?$/.exec(text.trim())
  if (!match) return { error: 'Paste the whole connection string. It starts with postgresql://' }
  const [, user, rawPassword, rawHost, port = '5432', database = 'postgres'] = match
  const host = rawHost.toLowerCase()
  const direct = /^db\.([a-z]{20})\.supabase\.co$/.exec(host)
  if (direct) return { error: 'This is the direct connection, which needs IPv6. In Supabase, choose Connect → Session pooler.' }
  // Only Supabase's own hosts: anything else would let the panel be pointed at internal machines.
  if (!/^[a-z0-9-]+\.pooler\.supabase\.com$/.test(host)) {
    return { error: 'The address must end with .pooler.supabase.com. In Supabase, choose Connect → Session pooler.' }
  }
  if (port !== '5432') return { error: `Port ${port} is the transaction pooler. Choose the Session pooler, port 5432.` }
  const owner = /^postgres\.([a-z]{20})$/.exec(user)
  if (!owner) return { error: 'The user must look like postgres.abcdefghijklmnopqrst' }
  let password = rawPassword
  try {
    password = decodeURIComponent(rawPassword)
  } catch {
    // Not encoded: a % that is simply part of the password.
  }
  if (!password || /[\r\n\0]/.test(password) || password === '[YOUR-PASSWORD]') {
    return { error: 'Replace [YOUR-PASSWORD] with the database password' }
  }
  return { source: { ref: owner[1], host, port: 5432, user, password, database: database || 'postgres' } }
}

/** Point the old project's address at the new project, and count the places. */
export function rewriteAddress(sql: string, ref: string, apiUrl: string): { sql: string; count: number } {
  let count = 0
  const host = new URL(apiUrl).host
  const replaced = sql
    .replace(new RegExp(`(https?://)${ref}\\.functions\\.supabase\\.co`, 'g'), () => (count++, `https://${host}/functions/v1`))
    .replace(new RegExp(`(?<![A-Za-z0-9.-])${ref}\\.supabase\\.co(?![A-Za-z0-9-])`, 'g'), () => (count++, host))
  return { sql: replaced, count }
}

/** The path of a stored file inside its bucket folder, or null when a name would leave it. */
export function safeObjectPath(bucket: string, name: string, version: string | null): string | null {
  const parts = [bucket, ...name.split('/'), ...(version ? [version] : [])]
  if (parts.some((p) => p === '' || p === '.' || p === '..' || p.includes('\0'))) return null
  if (bucket.includes('/') || version?.includes('/')) return null
  return parts.join('/')
}

/** What makes a project "not empty", in words, or '' for an empty one. */
export function describeContent(found: { tables: number; functions: number; users: number; buckets: number; jobs: number }): string {
  const part = (n: number, word: string) => (n ? [`${n} ${word}${n === 1 ? '' : 's'}`] : [])
  return [
    ...part(found.tables, 'table'), ...part(found.functions, 'function'), ...part(found.users, 'user'), ...part(found.buckets, 'bucket'),
    ...part(found.jobs, 'scheduled job'),
  ].join(', ')
}
