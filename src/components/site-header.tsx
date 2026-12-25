import Link from 'next/link'
import { getSessionUser } from '@/lib/auth'
import { BrandLogo } from './brand'
import { ThemeToggle } from './theme-toggle'

const nav = [
  { label: 'Features', href: '/#features' },
  { label: 'Getting started', href: '/docs#getting-started' },
  { label: 'Docs', href: '/docs' },
]

export async function SiteHeader() {
  // The landing page must say who you are: a permanent "Sign in" reads as being logged out.
  const user = await getSessionUser()
  return (
    <header className="sticky top-0 z-40 border-b border-border bg-background/80 backdrop-blur">
      <div className="mx-auto flex min-h-14 max-w-6xl flex-wrap items-center gap-x-4 px-5 md:gap-x-8">
        <BrandLogo />
        {/* On a phone the menu takes a row of its own. */}
        <nav aria-label="Main" className="order-last flex w-full items-center gap-6 pb-3 md:order-none md:w-auto md:pb-0">
          {nav.map((item) => (
            <Link key={item.href} href={item.href} className="text-sm text-muted-foreground transition-colors hover:text-foreground">
              {item.label}
            </Link>
          ))}
          {!user && (
            <Link href="/auth/login" className="text-sm text-muted-foreground transition-colors hover:text-foreground sm:hidden">
              Sign in
            </Link>
          )}
        </nav>
        <div className="ml-auto flex h-14 items-center gap-2">
          <ThemeToggle />
          {user ? (
            <span className="hidden max-w-48 truncate text-xs text-muted-foreground sm:inline">{user.email}</span>
          ) : (
            <Link
              href="/auth/login"
              className="hidden rounded-md px-3 py-1.5 text-sm text-muted-foreground transition-colors hover:text-foreground sm:block"
            >
              Sign in
            </Link>
          )}
          <Link
            href="/organizations"
            className="rounded-md bg-brand px-3 py-1.5 text-sm font-medium text-brand-foreground transition-opacity hover:opacity-90"
          >
            {user ? 'Dashboard' : <>Start<span className="hidden sm:inline"> your project</span></>}
          </Link>
        </div>
      </div>
    </header>
  )
}
