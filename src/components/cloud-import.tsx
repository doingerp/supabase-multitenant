'use client'

import { useCallback, useEffect, useState } from 'react'

const FIELD = 'w-full rounded-md border border-border bg-background px-3 py-2 text-sm outline-none focus:border-brand'

interface ImportState {
  status: 'running' | 'done' | 'failed'
  ref: string
  phase: string
  steps: { text: string; level: 'info' | 'warning' }[]
  error: string | null
}

const EMPTY = { connection: '', withData: false, serviceKey: '' }

/** Bring a Supabase Cloud project into this one. */
export function CloudImport({ projectId, projectName }: { projectId: string; projectName: string }) {
  const [state, setState] = useState<ImportState | null>(null)
  const [form, setForm] = useState(EMPTY)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  /** What the project holds, once the panel has refused to replace it without asking. */
  const [content, setContent] = useState('')
  const [typed, setTyped] = useState('')
  const [again, setAgain] = useState(false)

  const api = `/api/projects/${projectId}/import`
  const load = useCallback(async () => {
    const response = await fetch(api)
    if (response.ok) setState((await response.json()).import)
  }, [api])

  useEffect(() => {
    void load().catch(() => undefined)
  }, [load])

  const running = state?.status === 'running'
  useEffect(() => {
    if (!running) return
    const timer = setInterval(() => void load().catch(() => undefined), 2000)
    return () => clearInterval(timer)
  }, [running, load])

  /** Leave the question about overwriting. */
  function keep() {
    setContent('')
    setTyped('')
    setError('')
  }

  async function start() {
    setBusy(true)
    setError('')
    try {
      const response = await fetch(api, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(content ? { ...form, overwrite: typed } : form) })
      const data = await response.json().catch(() => ({}))
      if (!response.ok && data.content) return setContent(data.content)
      if (!response.ok) return setError(data.error ?? 'The import could not start')
      setState(data.import)
      setForm(EMPTY)
      setAgain(false)
      keep()
    } catch {
      setError('The import could not start')
    } finally {
      setBusy(false)
    }
  }

  return (
    <section aria-labelledby="cloud-import-title" className="mt-6 rounded-xl border border-border bg-card">
      <div className="border-b border-border px-5 py-3">
        <h2 id="cloud-import-title" className="text-sm font-medium">Import from Supabase Cloud</h2>
        <p className="mt-1 text-xs text-muted-foreground">
          Copies a Cloud project into this one. If this one is not empty, you are asked before anything is replaced. The Cloud project is only read, never changed. Scheduled jobs
          arrive switched off. Edge functions and secrets are not copied: connect GitHub for the functions.
        </p>
      </div>
      <div className="space-y-4 px-5 py-4">
        {state && (
          <div role="status" className="space-y-2 rounded-md border border-border bg-background/40 px-4 py-3 text-sm">
            <p className={state.status === 'failed' ? 'text-red-400' : state.status === 'done' ? 'text-emerald-300' : ''}>
              {state.status === 'running'
                ? `${state.phase}…`
                : state.status === 'done'
                  ? `Import of ${state.ref} finished.`
                  : `Import of ${state.ref} failed: ${state.error} You can start it again.`}
            </p>
            {state.steps.length > 0 && (
              <ul className="max-h-72 space-y-1 overflow-auto text-xs">
                {state.steps.map((step, index) => (
                  <li key={index} className={step.level === 'warning' ? 'break-words text-amber-300' : 'text-muted-foreground'}>
                    {step.text}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}

        {state?.status === 'done' && !again && (
          <button type="button" onClick={() => setAgain(true)} className="rounded-md border border-border px-3 py-1.5 text-sm">
            Import again
          </button>
        )}

        {state?.status !== 'running' && (state?.status !== 'done' || again) && (
          <form
            className="space-y-4"
            onSubmit={(e) => {
              e.preventDefault()
              void start()
            }}
          >
            <label className="block">
              <span className="mb-1 block text-xs text-muted-foreground">Connection string: in Supabase, Connect → Session pooler, with your database password</span>
              <input
                className={FIELD}
                type="password"
                autoComplete="off"
                value={form.connection}
                placeholder="postgresql://postgres.abcdefghijklmnopqrst:password@aws-0-region.pooler.supabase.com:5432/postgres"
                onChange={(e) => setForm({ ...form, connection: e.target.value })}
              />
            </label>
            <label className="flex items-start gap-2 text-sm">
              <input type="checkbox" className="mt-1" checked={form.withData} onChange={(e) => setForm({ ...form, withData: e.target.checked })} />
              <span>
                Copy the rows and users too
                <span className="block text-xs text-muted-foreground">Real customer data. Without it, only the empty tables are copied, which is enough for a first trial.</span>
              </span>
            </label>
            <label className="block">
              <span className="mb-1 block text-xs text-muted-foreground">Service role key of the Cloud project, only to copy the uploaded files (optional)</span>
              <input className={FIELD} type="password" autoComplete="off" value={form.serviceKey} onChange={(e) => setForm({ ...form, serviceKey: e.target.value })} />
            </label>
            <p className="text-xs text-muted-foreground">The password and the key are used for this import only and are not saved.</p>
            {content && (
              <div role="group" aria-label="Overwrite this project" className="space-y-3 rounded-md border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm">
                <p className="font-medium text-red-400">This project is not empty: it has {content}. Overwrite everything?</p>
                <p className="text-xs text-muted-foreground">
                  All tables, rows, users, buckets, files and scheduled jobs of this project are deleted and replaced. Edge functions and
                  settings stay. A backup of the database and files is made first; if it fails, nothing is deleted. Scheduled jobs are
                  not in the backup. To get the old content back, restore the backup into a new project.
                </p>
                <label className="block">
                  <span className="mb-1 block text-xs text-muted-foreground">Type <strong>{projectName}</strong> to confirm</span>
                  <input className={FIELD} autoComplete="off" value={typed} onChange={(e) => setTyped(e.target.value)} />
                </label>
              </div>
            )}
            {error && <p role="alert" className="rounded-md border border-red-500/30 bg-red-500/10 px-3 py-2 text-sm text-red-400">{error}</p>}
            <div className="flex gap-2">
              <button
                type="submit"
                disabled={busy || !form.connection.trim() || (content !== '' && typed !== projectName)}
                className={`rounded-md px-3 py-1.5 text-sm font-medium disabled:opacity-50 ${content ? 'bg-red-600 text-white' : 'bg-brand text-brand-foreground'}`}
              >
                {busy ? 'Checking…' : content ? 'Overwrite everything' : state?.status === 'failed' ? 'Start again' : 'Start import'}
              </button>
              {content && (
                <button type="button" disabled={busy} onClick={keep} className="rounded-md border border-border px-3 py-1.5 text-sm">
                  Keep this project
                </button>
              )}
            </div>
          </form>
        )}
      </div>
    </section>
  )
}
