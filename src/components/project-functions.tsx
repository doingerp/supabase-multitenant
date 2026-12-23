'use client'

import { useCallback, useEffect, useState } from 'react'

import { lineDiff, type DiffLine } from '@/lib/line-diff'

interface Fn {
  name: string
  updatedAt: string
  sizeBytes: number
}

interface Version {
  version: number
  sizeBytes: number
  origin: string
  restoredFrom: number | null
  createdByEmail: string | null
  createdAt: string
}

/** The function whose history is open. `live` is null when it has been deleted. */
interface History {
  name: string
  live: string | null
  versions: Version[]
}

const DIFF_STYLE = { same: 'text-muted-foreground', removed: 'text-red-400', added: 'text-emerald-400' }
const DIFF_MARK = { same: ' ', removed: '-', added: '+' }

function describeOrigin(v: Version): string {
  if (v.origin === 'restore') return `restored from v${v.restoredFrom}`
  if (v.origin === 'existing') return 'found on the server'
  return 'deployed'
}

const STARTER = `Deno.serve(async (req) => {
  const { name } = await req.json().catch(() => ({ name: 'world' }))
  return new Response(JSON.stringify({ message: \`Hello \${name}!\` }), {
    headers: { 'Content-Type': 'application/json' },
  })
})
`

/** Edge functions: list, deploy (create or replace), view source, history and recent logs, delete (#149, spec 014). */
export function ProjectFunctions({ projectId, apiUrl }: { projectId: string; apiUrl: string | null }) {
  const [fns, setFns] = useState<Fn[]>([])
  const [deleted, setDeleted] = useState<string[]>([])
  const [history, setHistory] = useState<History | null>(null)
  const [compare, setCompare] = useState<{ version: number; lines: DiffLine[] } | null>(null)
  const [name, setName] = useState('')
  const [source, setSource] = useState(STARTER)
  const [logs, setLogs] = useState<string[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  const load = useCallback(async () => {
    const r = await fetch(`/api/projects/${projectId}/functions`)
    const j = await r.json().catch(() => ({}))
    if (!r.ok) return setError(j.error ?? 'Could not list functions')
    setFns(j.functions)
    setDeleted(j.deleted ?? [])
  }, [projectId])

  useEffect(() => {
    void load()
  }, [load])

  async function loadHistory(fn: string, live: string | null) {
    setCompare(null)
    const r = await fetch(`/api/projects/${projectId}/functions/${fn}/versions`)
    const j = await r.json().catch(() => ({}))
    if (!r.ok) {
      setHistory(null)
      return setError(j.error ?? 'Could not load versions')
    }
    setHistory({ name: fn, live, versions: j.versions })
  }

  async function deploy() {
    setBusy(true)
    setError(null)
    setNotice(null)
    const r = await fetch(`/api/projects/${projectId}/functions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, source }),
    })
    const j = await r.json().catch(() => ({}))
    setBusy(false)
    if (!r.ok) return setError(j.error ?? 'Deploy failed')
    setNotice(`Deployed ${j.function.name} (v${j.function.version})`)
    await load()
    await loadHistory(j.function.name, source)
  }

  async function open(fn: string) {
    setError(null)
    const r = await fetch(`/api/projects/${projectId}/functions/${fn}`)
    const j = await r.json().catch(() => ({}))
    if (!r.ok) return setError(j.error ?? 'Could not load function')
    setName(fn)
    setSource(j.source)
    setLogs(j.logs)
    await loadHistory(fn, j.source)
  }

  async function openDeleted(fn: string) {
    setError(null)
    setLogs(null)
    await loadHistory(fn, null)
  }

  async function readVersion(version: number): Promise<string | null> {
    if (!history) return null
    const r = await fetch(`/api/projects/${projectId}/functions/${history.name}/versions/${version}`)
    const j = await r.json().catch(() => ({}))
    if (!r.ok) {
      setError(j.error ?? 'Could not load version')
      return null
    }
    return j.source
  }

  async function showVersion(version: number) {
    setError(null)
    if (compare?.version === version) return setCompare(null)
    const old = await readVersion(version)
    if (old === null || !history) return
    setCompare({ version, lines: lineDiff(old, history.live ?? old) })
  }

  async function restore(version: number) {
    if (!history) return
    const fn = history.name
    if (!window.confirm(`Put version ${version} of "${fn}" live? The current code stays in the history.`)) return
    setBusy(true)
    setError(null)
    setNotice(null)
    const r = await fetch(`/api/projects/${projectId}/functions/${fn}/versions/${version}/restore`, {
      method: 'POST',
    })
    const j = await r.json().catch(() => ({}))
    setBusy(false)
    if (!r.ok) return setError(j.error ?? 'Restore failed')
    await load()
    await open(fn)
    setNotice(`Restored v${version} of ${fn} as v${j.function.version}`)
  }

  async function remove(fn: string) {
    if (!window.confirm(`Delete function "${fn}"? It stops answering immediately. Its versions are kept.`)) return
    const r = await fetch(`/api/projects/${projectId}/functions/${fn}`, { method: 'DELETE' })
    const j = await r.json().catch(() => ({}))
    if (!r.ok) return setError(j.error ?? 'Delete failed')
    if (name === fn) setLogs(null)
    if (history?.name === fn) setHistory(null)
    await load()
  }

  return (
    <section className="mt-6 rounded-xl border border-border bg-card">
      <div className="border-b border-border px-5 py-3">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">Edge functions</h2>
        <p className="mt-1 text-xs text-muted-foreground">
          Served at <code>{apiUrl ?? '<api>'}/functions/v1/&lt;name&gt;</code>. Secrets come from this
          project&apos;s function secrets. Enable the functions service first.
        </p>
      </div>
      <div className="space-y-4 px-5 py-4">
        {fns.length === 0 ? (
          <p className="text-sm text-muted-foreground">No functions deployed yet.</p>
        ) : (
          <ul className="divide-y divide-border rounded-md border border-border">
            {fns.map((f) => (
              <li key={f.name} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm">
                <button className="font-mono text-foreground hover:underline" onClick={() => void open(f.name)}>
                  {f.name}
                </button>
                <span className="text-xs text-muted-foreground">
                  {new Date(f.updatedAt).toLocaleString()} · {f.sizeBytes} B
                </span>
                <button className="text-xs text-red-400 hover:underline" onClick={() => void remove(f.name)}>
                  Delete
                </button>
              </li>
            ))}
          </ul>
        )}

        {deleted.length > 0 && (
          <p className="text-xs text-muted-foreground">
            Deleted, can be restored:{' '}
            {deleted.map((fn) => (
              <button key={fn} className="mr-2 font-mono hover:underline" onClick={() => void openDeleted(fn)}>
                {fn}
              </button>
            ))}
          </p>
        )}

        <div className="space-y-2">
          <input
            className="w-full rounded-md border border-border bg-background px-3 py-2 font-mono text-sm"
            placeholder="function-name"
            value={name}
            onChange={(e) => setName(e.target.value.trim())}
          />
          <textarea
            className="h-48 w-full rounded-md border border-border bg-background px-3 py-2 font-mono text-xs"
            spellCheck={false}
            value={source}
            onChange={(e) => setSource(e.target.value)}
          />
          <button
            className="rounded-md bg-brand px-3 py-1.5 text-sm font-medium text-brand-foreground disabled:opacity-50"
            disabled={busy || !name}
            onClick={() => void deploy()}
          >
            {busy ? 'Deploying…' : 'Deploy'}
          </button>
          {notice && <p className="text-xs text-emerald-400">{notice}</p>}
          {error && <p className="text-xs text-red-400">{error}</p>}
        </div>

        {history && (
          <div>
            <h3 className="mb-1 text-xs font-semibold text-muted-foreground">
              Versions of {history.name}
              {history.live === null && ' (deleted)'}
            </h3>
            {history.versions.length === 0 ? (
              <p className="text-xs text-muted-foreground">
                No versions yet. The current code is saved as version 1 on the next deploy.
              </p>
            ) : (
              <ul className="max-h-64 divide-y divide-border overflow-auto rounded-md border border-border">
                {history.versions.map((v) => (
                  <li key={v.version} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-xs">
                    <span className="font-mono text-foreground">v{v.version}</span>
                    <span className="flex-1 text-muted-foreground">
                      {describeOrigin(v)}
                      {v.createdByEmail && ` by ${v.createdByEmail}`} · {new Date(v.createdAt).toLocaleString()} ·{' '}
                      {v.sizeBytes} B
                    </span>
                    <button className="hover:underline" onClick={() => void showVersion(v.version)}>
                      {compare?.version === v.version ? 'Hide' : history.live === null ? 'View' : 'Compare'}
                    </button>
                    <button
                      className="hover:underline disabled:opacity-50"
                      disabled={busy}
                      onClick={() => void restore(v.version)}
                    >
                      Restore
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {compare && (
              <>
                <p className="mb-1 mt-2 text-xs text-muted-foreground">
                  {history.live === null
                    ? `Version ${compare.version}`
                    : compare.lines.every((l) => l.kind === 'same')
                      ? `Version ${compare.version} is the same as the live code`
                      : `From version ${compare.version} (-) to the live code (+)`}
                </p>
                <pre className="max-h-64 overflow-auto rounded-md border border-border bg-background p-2 text-xs">
                  {compare.lines.map((l, i) => (
                    <div key={i} className={DIFF_STYLE[l.kind]}>
                      {DIFF_MARK[l.kind]} {l.text}
                    </div>
                  ))}
                </pre>
              </>
            )}
          </div>
        )}

        {logs && (
          <div>
            <h3 className="mb-1 text-xs font-semibold text-muted-foreground">Recent log lines for {name}</h3>
            <pre className="max-h-48 overflow-auto rounded-md border border-border bg-background p-2 text-xs">
              {logs.length ? logs.join('\n') : 'No log lines mention this function yet.'}
            </pre>
          </div>
        )}
      </div>
    </section>
  )
}
