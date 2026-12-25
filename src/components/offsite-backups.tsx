'use client'

import { useCallback, useEffect, useState } from 'react'
import { confirmAction } from '@/components/ask-dialog'

const FIELD = 'w-full rounded-md border border-border bg-background px-3 py-2 text-sm outline-none focus:border-brand'
const PRIMARY = 'rounded-md bg-brand px-3 py-1.5 text-sm font-medium text-brand-foreground disabled:opacity-50'
const PLAIN = 'rounded-md border border-border px-3 py-1.5 text-sm hover:bg-accent disabled:opacity-50'

interface Status {
  configured: boolean
  hasSecret?: boolean
  endpoint?: string
  region?: string
  bucket?: string
  prefix?: string
  accessKeyId?: string
  keep: number
  running: boolean
  fetching: { fileName: string; project: string; done: boolean; error: string | null } | null
}

interface CopyFile {
  key: string
  slug: string
  kind: string
  stamp: string
  fileName: string
  sizeBytes: number
}

const FIELDS = [
  ['endpoint', 'Endpoint', 'https://<account>.r2.cloudflarestorage.com'],
  ['bucket', 'Bucket', 'my-backups'],
  ['region', 'Region', 'auto'],
  ['prefix', 'Folder', 'supabase-backups'],
  ['accessKeyId', 'Access key ID', ''],
  ['secretAccessKey', 'Secret access key', ''],
  ['keep', 'Copies to keep per project', '30'],
] as const

const KIND: Record<string, string> = { database: 'Database', storage: 'Files', functions: 'Edge functions' }

function size(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`
  return bytes < 1024 ** 3 ? `${(bytes / 1024 ** 2).toFixed(1)} MB` : `${(bytes / 1024 ** 3).toFixed(1)} GB`
}

/** `20261225T201700Z` in the reader's own time. */
function when(stamp: string): string {
  return new Date(stamp.replace(/(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z/, '$1-$2-$3T$4:$5:$6Z')).toLocaleString()
}

/** Copies of all backups in a bucket outside this server. */
export function OffsiteBackups({ projects }: { projects: { id: string; name: string; slug: string }[] }) {
  const [status, setStatus] = useState<Status | null>(null)
  const [form, setForm] = useState<Record<string, string>>({})
  const [files, setFiles] = useState<CopyFile[]>([])
  const [target, setTarget] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  const load = useCallback(async () => {
    const response = await fetch('/api/system/offsite')
    const data = await response.json().catch(() => ({}))
    if (!response.ok) return setError(data.error ?? 'Could not load the settings')
    setStatus(data)
    if (!data.configured) return setFiles([])
    const list = await fetch('/api/system/offsite/copies')
    const found = await list.json().catch(() => ({}))
    if (list.ok) setFiles(found.files)
    else setError(`The copies cannot be listed: ${found.error ?? 'unknown error'}`)
  }, [])

  useEffect(() => {
    void load().catch(() => setError('Could not load the settings'))
  }, [load])

  // Copying and loading go on after the request, so look again until they are done.
  const working = Boolean(status?.running || (status?.fetching && !status.fetching.done))
  useEffect(() => {
    if (!working) return
    const timer = setInterval(() => void load().catch(() => undefined), 3000)
    return () => clearInterval(timer)
  }, [working, load])

  async function call(url: string, method: string, body?: unknown): Promise<boolean> {
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const response = await fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
      const data = await response.json().catch(() => ({}))
      if (!response.ok) {
        setError(data.error ?? 'That did not work')
        return false
      }
      await load()
      return true
    } catch {
      setError('That did not work')
      return false
    } finally {
      setBusy(false)
    }
  }

  const value = (key: string) => form[key] ?? (key === 'secretAccessKey' ? '' : String(status?.[key as keyof Status] ?? ''))

  return (
    <section id="offsite" className="scroll-mt-28" aria-labelledby="offsite-title">
      <h2 id="offsite-title" className="text-lg font-semibold">Backups outside this server</h2>
      <p className="mt-1 text-sm text-muted-foreground">
        If this server is lost, its own backups are lost with it. Connect a private S3-compatible bucket, such as Cloudflare R2,
        Backblaze B2 or AWS S3, and every daily backup is copied there: the database, the files and the edge functions. Project
        keys and secrets are not copied, so keep those yourself.
      </p>

      <div className="mt-3 space-y-4 rounded-lg border border-border bg-card p-4">
        {status && (
          <form
            className="grid gap-3 sm:grid-cols-2"
            onSubmit={async (e) => {
              e.preventDefault()
              if (await call('/api/system/offsite', 'POST', Object.fromEntries(FIELDS.map(([key]) => [key, value(key)])))) {
                setForm({})
                setNotice('Connected. The newest backup of each project is being copied now.')
              }
            }}
          >
            {FIELDS.map(([key, label, placeholder]) => (
              <label key={key} className="block">
                <span className="mb-1 block text-xs text-muted-foreground">{label}</span>
                <input
                  className={FIELD}
                  type={key === 'secretAccessKey' ? 'password' : 'text'}
                  autoComplete={key === 'secretAccessKey' ? 'new-password' : 'off'}
                  value={value(key)}
                  placeholder={key === 'secretAccessKey' && status.hasSecret ? 'Saved. Leave empty to keep it.' : placeholder}
                  onChange={(e) => setForm({ ...form, [key]: e.target.value })}
                />
              </label>
            ))}
            <div className="flex flex-wrap items-center gap-2 sm:col-span-2">
              <button type="submit" className={PRIMARY} disabled={busy}>
                {busy ? 'Working…' : status.configured ? 'Test and save' : 'Test and connect'}
              </button>
              {status.configured && (
                <>
                  <button type="button" className={PLAIN} disabled={busy || status.running} onClick={() => void call('/api/system/offsite', 'POST', { run: true })}>
                    {status.running ? 'Copying…' : 'Copy now'}
                  </button>
                  <button
                    type="button"
                    className={PLAIN}
                    disabled={busy}
                    onClick={async () => {
                      const sure = await confirmAction({ title: 'Stop copying backups to this bucket?', description: 'The copies already there stay.', action: 'Disconnect', danger: true })
                      if (sure) void call('/api/system/offsite', 'DELETE').then(() => setForm({}))
                    }}
                  >
                    Disconnect
                  </button>
                </>
              )}
            </div>
          </form>
        )}

        {error && <p role="alert" className="rounded-md border border-red-500/30 bg-red-500/10 px-3 py-2 text-sm text-red-400">{error}</p>}
        {notice && <p role="status" className="rounded-md border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-sm text-emerald-300">{notice}</p>}
        {status?.fetching && (
          <p role="status" className="text-sm text-muted-foreground">
            {status.fetching.error
              ? `${status.fetching.fileName} could not be loaded: ${status.fetching.error}`
              : status.fetching.done
                ? `${status.fetching.fileName} is now in the backups of ${status.fetching.project}. Open that project to restore it.`
                : `Loading ${status.fetching.fileName} into ${status.fetching.project}…`}
          </p>
        )}

        {status?.configured && (
          <div className="max-h-96 overflow-auto rounded-md border border-border">
            <table className="w-full text-sm">
              <thead className="bg-muted/40 text-left text-xs text-muted-foreground">
                <tr>
                  <th className="px-3 py-2">Project</th>
                  <th className="px-3 py-2">Content</th>
                  <th className="px-3 py-2">Taken</th>
                  <th className="px-3 py-2">Size</th>
                  <th className="px-3 py-2">Load into</th>
                </tr>
              </thead>
              <tbody>
                {files.length === 0 && (
                  <tr>
                    <td colSpan={5} className="px-3 py-3 text-muted-foreground">
                      {status.running ? 'Copying the first backups…' : 'No copies yet. The next daily backup is copied by itself.'}
                    </td>
                  </tr>
                )}
                {files.map((f) => {
                  const chosen = target[f.key] ?? projects.find((p) => p.slug === f.slug)?.id ?? ''
                  return (
                    <tr key={f.key} className="border-t border-border">
                      <td className="px-3 py-2 font-mono text-xs">{f.slug}</td>
                      <td className="px-3 py-2">{KIND[f.kind]}</td>
                      <td className="px-3 py-2 text-muted-foreground">{when(f.stamp)}</td>
                      <td className="px-3 py-2 text-muted-foreground">{size(f.sizeBytes)}</td>
                      <td className="flex flex-wrap items-center gap-2 px-3 py-2">
                        {f.kind !== 'functions' && (
                          <>
                            <select
                              aria-label={`Project for ${f.fileName}`}
                              className="rounded-md border border-border bg-background px-2 py-1 text-xs"
                              value={chosen}
                              onChange={(e) => setTarget({ ...target, [f.key]: e.target.value })}
                            >
                              <option value="">Choose a project</option>
                              {projects.map((p) => (
                                <option key={p.id} value={p.id}>{p.name}</option>
                              ))}
                            </select>
                            <button
                              type="button"
                              className="rounded-md border border-border px-2 py-1 text-xs hover:bg-accent disabled:opacity-50"
                              disabled={busy || working || !chosen}
                              onClick={() => void call('/api/system/offsite/copies', 'POST', { key: f.key, projectId: chosen })}
                            >
                              Load
                            </button>
                          </>
                        )}
                        <a className="rounded-md border border-border px-2 py-1 text-xs hover:bg-accent" href={`/api/system/offsite/copies?download=${encodeURIComponent(f.key)}`}>
                          Download
                        </a>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </section>
  )
}
