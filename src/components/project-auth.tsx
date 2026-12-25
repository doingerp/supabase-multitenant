'use client'

import { useEffect, useState } from 'react'
import { ChevronDown, Copy, ExternalLink } from 'lucide-react'

import { AuthUrlSettings } from '@/components/auth-url-settings'

interface Provider {
  id: string
  label: string
  consoleUrl: string
  enabled: boolean
  clientId: string
  hasSecret: boolean
  callbackUrl: string
  url?: { label: string; placeholder: string; required: boolean; value: string }
  hint?: string
}

interface Settings {
  providers: Provider[]
  methods: { id: string; label: string; enabled: boolean }[]
  mailReady: boolean
  urls: { siteUrl: string; redirectUrls: string[]; siteIsStudio: boolean }
}

const FIELD = 'w-full rounded-md border border-border bg-background px-3 py-2 text-sm outline-none focus:border-brand'
const PRIMARY = 'rounded-md bg-brand px-3 py-1.5 text-sm font-medium text-brand-foreground disabled:opacity-50'
const PLAIN = 'rounded-md border border-border px-3 py-1.5 text-sm hover:bg-accent disabled:opacity-50'

function Badge({ on }: { on: boolean }) {
  return (
    <span
      className={`rounded-full border px-2 py-0.5 text-xs ${
        on ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300' : 'border-border text-muted-foreground'
      }`}
    >
      {on ? 'Enabled' : 'Disabled'}
    </span>
  )
}

function methodNote(id: string, on: boolean, mailReady: boolean): string {
  switch (id) {
    case 'signup':
      return on ? 'Anyone can create an account.' : 'Only existing users can sign in.'
    case 'email':
      return 'Sign in with an email address and a password or a link.'
    case 'email_confirm':
      if (!on) return 'New users can sign in without proving that the address is theirs.'
      return mailReady
        ? 'New users have to open a link in an email first.'
        : 'This project has no working mail server yet, so the confirmation email never arrives. Set SMTP under Project Settings → Configure.'
    case 'phone':
      return on
        ? 'No SMS service is connected, so any phone number is accepted without a check. Turn this off.'
        : 'Needs an SMS service, which this panel cannot connect yet.'
    default:
      return 'Give visitors an account without asking for any details.'
  }
}

/** How this project's own users sign in: basic methods, and outside providers such as Google. */
export function ProjectAuth({
  projectId,
  canRead,
  canEdit,
  usersUrl,
}: {
  projectId: string
  /** Without it only the link to the users is shown: these settings hold credentials. */
  canRead: boolean
  canEdit: boolean
  /** The user list in the project's Studio, or null when this role may not open it. */
  usersUrl: string | null
}) {
  const [settings, setSettings] = useState<Settings | null>(null)
  const [openId, setOpenId] = useState<string | null>(null)
  const [form, setForm] = useState({ clientId: '', secret: '', url: '' })
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [saved, setSaved] = useState('')
  /** The setting last saved: its message is shown beside it. */
  const [savedId, setSavedId] = useState<string | null>(null)

  const api = `/api/projects/${projectId}/auth/providers`

  useEffect(() => {
    if (!canRead) return
    let cancelled = false
    fetch(api)
      .then(async (response) => {
        const data = await response.json().catch(() => ({}))
        if (cancelled) return
        if (response.ok) setSettings(data)
        else setError(data.error ?? 'Could not load the sign-in settings')
      })
      .catch(() => !cancelled && setError('Could not load the sign-in settings'))
    return () => {
      cancelled = true
    }
  }, [api, canRead])

  function open(provider: Provider) {
    setOpenId(provider.id === openId ? null : provider.id)
    setForm({ clientId: provider.clientId, secret: '', url: provider.url?.value ?? '' })
    setError('')
    setSaved('')
  }

  async function save(id: string, label: string, body: Record<string, unknown>) {
    setBusy(id)
    setSavedId(id)
    setError('')
    setSaved('')
    try {
      const response = await fetch(api, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      const data = await response.json().catch(() => ({}))
      if (!response.ok) return setError(data.error ?? 'Could not save')
      setSettings(data)
      setForm((f) => ({ ...f, secret: '' }))
      setSaved(`${label} ${'siteUrl' in body ? 'saved' : body.enabled ? 'is on' : 'is off'}. The sign-in service restarted with the new settings.`)
      if (body.enabled === false) setOpenId(null)
    } catch {
      setError('Could not save')
    } finally {
      setBusy(null)
    }
  }

  const message = (
    <>
      {error && <p role="alert" className="rounded-md border border-red-500/30 bg-red-500/10 px-3 py-2 text-sm text-red-400">{error}</p>}
      {saved && <p role="status" className="rounded-md border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-sm text-emerald-300">{saved}</p>}
    </>
  )

  return (
    <div className="space-y-6">
      {usersUrl && (
        <a href={usersUrl} target="_blank" rel="noreferrer" className={`${PLAIN} inline-flex items-center gap-2`}>
          Users <ExternalLink className="h-3.5 w-3.5" />
        </a>
      )}
      {savedId === null && message}
      {canRead && !settings && !error && <p className="text-sm text-muted-foreground">Loading…</p>}

      {settings && (
        <>
          <section className="rounded-xl border border-border bg-card">
            <h2 className="border-b border-border px-5 py-3 text-sm font-medium">Sign-in methods</h2>
            <ul className="divide-y divide-border">
              {settings.methods.map((m) => (
                <li key={m.id} className="flex items-center justify-between gap-4 px-5 py-3">
                  <span>
                    <span className="block text-sm">{m.label}</span>
                    <span
                      className={`block text-xs ${
                        m.enabled && (m.id === 'phone' || (m.id === 'email_confirm' && !settings.mailReady))
                          ? 'text-amber-300'
                          : 'text-muted-foreground'
                      }`}
                    >
                      {methodNote(m.id, m.enabled, settings.mailReady)}
                    </span>
                  </span>
                  <button
                    role="switch"
                    aria-checked={m.enabled}
                    aria-label={m.label}
                    disabled={!canEdit || busy !== null || (m.id === 'phone' && !m.enabled)}
                    onClick={() => void save(m.id, m.label, { method: m.id, enabled: !m.enabled })}
                    className={`relative h-5 w-9 shrink-0 rounded-full transition-colors disabled:opacity-50 ${m.enabled ? 'bg-brand' : 'bg-muted-foreground/40'}`}
                  >
                    <span
                      className={`absolute top-0.5 h-4 w-4 rounded-full bg-white transition-[left] ${m.enabled ? 'left-[18px]' : 'left-0.5'}`}
                    />
                  </button>
                </li>
              ))}
            </ul>
            {settings.methods.some((m) => m.id === savedId) && (error || saved) && (
              <div className="border-t border-border px-5 py-3">{message}</div>
            )}
          </section>

          <AuthUrlSettings
            key={JSON.stringify(settings.urls)}
            urls={settings.urls}
            canEdit={canEdit}
            busy={busy !== null}
            saving={busy === 'urls'}
            onSave={(urls) => void save('urls', 'URL configuration', { ...urls })}
          >
            {savedId === 'urls' && (error || saved) && message}
          </AuthUrlSettings>

          <section className="rounded-xl border border-border bg-card">
            <div className="border-b border-border px-5 py-3">
              <h2 className="text-sm font-medium">Auth Providers</h2>
              <p className="mt-1 text-xs text-muted-foreground">
                Let users sign in with an account they already have. Register an app with the provider, then paste its
                client ID and secret here.
              </p>
            </div>
            <ul className="divide-y divide-border">
              {settings.providers.map((p) => (
                <li key={p.id}>
                  <button
                    type="button"
                    aria-expanded={openId === p.id}
                    onClick={() => open(p)}
                    className="flex w-full items-center gap-3 px-5 py-3 text-left text-sm hover:bg-accent"
                  >
                    <span aria-hidden className="flex h-7 w-7 items-center justify-center rounded-md border border-border bg-background text-xs font-medium">
                      {p.label[0]}
                    </span>
                    <span className="flex-1">{p.label}</span>
                    <Badge on={p.enabled} />
                    <ChevronDown aria-hidden className={`h-4 w-4 text-muted-foreground transition-transform ${openId === p.id ? 'rotate-180' : ''}`} />
                  </button>

                  {openId === p.id && (
                    <form
                      className="space-y-4 border-t border-border bg-background/40 px-5 py-4"
                      onSubmit={(e) => {
                        e.preventDefault()
                        void save(p.id, p.label, { provider: p.id, enabled: true, clientId: form.clientId, secret: form.secret, ...(p.url ? { url: form.url } : {}) })
                      }}
                    >
                      {p.hint && <p className="text-xs text-muted-foreground">{p.hint}</p>}
                      <div>
                        <span className="mb-1 block text-xs text-muted-foreground">Callback URL, to register with {p.label}</span>
                        <div className="flex gap-2">
                          <code className="min-w-0 flex-1 overflow-x-auto whitespace-nowrap rounded-md border border-border bg-background px-3 py-2 text-xs">
                            {p.callbackUrl}
                          </code>
                          <button type="button" title="Copy" onClick={() => void navigator.clipboard.writeText(p.callbackUrl)} className={PLAIN}>
                            <Copy className="h-3.5 w-3.5" />
                          </button>
                        </div>
                        <a href={p.consoleUrl} target="_blank" rel="noreferrer" className="mt-1 inline-flex items-center gap-1 text-xs text-brand hover:underline">
                          Open {p.label} <ExternalLink className="h-3 w-3" />
                        </a>
                      </div>
                      <label className="block">
                        <span className="mb-1 block text-xs text-muted-foreground">Client ID</span>
                        <input className={FIELD} autoComplete="off" value={form.clientId} onChange={(e) => setForm({ ...form, clientId: e.target.value })} />
                      </label>
                      <label className="block">
                        <span className="mb-1 block text-xs text-muted-foreground">Client secret</span>
                        <input
                          className={FIELD}
                          type="password"
                          autoComplete="new-password"
                          value={form.secret}
                          onChange={(e) => setForm({ ...form, secret: e.target.value })}
                          placeholder={p.hasSecret ? 'Saved. Leave empty to keep it.' : ''}
                        />
                      </label>
                      {p.url && (
                        <label className="block">
                          <span className="mb-1 block text-xs text-muted-foreground">
                            {p.url.label}
                            {p.url.required ? '' : ' (optional)'}
                          </span>
                          <input className={FIELD} value={form.url} placeholder={p.url.placeholder} onChange={(e) => setForm({ ...form, url: e.target.value })} />
                        </label>
                      )}
                      {canEdit ? (
                        <div className="flex gap-2">
                          <button type="submit" className={PRIMARY} disabled={busy !== null}>
                            {busy === p.id ? 'Saving…' : p.enabled ? 'Save' : 'Enable'}
                          </button>
                          {p.enabled && (
                            <button type="button" className={PLAIN} disabled={busy !== null} onClick={() => void save(p.id, p.label, { provider: p.id, enabled: false })}>
                              Disable
                            </button>
                          )}
                        </div>
                      ) : (
                        <p className="text-xs text-muted-foreground">Your role can view these settings but not change them.</p>
                      )}
                    </form>
                  )}
                  {savedId === p.id && (error || saved) && <div className="px-5 pb-4 pt-2">{message}</div>}
                </li>
              ))}
            </ul>
          </section>
        </>
      )}
    </div>
  )
}
