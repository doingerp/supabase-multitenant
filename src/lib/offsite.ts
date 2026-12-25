/**
 * Backup copies outside this server, in any S3-compatible bucket: the rules, without any I/O.
 *
 * One copy of a project is a set of files with the same time stamp:
 *   <prefix>/<slug>/<slug>_<database|storage|functions>_<stamp>.<dump|tar.gz>
 * The names carry everything, so a new panel that knows nothing but the bucket can list and load them.
 */

export interface OffsiteConfig {
  endpoint: string
  region: string
  bucket: string
  prefix: string
  accessKeyId: string
  secretAccessKey: string
  /** How many copies of each project to keep. */
  keep: number
}

export const DEFAULT_KEEP = 30

export interface OffsiteFile {
  key: string
  slug: string
  kind: 'database' | 'storage' | 'functions'
  stamp: string
  fileName: string
  sizeBytes: number
}

export function parseOffsiteInput(
  input: Record<string, unknown>,
  existing: OffsiteConfig | null
): { config: OffsiteConfig } | { error: string } {
  const text = (key: string) => (typeof input[key] === 'string' ? (input[key] as string).trim() : '')
  const endpoint = text('endpoint').replace(/\/+$/, '')
  let url: URL
  try {
    url = new URL(endpoint)
  } catch {
    return { error: 'Endpoint must be an address such as https://s3.eu-central-1.amazonaws.com' }
  }
  // The files hold every user of every project, so they never travel unencrypted.
  if (url.protocol !== 'https:') return { error: 'Endpoint must start with https://' }
  if (url.pathname !== '/' || url.search || url.hash || url.username) {
    return { error: 'Endpoint must be only the address of the service. Enter the bucket in its own field.' }
  }
  const bucket = text('bucket')
  if (!/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(bucket)) return { error: 'Enter the name of the bucket' }
  const region = text('region') || 'auto'
  if (!/^[a-z0-9-]{1,40}$/i.test(region)) return { error: 'Region is not valid' }
  const prefix = text('prefix').replace(/^\/+|\/+$/g, '') || 'supabase-backups'
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]*(\/[A-Za-z0-9][A-Za-z0-9_-]*)*$/.test(prefix) || prefix.length > 200) {
    return { error: 'Folder can hold letters, digits, - and _' }
  }
  const accessKeyId = text('accessKeyId')
  if (!accessKeyId) return { error: 'Access key ID is required' }
  // A stored secret is only reused for the service it was entered for: otherwise a changed endpoint
  // would send signatures made with it to another server.
  const sameTarget = existing?.endpoint === endpoint && existing.accessKeyId === accessKeyId
  const secretAccessKey = text('secretAccessKey') || (sameTarget ? existing.secretAccessKey : '')
  if (!secretAccessKey) return { error: 'Secret access key is required' }
  const keep = input.keep === undefined || input.keep === '' ? DEFAULT_KEEP : Number(input.keep)
  if (!Number.isInteger(keep) || keep < 1 || keep > 365) return { error: 'Keep must be a number from 1 to 365' }
  return { config: { endpoint, region, bucket, prefix, accessKeyId, secretAccessKey, keep } }
}

export function offsiteKey(prefix: string, slug: string, kind: OffsiteFile['kind'], stamp: string): string {
  return `${prefix}/${slug}/${slug}_${kind}_${stamp}.${kind === 'database' ? 'dump' : 'tar.gz'}`
}

/** What a key in the bucket is, or null for a file this panel did not write. */
export function parseOffsiteKey(prefix: string, key: string, sizeBytes = 0): OffsiteFile | null {
  if (!key.startsWith(`${prefix}/`)) return null
  const match = /^([a-z0-9][a-z0-9-]*)\/(([a-z0-9-]+)_(database|storage|functions)_(\d{8}T\d{6}Z)\.(dump|tar\.gz))$/.exec(
    key.slice(prefix.length + 1)
  )
  if (!match || match[1] !== match[3]) return null
  const kind = match[4] as OffsiteFile['kind']
  if ((kind === 'database') !== (match[6] === 'dump')) return null
  return { key, slug: match[1], kind, stamp: match[5], fileName: match[2], sizeBytes }
}

/** The files of all but the newest `keep` copies of one project. Unknown files are never listed. */
export function offsiteFilesToPrune(files: OffsiteFile[], slug: string, keep: number): OffsiteFile[] {
  const own = files.filter((f) => f.slug === slug)
  // A copy counts once its database is there; the database is uploaded last.
  const stamps = [...new Set(own.filter((f) => f.kind === 'database').map((f) => f.stamp))].sort().reverse()
  if (stamps.length <= keep) return []
  const oldestKept = stamps[keep - 1]
  return own.filter((f) => f.stamp < oldestKept)
}
