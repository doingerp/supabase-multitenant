'use client'

import { Fragment } from 'react'
import Link from 'next/link'
import { signOut } from 'next-auth/react'
import { BrandMark } from './brand'
import { AppSearch } from './app-search'
import { ThemeToggle } from './theme-toggle'
import { SYSTEM_ADMIN_ROLES } from '@/lib/system-admin'

export type Crumb = { label: string; href?: string; badge?: string }

export type TopbarUser = { email?: string | null; name?: string | null; role?: string }

const LINK = 'whitespace-nowrap text-sm text-muted-foreground transition-colors hover:text-foreground'

/** Every link is in the bar itself: nothing opens or hides. On a narrow screen the links take a second row. */
export function AppTopbar({ crumbs, user }: { crumbs: Crumb[]; user?: TopbarUser }) {
  // Only decides whether to show the link; the page checks the account again in the database.
  const admin = (SYSTEM_ADMIN_ROLES as readonly string[]).includes(user?.role ?? '')
  const links = [
    ...(user && crumbs[0]?.label !== 'Organizations' ? [{ label: 'Organizations', href: '/organizations' }] : []),
    ...(user && crumbs[0]?.label !== 'All projects' ? [{ label: 'All projects', href: '/dashboard' }] : []),
    ...(admin ? [{ label: 'Admin', href: '/admin' }] : []),
    { label: 'Docs', href: '/docs' },
    ...(user ? [{ label: 'Account', href: '/account' }] : []),
  ]
  return (
    <header className="sticky top-0 z-40 border-b border-border bg-surface/90 backdrop-blur">
      <div className="flex min-h-12 flex-wrap items-center gap-x-2 px-4">
        <Link href="/" aria-label="Home">
          <BrandMark className="h-5 w-5" />
        </Link>
        {crumbs.map((c) => (
          <Fragment key={c.label}>
            <span className="text-border">/</span>
            {c.href ? (
              <Link
                href={c.href}
                className="text-sm text-muted-foreground transition-colors hover:text-foreground"
              >
                {c.label}
              </Link>
            ) : (
              <span className="text-sm text-foreground">{c.label}</span>
            )}
            {c.badge ? (
              <span className="rounded border border-border px-1.5 py-0.5 text-[10px] uppercase tracking-wide text-muted-foreground">
                {c.badge}
              </span>
            ) : null}
          </Fragment>
        ))}

        <div className="ml-auto flex h-12 items-center gap-2 lg:order-last lg:ml-4">
          <AppSearch />
          <ThemeToggle />
        </div>
        <nav aria-label="Main" className="flex h-10 w-full items-center gap-5 overflow-x-auto lg:ml-auto lg:h-12 lg:w-auto">
          {links.map((link) => (
            <Link key={link.href} href={link.href} className={LINK} title={link.href === '/account' ? (user?.email ?? undefined) : undefined}>
              {link.label}
            </Link>
          ))}
          {user && (
            <button type="button" className={LINK} onClick={() => void signOut({ callbackUrl: '/auth/login' })}>
              Sign out
            </button>
          )}
        </nav>
      </div>
    </header>
  )
}
