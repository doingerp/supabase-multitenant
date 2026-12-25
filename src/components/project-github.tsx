'use client'

import { useCallback, useEffect, useState } from 'react'
import { confirmAction } from '@/components/ask-dialog'

interface Connection {
  repository: string
  branch: string
  directory: string
  publicKey: string
  active: boolean
  runMigrations: boolean
  prBranches: boolean
}

interface Deployment {
  id: string
  trigger: string
  status: string
  commitSha: string | null
  commitMessage: string | null
  log: string
  actorEmail: string | null
  createdAt: string
}

interface Plan {
  commitSha: string
  commitMessage: string
  runMigrations: boolean
  migrations: { version: string; file: string; late: boolean }[]
  functions: { name: string; change: 'new' | 'changed' | 'same'; verifyJwt: boolean }[]
  notes: string[]
}

const FIELD = 'w-full rounded-md border border-border bg-background px-3 py-2 font-mono text-sm'
const PRIMARY = 'rounded-md bg-brand px-3 py-1.5 text-sm font-medium text-brand-foreground disabled:opacity-50'
const PLAIN = 'rounded-md border border-border px-3 py-1.5 text-sm hover:bg-accent disabled:opacity-50'
const STATUS: Record<string, string> = { succeeded: 'text-emerald-400', failed: 'text-red-400' }

/** What a deploy from this repository may change. */
function DeployChoice({ value, disabled, onChange }: { value: boolean; disabled: boolean; onChange: (runMigrations: boolean) => void }) {
  const options = [
    { run: true, title: 'Migrations and edge functions', text: 'New files from migrations change the database, after a backup.' },
    { run: false, title: 'Only edge functions', text: 'The database is never touched. Best when it already has its tables, such as an imported project.' },
  ]
  return (
    <fieldset className="space-y-2 text-sm">
      <legend className="mb-1 text-xs text-muted-foreground">What to deploy</legend>
      {options.map((option) => (
        <label key={option.title} className="flex items-start gap-2">
          <input type="radio" name="deploy-choice" className="mt-1" checked={value === option.run} disabled={disabled} onChange={() => onChange(option.run)} />
          <span>
            {option.title}
            <span className="block text-xs text-muted-foreground">{option.text}</span>
          </span>
        </label>
      ))}
    </fieldset>
  )
}

function CopyField({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <div className="mb-1 flex justify-between text-xs text-muted-foreground">
        <span>{label}</span>
        <button className="hover:underline" onClick={() => void navigator.clipboard.writeText(value)}>
          Copy
        </button>
      </div>
      <code className="block overflow-x-auto whitespace-nowrap rounded-md border border-border bg-background px-3 py-2 text-xs">
        {value}
      </code>
    </div>
  )
}

/** Connect a project to a GitHub repository, review a deploy, and see past ones (spec 014 US3). */
export function ProjectGithub({ projectId, canConnect }: { projectId: string; canConnect: boolean }) {
  const [connection, setConnection] = useState<Connection | null | undefined>(undefined)
  const [deployments, setDeployments] = useState<Deployment[]>([])
  const [form, setForm] = useState({ repository: '', branch: 'main', directory: 'supabase', runMigrations: true })
  const [secret, setSecret] = useState<string | null>(null)
  const [plan, setPlan] = useState<Plan | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const base = `/api/projects/${projectId}/github`

  const load = useCallback(async () => {
    const r = await fetch(base)
    const j = await r.json().catch(() => ({}))
    if (!r.ok) return setError(j.error ?? 'Could not load the GitHub connection')
    setConnection(j.connection)
    setDeployments(j.deployments)
  }, [base])

  useEffect(() => {
    void load()
  }, [load])

  const running = deployments.some((d) => d.status === 'queued' || d.status === 'running')
  useEffect(() => {
    if (!running) return
    const timer = setInterval(() => void load(), 2000)
    return () => clearInterval(timer)
  }, [running, load])

  async function send(name: string, path: string, method: string, body?: object) {
    setBusy(name)
    setError(null)
    try {
      const r = await fetch(base + path, {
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
    }
    return null
  }

  async function connect() {
    const j = await send('connect', '', 'POST', form)
    if (!j) return
    setSecret(j.webhookSecret)
    setConnection(j.connection)
  }

  async function disconnect() {
    if (!(await confirmAction({ title: 'Disconnect the repository?', description: 'Pushes stop deploying. What is live stays live.', action: 'Disconnect', danger: true }))) return
    if (!(await send('disconnect', '', 'DELETE'))) return
    setSecret(null)
    setPlan(null)
    await load()
  }

  async function setPrBranches(prBranches: boolean) {
    const j = await send('pr', '', 'PATCH', { prBranches })
    if (j) setConnection(j.connection)
  }

  async function setRunMigrations(runMigrations: boolean) {
    if (runMigrations && connection?.active) {
      const description = 'Pushes stop deploying until you have checked the repository and run the next deploy yourself.'
      if (!(await confirmAction({ title: 'Deploy migrations too?', description, action: 'Turn on' }))) return
    }
    const j = await send('choice', '', 'PATCH', { runMigrations })
    if (!j) return
    setPlan(null)
    setConnection(j.connection)
  }

  async function check() {
    setPlan(null)
    const j = await send('check', '/check', 'POST')
    if (j) setPlan(j.plan)
  }

  async function markApplied() {
    if (!plan) return
    const title = `Mark ${plan.migrations.length} migration(s) as already applied?`
    if (!(await confirmAction({ title, description: 'They will never run on this database.', action: 'Mark as applied' }))) return
    if (await send('baseline', '/baseline', 'POST', { commitSha: plan.commitSha })) await check()
  }

  async function deploy() {
    if (!plan || !(await send('deploy', '/deploy', 'POST', { commitSha: plan.commitSha, runMigrations: plan.runMigrations }))) return
    setPlan(null)
    await load()
  }

  if (connection === undefined) {
    return <p className="mt-6 text-sm text-muted-foreground">{error ?? 'Loading…'}</p>
  }

  return (
    <section className="rounded-xl border border-border bg-card">
      <div className="border-b border-border px-5 py-3">
        <h2 className="text-sm font-medium text-foreground">Repository</h2>
        <p className="mt-1 text-xs text-muted-foreground">
          {connection && !connection.runMigrations ? (
            <>A push to the branch deploys <code>functions</code>. The database is not touched.</>
          ) : (
            <>A push to the branch applies new files from <code>migrations</code> and deploys <code>functions</code>.</>
          )}
        </p>
      </div>
      <div className="space-y-5 px-5 py-4">
        {error && <p className="whitespace-pre-wrap text-sm text-red-400">{error}</p>}

        {!connection && !canConnect && <p className="text-sm text-muted-foreground">No repository is connected.</p>}
        {!connection && canConnect && (
          <div className="space-y-3">
            <label className="block text-xs text-muted-foreground">
              Repository
              <input
                className={`mt-1 ${FIELD}`}
                placeholder="owner/name"
                value={form.repository}
                onChange={(e) => setForm({ ...form, repository: e.target.value })}
              />
            </label>
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="block text-xs text-muted-foreground">
                Branch
                <input
                  className={`mt-1 ${FIELD}`}
                  value={form.branch}
                  onChange={(e) => setForm({ ...form, branch: e.target.value })}
                />
              </label>
              <label className="block text-xs text-muted-foreground">
                Folder
                <input
                  className={`mt-1 ${FIELD}`}
                  value={form.directory}
                  onChange={(e) => setForm({ ...form, directory: e.target.value })}
                />
              </label>
            </div>
            <DeployChoice value={form.runMigrations} disabled={!!busy} onChange={(runMigrations) => setForm({ ...form, runMigrations })} />
            <p className="text-xs text-muted-foreground">
              Everyone who can push to this branch will be able to change this project&apos;s {form.runMigrations ? 'database and functions' : 'functions'}.
            </p>
            <button className={PRIMARY} disabled={!!busy || !form.repository} onClick={() => void connect()}>
              Connect repository
            </button>
          </div>
        )}

        {connection && (
          <>
            <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
              <span>
                <span className="font-mono">{connection.repository}</span>{' '}
                <span className="text-muted-foreground">
                  · {connection.branch} · {connection.directory}/ ·{' '}
                  {connection.active ? 'pushes deploy' : 'waiting for the first deploy'}
                </span>
              </span>
              {canConnect && (
                <button
                  className="text-xs text-red-400 hover:underline"
                  disabled={!!busy}
                  onClick={() => void disconnect()}
                >
                  Disconnect
                </button>
              )}
            </div>

            {(!connection.active || secret) && (
              <ol className="list-decimal space-y-4 pl-5 text-sm">
                <li className="space-y-2">
                  <p>
                    Add this key under{' '}
                    <a
                      className="underline"
                      href={`https://github.com/${connection.repository}/settings/keys/new`}
                      target="_blank"
                      rel="noreferrer"
                    >
                      Settings → Deploy keys
                    </a>
                    . Leave &quot;Allow write access&quot; off.
                  </p>
                  <CopyField label="Deploy key" value={connection.publicKey} />
                </li>
                <li className="space-y-2">
                  <p>
                    Add a webhook under{' '}
                    <a
                      className="underline"
                      href={`https://github.com/${connection.repository}/settings/hooks/new`}
                      target="_blank"
                      rel="noreferrer"
                    >
                      Settings → Webhooks
                    </a>
                    , with content type <code>application/json</code> and just the push event.
                  </p>
                  <CopyField label="Payload URL" value={`${window.location.origin}/api/github/webhook/${projectId}`} />
                  {secret ? (
                    <CopyField label="Secret (shown once)" value={secret} />
                  ) : (
                    <p className="text-xs text-muted-foreground">
                      The secret was shown once. If it is lost, disconnect and connect again.
                    </p>
                  )}
                </li>
                <li>Check the repository below, and run the first deploy. After it, pushes deploy by themselves.</li>
              </ol>
            )}

            {canConnect && (
              <DeployChoice value={connection.runMigrations} disabled={!!busy || running} onChange={(value) => void setRunMigrations(value)} />
            )}

            <button className={PLAIN} disabled={!!busy || running} onClick={() => void check()}>
              {busy === 'check' ? 'Reading the repository…' : 'Check repository'}
            </button>

            {canConnect && connection.active && (
              <label className="flex items-start gap-2 text-sm">
                <input
                  type="checkbox"
                  className="mt-1"
                  checked={connection.prBranches}
                  disabled={!!busy}
                  onChange={(e) => void setPrBranches(e.target.checked)}
                />
                <span>
                  Make a branch for every pull request into {connection.branch}
                  <span className="block text-xs text-muted-foreground">
                    Removed when the pull request closes. The webhook must also send the pull request event. Pull
                    requests from forks are ignored.
                  </span>
                </span>
              </label>
            )}

            {plan && (
              <div className="space-y-3 rounded-md border border-border p-4 text-sm">
                <p>
                  Commit <span className="font-mono">{plan.commitSha.slice(0, 7)}</span> {plan.commitMessage}
                </p>
                <div>
                  <p className="text-xs text-muted-foreground">Migrations to run, after a backup</p>
                  {plan.migrations.length === 0 && <p>{plan.runMigrations ? 'None' : 'None: only edge functions are deployed'}</p>}
                  {plan.migrations.map((m) => (
                    <p key={m.version} className="font-mono text-xs">
                      {m.file}
                      {m.late && ' (older than the newest applied one)'}
                    </p>
                  ))}
                  {plan.migrations.length > 0 && (
                    <button
                      className="mt-1 text-xs underline disabled:opacity-50"
                      disabled={!!busy}
                      onClick={() => void markApplied()}
                    >
                      This database already has these changes: mark them as applied
                    </button>
                  )}
                </div>
                <div>
                  <p className="text-xs text-muted-foreground">Functions</p>
                  {plan.functions.length === 0 && <p>None</p>}
                  {plan.functions.map((f) => (
                    <p key={f.name} className="font-mono text-xs">
                      {f.name} ({f.change === 'same' ? 'unchanged' : f.change}){!f.verifyJwt && ' · JWT check off'}
                    </p>
                  ))}
                </div>
                {plan.notes.map((n) => (
                  <p key={n} className="text-xs text-amber-300">
                    {n}
                  </p>
                ))}
                <button className={PRIMARY} disabled={!!busy} onClick={() => void deploy()}>
                  Deploy this commit
                </button>
              </div>
            )}
          </>
        )}

        {deployments.length > 0 && (
          <div>
            <h3 className="mb-1 text-xs font-semibold text-muted-foreground">Deployments</h3>
            <ul className="divide-y divide-border rounded-md border border-border">
              {deployments.map((d, i) => (
                <li key={d.id} className="px-3 py-2 text-xs">
                  <details open={i === 0}>
                    <summary className="cursor-pointer">
                      <span className={STATUS[d.status] ?? 'text-sky-300'}>{d.status}</span>{' '}
                      <span className="font-mono">{d.commitSha?.slice(0, 7)}</span> {d.commitMessage}{' '}
                      <span className="text-muted-foreground">
                        · {d.trigger === 'push' ? 'push' : `by ${d.actorEmail ?? 'a user'}`} ·{' '}
                        {new Date(d.createdAt).toLocaleString()}
                      </span>
                    </summary>
                    <pre className="mt-2 overflow-auto whitespace-pre-wrap">{d.log || 'Waiting…'}</pre>
                  </details>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </section>
  )
}
