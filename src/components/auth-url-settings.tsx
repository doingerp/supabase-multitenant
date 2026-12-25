'use client'

import { type ReactNode, useState } from 'react'
import { X } from 'lucide-react'

const FIELD = 'w-full rounded-md border border-border bg-background px-3 py-2 text-sm outline-none focus:border-brand'
const PLAIN = 'rounded-md border border-border px-3 py-1.5 text-sm hover:bg-accent disabled:opacity-50'

interface Urls {
  siteUrl: string
  redirectUrls: string[]
}

/** The project's own app: where its users go after signing in, and which addresses may ask for that. */
export function AuthUrlSettings({
  urls,
  canEdit,
  busy,
  saving,
  onSave,
  children,
}: {
  urls: Urls & { siteIsStudio: boolean }
  canEdit: boolean
  busy: boolean
  saving: boolean
  onSave: (urls: Urls) => void
  /** The result of the last save. */
  children?: ReactNode
}) {
  const [siteUrl, setSiteUrl] = useState(urls.siteUrl)
  const [list, setList] = useState(urls.redirectUrls)
  const [draft, setDraft] = useState('')

  // Several addresses can be pasted at once, from the Cloud page or a list.
  const withDraft = [...new Set([...list, ...draft.split(/[\s,]+/).filter(Boolean)])]
  const changed = siteUrl.trim() !== urls.siteUrl || withDraft.join() !== urls.redirectUrls.join()

  function add() {
    setList(withDraft)
    setDraft('')
  }

  return (
    <section className="rounded-xl border border-border bg-card">
      <div className="border-b border-border px-5 py-3">
        <h2 className="text-sm font-medium">URL Configuration</h2>
        <p className="mt-1 text-xs text-muted-foreground">The addresses of your own app, where users return after signing in.</p>
      </div>
      <form
        className="space-y-5 px-5 py-4"
        onSubmit={(e) => {
          e.preventDefault()
          onSave({ siteUrl, redirectUrls: withDraft })
        }}
      >
        <label className="block">
          <span className="mb-1 block text-sm">Site URL</span>
          <input className={FIELD} disabled={!canEdit} value={siteUrl} placeholder="https://app.example.com" onChange={(e) => setSiteUrl(e.target.value)} />
          <span className={`mt-1 block text-xs ${urls.siteIsStudio ? 'text-amber-300' : 'text-muted-foreground'}`}>
            {urls.siteIsStudio
              ? 'This is still the address of Studio. Enter the address of your app, or its users land in Studio.'
              : 'Used when the app asks for no address, or for one that is not in the list. Email links use it too.'}
          </span>
        </label>

        <div>
          <span className="mb-1 block text-sm">Redirect URLs</span>
          <p className="mb-2 text-xs text-muted-foreground">
            Other addresses users may be sent to. <code>*</code> stands for one part and <code>**</code> for any path, as in{' '}
            <code>https://app.example.com/**</code>
          </p>
          <ul aria-label="Redirect URLs" className="divide-y divide-border rounded-md border border-border">
            {list.length === 0 && <li className="px-3 py-2 text-xs text-muted-foreground">No redirect URLs</li>}
            {list.map((url) => (
              <li key={url} className="flex items-center gap-2 px-3 py-2">
                <code className="min-w-0 flex-1 break-all text-xs">{url}</code>
                {canEdit && (
                  <button type="button" aria-label={`Remove ${url}`} onClick={() => setList(list.filter((u) => u !== url))} className="text-muted-foreground hover:text-foreground">
                    <X className="h-4 w-4" />
                  </button>
                )}
              </li>
            ))}
          </ul>
          {canEdit && (
            <div className="mt-2 flex items-start gap-2">
              <textarea
                className={FIELD}
                rows={2}
                aria-label="Add redirect URLs"
                placeholder="One or more addresses, one per line"
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
              />
              <button type="button" className={PLAIN} disabled={!draft.trim()} onClick={add}>
                Add
              </button>
            </div>
          )}
        </div>

        {canEdit ? (
          <button type="submit" disabled={busy || !changed} className="rounded-md bg-brand px-3 py-1.5 text-sm font-medium text-brand-foreground disabled:opacity-50">
            {saving ? 'Saving…' : 'Save URLs'}
          </button>
        ) : (
          <p className="text-xs text-muted-foreground">Your role can view these settings but not change them.</p>
        )}
        {children}
      </form>
    </section>
  )
}
