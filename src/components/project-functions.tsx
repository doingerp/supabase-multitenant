'use client'

import { useCallback, useEffect, useState } from 'react'
import { ArrowLeft, Copy, FileCode2, Plus, Search, X, Zap } from 'lucide-react'

import { filesText } from '@/lib/function-text'
import { lineDiff, type DiffLine } from '@/lib/line-diff'
import { ask, confirmAction } from '@/components/ask-dialog'

interface Fn {
  name: string
  updatedAt: string
  sizeBytes: number
  verifyJwt: boolean
}

interface Version {
  version: number
  sizeBytes: number
  origin: string
  restoredFrom: number | null
  commitSha: string | null
  createdByEmail: string | null
  createdAt: string
}

type Files = Record<string, string>
type Tab = 'code' | 'versions' | 'logs'

/** The function on screen. `live` is null for a new function and for a deleted one. */
interface Open {
  name: string
  live: Files | null
  isNew: boolean
  verifyJwt: boolean
  versions: Version[]
  logs: string[]
}

const ENTRY = 'index.ts'
const DIFF_STYLE = { same: 'text-muted-foreground', removed: 'text-red-400', added: 'text-emerald-400' }
const DIFF_MARK = { same: ' ', removed: '-', added: '+' }
const PRIMARY =
  'inline-flex items-center gap-2 rounded-md bg-brand px-3 py-1.5 text-sm font-medium text-brand-foreground hover:opacity-90 disabled:opacity-50'

const STARTER = `Deno.serve(async (req) => {
  const { name } = await req.json().catch(() => ({ name: 'world' }))
  return new Response(JSON.stringify({ message: \`Hello \${name}!\` }), {
    headers: { 'Content-Type': 'application/json' },
  })
})
`

function describeOrigin(v: Version): string {
  if (v.origin === 'restore') return `restored from v${v.restoredFrom}`
  if (v.origin === 'github') return `deployed from GitHub, commit ${v.commitSha?.slice(0, 7)}`
  if (v.origin === 'mcp') return 'deployed over MCP'
  if (v.origin === 'copy') return 'copied from the parent project'
  if (v.origin === 'merge') return 'merged from a branch'
  if (v.origin === 'existing') return 'found on the server'
  return 'deployed'
}

function sortNames(files: Files): string[] {
  return Object.keys(files).sort((a, b) => Number(b === ENTRY) - Number(a === ENTRY) || a.localeCompare(b))
}

/** Edge functions: a table, and per function its code, versions and logs (#149, spec 014). */
export function ProjectFunctions({ projectId, apiUrl }: { projectId: string; apiUrl: string | null }) {
  const [fns, setFns] = useState<Fn[] | null>(null)
  const [deleted, setDeleted] = useState<string[]>([])
  const [query, setQuery] = useState('')
  const [open, setOpen] = useState<Open | null>(null)
  const [tab, setTab] = useState<Tab>('code')
  const [files, setFiles] = useState<Files>({})
  const [file, setFile] = useState(ENTRY)
  const [compare, setCompare] = useState<{ version: number; lines: DiffLine[] } | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  const base = `/api/projects/${projectId}/functions`
  const urlOf = (name: string) => `${apiUrl ?? '<api>'}/functions/v1/${name}`

  const load = useCallback(async () => {
    const r = await fetch(base)
    const j = await r.json().catch(() => ({}))
    if (!r.ok) return setError(j.error ?? 'Could not list functions')
    setFns(j.functions)
    setDeleted(j.deleted ?? [])
  }, [base])

  useEffect(() => {
    void load()
  }, [load])

  async function request(url: string, init?: RequestInit) {
    const r = await fetch(url, init)
    const j = await r.json().catch(() => ({}))
    if (r.ok) return j
    setError(j.error ?? 'The request failed')
    return null
  }

  async function show(name: string, isDeleted = false, keepTab = false) {
    setError(null)
    setCompare(null)
    const [detail, history] = await Promise.all([
      isDeleted ? { files: null, logs: [], verifyJwt: true } : request(`${base}/${name}`),
      request(`${base}/${name}/versions`),
    ])
    if (!detail || !history) return
    setOpen({ name, live: detail.files, isNew: false, verifyJwt: detail.verifyJwt, versions: history.versions, logs: detail.logs })
    setFiles(detail.files ?? {})
    setFile(ENTRY)
    if (!keepTab) setTab(isDeleted ? 'versions' : 'code')
  }

  function startNew() {
    setError(null)
    setNotice(null)
    setCompare(null)
    setOpen({ name: '', live: null, isNew: true, verifyJwt: true, versions: [], logs: [] })
    setFiles({ [ENTRY]: STARTER })
    setFile(ENTRY)
    setTab('code')
  }

  async function back() {
    if (changed && !(await confirmAction({ title: 'Leave without deploying?', description: 'Your changes to this function are lost.', action: 'Leave', danger: true }))) return
    setOpen(null)
    setError(null)
    setNotice(null)
    void load()
  }

  async function run(action: () => Promise<void>) {
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      await action()
    } catch {
      setError('The panel could not be reached')
    } finally {
      setBusy(false)
    }
  }

  const deploy = () =>
    run(async () => {
      if (!open) return
      if (open.isNew && fns?.some((f) => f.name === open.name)) {
        return setError(`A function named "${open.name}" already exists. Open it from the list to change it.`)
      }
      const j = await request(base, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        // A live function's setting is changed by its switch, not by a deploy.
        body: JSON.stringify({ name: open.name, files, ...(open.isNew ? { verifyJwt: open.verifyJwt } : {}) }),
      })
      if (!j) return
      await show(j.function.name)
      setNotice(`Deployed ${j.function.name} (v${j.function.version})`)
    })

  const toggleJwt = () => {
    if (!open) return
    const verifyJwt = !open.verifyJwt
    if (open.isNew) return setOpen({ ...open, verifyJwt })
    void run(async () => {
      const j = await request(`${base}/${open.name}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ verifyJwt }),
      })
      if (!j) return
      setOpen((now) => now && { ...now, verifyJwt })
      setNotice(`Verify JWT is ${verifyJwt ? 'on' : 'off'} for ${open.name}`)
    })
  }

  const restore = (version: number) =>
    run(async () => {
      if (!open) return
      if (!(await confirmAction({ title: `Put version ${version} of "${open.name}" live?`, description: 'The current code stays in the history.', action: 'Restore version' }))) return
      const j = await request(`${base}/${open.name}/versions/${version}/restore`, { method: 'POST' })
      if (!j) return
      await show(open.name, false, true)
      setNotice(`Restored v${version} of ${open.name} as v${j.function.version}`)
    })

  const remove = () =>
    run(async () => {
      if (!open) return
      if (!(await confirmAction({ title: `Delete the function "${open.name}"?`, description: 'It stops answering immediately. Its versions are kept.', action: 'Delete function', danger: true }))) return
      if (!(await request(`${base}/${open.name}`, { method: 'DELETE' }))) return
      setOpen(null)
      await load()
    })

  async function showVersion(version: number) {
    if (!open) return
    setError(null)
    if (compare?.version === version) return setCompare(null)
    const j = await request(`${base}/${open.name}/versions/${version}`)
    if (!j) return
    const old = filesText(j.files)
    setCompare({ version, lines: lineDiff(old, open.live ? filesText(open.live) : old) })
  }

  async function addFile() {
    const name = await ask({ title: 'Add a file', action: 'Add file', input: { label: 'File name, for example lib/helper.ts, deno.json or ../_shared/cors.ts', placeholder: 'lib/helper.ts' } })
    if (!name) return
    if (!Object.hasOwn(files, name)) setFiles({ ...files, [name]: '' })
    setFile(name)
  }

  function removeFile(name: string) {
    const rest = { ...files }
    delete rest[name]
    setFiles(rest)
    if (file === name) setFile(ENTRY)
  }

  const changed = open !== null && (open.isNew ? files[ENTRY] !== STARTER : filesDiffer(open.live, files))

  const messages = (
    <>
      {notice && <p className="mb-4 text-sm text-emerald-400">{notice}</p>}
      {error && <p className="mb-4 text-sm text-red-400">{error}</p>}
    </>
  )

  if (!open) {
    const shown = (fns ?? []).filter((f) => f.name.includes(query.toLowerCase()))
    return (
      <div>
        {messages}
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div className="relative w-64">
            <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <input
              className="w-full rounded-md border border-border bg-surface py-1.5 pl-9 pr-3 text-sm"
              placeholder="Search function names"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
          <button className={PRIMARY} onClick={startNew}>
            <Plus className="h-4 w-4" /> Deploy a new function
          </button>
        </div>

        <div className="overflow-x-auto rounded-lg border border-border bg-card">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-border bg-surface text-xs text-muted-foreground">
              <tr>
                <th className="px-4 py-2.5 font-medium">Name</th>
                <th className="px-4 py-2.5 font-medium">URL</th>
                <th className="px-4 py-2.5 font-medium">Verify JWT</th>
                <th className="px-4 py-2.5 font-medium">Updated</th>
                <th className="px-4 py-2.5 font-medium">Size</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {shown.map((f) => (
                <tr key={f.name} className="cursor-pointer hover:bg-accent" onClick={() => void show(f.name)}>
                  <td className="px-4 py-3">
                    <button className="font-medium">{f.name}</button>
                  </td>
                  <td className="px-4 py-3">
                    <span className="flex items-center gap-2 font-mono text-xs text-muted-foreground">
                      <span className="max-w-sm truncate">{urlOf(f.name)}</span>
                      <button
                        aria-label={`Copy URL of ${f.name}`}
                        className="rounded p-1 hover:text-foreground"
                        onClick={(e) => {
                          e.stopPropagation()
                          void navigator.clipboard.writeText(urlOf(f.name))
                        }}
                      >
                        <Copy className="h-3.5 w-3.5" />
                      </button>
                    </span>
                  </td>
                  <td className={`px-4 py-3 ${f.verifyJwt ? 'text-muted-foreground' : 'text-amber-300'}`}>
                    {f.verifyJwt ? 'On' : 'Off'}
                  </td>
                  <td className="whitespace-nowrap px-4 py-3 text-muted-foreground">
                    {new Date(f.updatedAt).toLocaleString()}
                  </td>
                  <td className="whitespace-nowrap px-4 py-3 text-muted-foreground">{f.sizeBytes} B</td>
                </tr>
              ))}
            </tbody>
          </table>
          {shown.length === 0 && (
            <div className="px-4 py-12 text-center text-sm text-muted-foreground">
              <Zap className="mx-auto mb-3 h-6 w-6" strokeWidth={1.5} />
              {fns === null
                ? 'Loading…'
                : fns.length === 0
                  ? 'No functions yet. Deploy one here, over MCP, or from GitHub.'
                  : 'No function matches your search.'}
            </div>
          )}
        </div>
        {deleted.length > 0 && (
          <p className="mt-4 text-xs text-muted-foreground">
            Deleted, can be restored:{' '}
            {deleted.map((fn) => (
              <button key={fn} className="mr-2 font-mono hover:underline" onClick={() => void show(fn, true)}>
                {fn}
              </button>
            ))}
          </p>
        )}
        <p className="mt-4 text-xs text-muted-foreground">
          Functions answer only while the functions service is on, under Project Settings.
        </p>
      </div>
    )
  }

  const isDeleted = !open.isNew && open.live === null
  const tabs: [Tab, string][] = open.isNew
    ? []
    : isDeleted
      ? [['versions', 'Versions']]
      : [
          ['code', 'Code'],
          ['versions', 'Versions'],
          ['logs', 'Logs'],
        ]

  return (
    <div>
      <button className="mb-4 flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground" onClick={back}>
        <ArrowLeft className="h-4 w-4" /> All functions
      </button>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        {open.isNew ? (
          <input
            autoFocus
            aria-label="Function name"
            className="w-72 rounded-md border border-border bg-surface px-3 py-1.5 font-mono text-sm"
            placeholder="function-name"
            value={open.name}
            onChange={(e) => setOpen({ ...open, name: e.target.value.trim() })}
          />
        ) : (
          <div>
            <h2 className="text-lg font-medium">
              {open.name}
              {isDeleted && <span className="ml-2 text-sm text-muted-foreground">deleted</span>}
            </h2>
            {!isDeleted && <p className="font-mono text-xs text-muted-foreground">{urlOf(open.name)}</p>}
          </div>
        )}
        <div className="flex gap-2">
          {!open.isNew && !isDeleted && (
            <button
              className="rounded-md border border-destructive/40 px-3 py-1.5 text-sm text-destructive hover:bg-destructive/10 disabled:opacity-50"
              disabled={busy}
              onClick={() => void remove()}
            >
              Delete
            </button>
          )}
          {!isDeleted && (
            <button className={PRIMARY} disabled={busy || !open.name || (!open.isNew && !changed)} onClick={() => void deploy()}>
              {busy ? 'Working…' : open.isNew ? 'Deploy function' : 'Deploy updates'}
            </button>
          )}
        </div>
      </div>
      {messages}

      {!isDeleted && (
        <div className="mb-4 flex items-center justify-between gap-4 rounded-lg border border-border bg-card px-4 py-3">
          <div>
            <p className="text-sm">Verify JWT</p>
            <p className="text-xs text-muted-foreground">
              {open.verifyJwt
                ? 'Callers need a valid key or login of this project. The public anon key also passes, so check the user in your code.'
                : 'Anyone can call this function. Use this for webhooks, and check the caller in your code.'}
            </p>
          </div>
          <button
            role="switch"
            aria-checked={open.verifyJwt}
            aria-label="Verify JWT"
            disabled={busy}
            onClick={toggleJwt}
            className={`relative h-5 w-9 shrink-0 rounded-full transition-colors disabled:opacity-50 ${open.verifyJwt ? 'bg-brand' : 'bg-muted-foreground/40'}`}
          >
            <span
              className={`absolute top-0.5 h-4 w-4 rounded-full bg-white transition-[left] ${open.verifyJwt ? 'left-[18px]' : 'left-0.5'}`}
            />
          </button>
        </div>
      )}

      {tabs.length > 0 && (
        <div role="tablist" className="mb-4 flex gap-5 border-b border-border">
          {tabs.map(([id, label]) => (
            <button
              key={id}
              role="tab"
              aria-selected={tab === id}
              className={`-mb-px border-b-2 pb-2 text-sm ${
                tab === id ? 'border-foreground text-foreground' : 'border-transparent text-muted-foreground hover:text-foreground'
              }`}
              onClick={() => setTab(id)}
            >
              {label}
            </button>
          ))}
        </div>
      )}

      {tab === 'code' && !isDeleted && (
        <div className="flex flex-col overflow-hidden rounded-lg border border-border bg-card md:h-[28rem] md:flex-row">
          <div className="shrink-0 border-b border-border md:w-56 md:overflow-y-auto md:border-b-0 md:border-r">
            <div className="flex items-center justify-between px-3 py-2 text-xs text-muted-foreground">
              Files
              <button aria-label="Add file" className="rounded p-1 hover:bg-accent hover:text-foreground" onClick={addFile}>
                <Plus className="h-4 w-4" />
              </button>
            </div>
            <ul>
              {sortNames(files).map((name) => (
                <li key={name} className={`flex items-center ${name === file ? 'bg-accent' : 'hover:bg-accent/50'}`}>
                  <button
                    className="flex min-w-0 flex-1 items-center gap-2 px-3 py-1.5 text-left font-mono text-xs"
                    onClick={() => setFile(name)}
                  >
                    <FileCode2 className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                    <span className="truncate">{name}</span>
                  </button>
                  {name !== ENTRY && (
                    <button
                      aria-label={`Remove ${name}`}
                      className="px-2 text-muted-foreground hover:text-foreground"
                      onClick={() => removeFile(name)}
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  )}
                </li>
              ))}
            </ul>
          </div>
          <textarea
            aria-label={`Contents of ${file}`}
            className="h-80 flex-1 resize-none bg-background p-4 font-mono text-xs leading-5 outline-none md:h-auto"
            spellCheck={false}
            value={files[file] ?? ''}
            onChange={(e) => setFiles({ ...files, [file]: e.target.value })}
          />
        </div>
      )}

      {tab === 'versions' && !open.isNew && (
        <div>
          {open.versions.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              No versions yet. The current code is saved as version 1 on the next deploy.
            </p>
          ) : (
            <ul className="max-h-96 divide-y divide-border overflow-auto rounded-lg border border-border bg-card">
              {open.versions.map((v) => (
                <li key={v.version} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-2.5 text-sm">
                  <span className="font-mono">v{v.version}</span>
                  <span className="flex-1 text-xs text-muted-foreground">
                    {describeOrigin(v)}
                    {v.createdByEmail && ` by ${v.createdByEmail}`} · {new Date(v.createdAt).toLocaleString()} ·{' '}
                    {v.sizeBytes} B
                  </span>
                  <button className="text-xs hover:underline" onClick={() => void showVersion(v.version)}>
                    {compare?.version === v.version ? 'Hide' : isDeleted ? 'View' : 'Compare'}
                  </button>
                  <button
                    className="text-xs hover:underline disabled:opacity-50"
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
              <p className="mb-1 mt-4 text-xs text-muted-foreground">
                {isDeleted
                  ? `Version ${compare.version}`
                  : compare.lines.every((l) => l.kind === 'same')
                    ? `Version ${compare.version} is the same as the live code`
                    : `From version ${compare.version} (-) to the live code (+)`}
              </p>
              <pre className="max-h-96 overflow-auto rounded-lg border border-border bg-background p-3 text-xs">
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

      {tab === 'logs' && !open.isNew && !isDeleted && (
        <pre className="max-h-[28rem] overflow-auto rounded-lg border border-border bg-background p-3 text-xs">
          {open.logs.length ? open.logs.join('\n') : 'No log lines mention this function yet.'}
        </pre>
      )}
    </div>
  )
}

function filesDiffer(a: Files | null, b: Files): boolean {
  if (!a) return false
  const names = Object.keys(a)
  return names.length !== Object.keys(b).length || names.some((n) => a[n] !== b[n])
}
