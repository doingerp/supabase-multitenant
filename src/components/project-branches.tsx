'use client'

import { useCallback, useEffect, useState } from 'react'
import { confirmAction } from '@/components/ask-dialog'

interface Branch {
  id: string
  name: string
  projectId: string | null
  gitBranch: string | null
  prNumber: number | null
  status: string
  error: string | null
  createdByEmail: string | null
  createdAt: string
}

interface Merge {
  id: string
  branch: string
  status: string
  log: string
  actorEmail: string | null
  createdAt: string
}

interface State {
  branches: Branch[]
  merges: Merge[]
  limit: number
  repository: string | null
}

interface Plan {
  hash: string
  migrations: { version: string; name: string; sql: string; late: boolean }[]
  functions: { name: string; change: 'new' | 'changed'; conflict: boolean }[]
  behind: string[]
}

const FIELD = 'mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm'
const PRIMARY = 'rounded-md bg-brand px-3 py-1.5 text-sm font-medium text-brand-foreground disabled:opacity-50'
const PLAIN = 'rounded-md border border-border px-3 py-1.5 text-xs hover:bg-accent disabled:opacity-50'
const TONE: Record<string, string> = {
  ready: 'text-emerald-400',
  succeeded: 'text-emerald-400',
  failed: 'text-red-400',
  paused: 'text-amber-300',
}
const BUSY = ['creating', 'merging', 'deleting']

/** Make, merge and remove branches of a project (spec 014 US4). */
export function ProjectBranches({ projectId }: { projectId: string }) {
  const [state, setState] = useState<State | null>(null)
  const [form, setForm] = useState<{ name: string; gitBranch: string } | null>(null)
  const [review, setReview] = useState<{ branchId: string; plan: Plan } | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const base = `/api/projects/${projectId}/branches`

  const load = useCallback(async () => {
    const r = await fetch(base).catch(() => null)
    const j = await r?.json().catch(() => null)
    if (r?.ok && j) setState(j)
    else setError(j?.error ?? 'Could not load the branches')
  }, [base])

  useEffect(() => {
    void load()
  }, [load])

  const working =
    state?.branches.some((b) => BUSY.includes(b.status)) ||
    state?.merges.some((m) => m.status === 'queued' || m.status === 'running')
  useEffect(() => {
    if (!working) return
    const timer = setInterval(() => void load(), 3000)
    return () => clearInterval(timer)
  }, [working, load])

  async function send(name: string, url: string, method: string, body?: object) {
    setBusy(name)
    setError(null)
    try {
      const r = await fetch(url, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: body && JSON.stringify(body),
      })
      const j = await r.json().catch(() => ({}))
      if (r.ok) return j
      setError(j.error ?? 'The request failed')
    } catch {
      setError('The panel could not be reached')
    } finally {
      setBusy(null)
      if (method !== 'GET') await load()
    }
    return null
  }

  async function create() {
    if (form && (await send('create', base, 'POST', form))) setForm(null)
  }

  async function openReview(branch: Branch) {
    setReview(null)
    const j = await send(`review:${branch.id}`, `${base}/${branch.id}/merge`, 'GET')
    if (j) setReview({ branchId: branch.id, plan: j.plan })
  }

  async function merge() {
    if (!review) return
    await send('merge', `${base}/${review.branchId}/merge`, 'POST', { hash: review.plan.hash })
    setReview(null)
  }

  async function remove(branch: Branch) {
    if (!(await confirmAction({ title: `Delete the branch "${branch.name}"?`, description: 'Its database is deleted too. This cannot be undone.', action: 'Delete branch', danger: true }))) return
    await send(`delete:${branch.id}`, `${base}/${branch.id}`, 'DELETE')
  }

  if (!state) return <p className="text-sm text-muted-foreground">{error ?? 'Loading…'}</p>

  return (
    <section className="space-y-6">
      <div className="flex items-center justify-between gap-3">
        <p className="text-sm text-muted-foreground">Up to {state.limit} branches can be active at the same time.</p>
        {!form && (
          <button className={PRIMARY} onClick={() => setForm({ name: '', gitBranch: '' })}>
            Create branch
          </button>
        )}
      </div>
      {error && <p className="whitespace-pre-wrap text-sm text-red-400">{error}</p>}

      {form && (
        <div className="space-y-3 rounded-xl border border-border bg-card p-5">
          <label className="block text-xs text-muted-foreground">
            Branch name
            <input
              className={FIELD}
              autoFocus
              value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
            />
          </label>
          {state.repository && (
            <label className="block text-xs text-muted-foreground">
              Git branch of {state.repository} (optional). Pushes to it deploy to this branch.
              <input
                className={`${FIELD} font-mono`}
                value={form.gitBranch}
                onChange={(e) => setForm({ ...form, gitBranch: e.target.value })}
              />
            </label>
          )}
          <p className="text-xs text-muted-foreground">
            It gets its own database, keys and URL, with this project&apos;s tables, policies and functions. Rows, users,
            files and function secrets are not copied. This takes a few minutes.
          </p>
          <div className="flex gap-2">
            <button className={PRIMARY} disabled={!!busy || !form.name.trim()} onClick={() => void create()}>
              {busy === 'create' ? 'Creating…' : 'Create branch'}
            </button>
            <button className={PLAIN} onClick={() => setForm(null)}>
              Cancel
            </button>
          </div>
        </div>
      )}

      <ul className="divide-y divide-border rounded-xl border border-border bg-card">
        {state.branches.length === 0 && <li className="px-5 py-4 text-sm text-muted-foreground">No branches yet.</li>}
        {state.branches.map((b) => (
          <li key={b.id} className="space-y-3 px-5 py-4 text-sm">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <p className="font-medium">
                  {b.name} <span className={`text-xs font-normal ${TONE[b.status] ?? 'text-sky-300'}`}>{b.status}</span>
                </p>
                <p className="text-xs text-muted-foreground">
                  {b.gitBranch && `git ${b.gitBranch} · `}
                  {b.prNumber ? `pull request #${b.prNumber}` : `by ${b.createdByEmail ?? 'a user'}`} ·{' '}
                  {new Date(b.createdAt).toLocaleString()}
                </p>
              </div>
              <div className="flex gap-2">
                {b.projectId && !BUSY.includes(b.status) && (
                  <a className={PLAIN} href={`/project/${b.projectId}`}>
                    Open
                  </a>
                )}
                {b.status === 'ready' && (
                  <button className={PLAIN} disabled={!!busy} onClick={() => void openReview(b)}>
                    {busy === `review:${b.id}` ? 'Comparing…' : 'Review and merge'}
                  </button>
                )}
                {!BUSY.includes(b.status) && (
                  <button className={`${PLAIN} text-red-400`} disabled={!!busy} onClick={() => void remove(b)}>
                    {busy === `delete:${b.id}` ? 'Deleting…' : 'Delete'}
                  </button>
                )}
              </div>
            </div>
            {b.error && (
              <p className={`whitespace-pre-wrap text-xs ${b.status === 'failed' ? 'text-red-400' : 'text-amber-300'}`}>
                {b.error}
              </p>
            )}
            {review?.branchId === b.id && (
              <Review plan={review.plan} busy={!!busy} onMerge={() => void merge()} onClose={() => setReview(null)} />
            )}
          </li>
        ))}
      </ul>

      {state.merges.length > 0 && (
        <div>
          <h3 className="mb-1 text-xs font-semibold text-muted-foreground">Merges</h3>
          <ul className="divide-y divide-border rounded-md border border-border">
            {state.merges.map((m, i) => (
              <li key={m.id} className="px-3 py-2 text-xs">
                <details open={i === 0}>
                  <summary className="cursor-pointer">
                    <span className={TONE[m.status] ?? 'text-sky-300'}>{m.status}</span> {m.branch}{' '}
                    <span className="text-muted-foreground">
                      · by {m.actorEmail ?? 'a user'} · {new Date(m.createdAt).toLocaleString()}
                    </span>
                  </summary>
                  <pre className="mt-2 overflow-auto whitespace-pre-wrap">{m.log || 'Waiting…'}</pre>
                </details>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  )
}

function Review({
  plan,
  busy,
  onMerge,
  onClose,
}: {
  plan: Plan
  busy: boolean
  onMerge: () => void
  onClose: () => void
}) {
  const empty = plan.migrations.length === 0 && plan.functions.length === 0
  return (
    <div className="space-y-3 rounded-md border border-border p-4">
      <div>
        <p className="text-xs text-muted-foreground">Migrations to run on this project, after a backup</p>
        {plan.migrations.length === 0 && <p>None</p>}
        {plan.migrations.map((m) => (
          <details key={m.version} className="font-mono text-xs">
            <summary className="cursor-pointer">
              {m.version}_{m.name}
              {m.late && ' (older than the newest applied one)'}
            </summary>
            <pre className="my-1 max-h-64 overflow-auto whitespace-pre-wrap rounded bg-background p-2">{m.sql}</pre>
          </details>
        ))}
      </div>
      <div>
        <p className="text-xs text-muted-foreground">Functions to deploy</p>
        {plan.functions.length === 0 && <p>None</p>}
        {plan.functions.map((f) => (
          <p key={f.name} className="font-mono text-xs">
            {f.name} ({f.change})
            {f.conflict && (
              <span className="text-amber-300"> also changed in this project: the branch&apos;s version replaces it</span>
            )}
          </p>
        ))}
      </div>
      {plan.behind.length > 0 && (
        <p className="text-xs text-amber-300">
          This project has migrations the branch was not tested with: {plan.behind.join(', ')}
        </p>
      )}
      <p className="text-xs text-muted-foreground">
        Changes made without a migration, such as in the Table Editor, are not merged. Rows are never merged. The branch
        and its data are deleted after the merge.
      </p>
      <div className="flex gap-2">
        <button className={PRIMARY} disabled={busy || empty} onClick={onMerge}>
          Merge and delete branch
        </button>
        <button className={PLAIN} onClick={onClose}>
          Close
        </button>
      </div>
      {empty && <p className="text-xs text-muted-foreground">There is nothing to merge.</p>}
    </div>
  )
}
