import Link from 'next/link'
import { BrandLogo, BrandMark } from '@/components/brand'
import { PRODUCT_NAME } from '@/lib/brand'

export const metadata = {
  title: `${PRODUCT_NAME} — Documentation`,
  description:
    'Self-host Supabase as your own Supabase.com-style cloud. One infrastructure, many isolated databases, with scalable multitenancy.',
}

const features = [
  { title: 'Backups', desc: 'Daily backups, also to a bucket outside the server.' },
  { title: 'Docker Integration', desc: 'Automated Docker Compose deployment per project.' },
  { title: 'Traefik Reverse Proxy', desc: 'Automatic HTTPS with Let\u2019s Encrypt certificates.' },
  { title: 'Secure Registration', desc: 'First-user-only admin registration.' },
  { title: 'Environment Config', desc: 'Web UI for managing project environment variables.' },
  { title: 'Custom Domains', desc: 'Assign unique domains to each Supabase project.' },
  { title: 'Team Management', desc: 'User authentication and team access control.' },
  { title: 'Modern Interface', desc: 'Dark, responsive design built with shadcn/ui.' },
]

const stack: Array<[string, string]> = [
  ['Frontend', 'Next.js 15 \u00b7 TypeScript \u00b7 Tailwind \u00b7 shadcn/ui'],
  ['Backend', 'Next.js API Routes \u00b7 Prisma ORM'],
  ['Database', 'PostgreSQL'],
  ['Proxy', 'Traefik v3 \u00b7 Let\u2019s Encrypt'],
  ['Container', 'Docker \u00b7 Docker Compose'],
]

export default function DocsPage() {
  return (
    <div className="min-h-screen bg-background text-foreground">
      {/* Nav */}
      <header className="border-b">
        <div className="container mx-auto px-4 py-4 flex items-center justify-between">
          <BrandLogo />
          <nav className="flex items-center gap-4 text-sm">
            <Link
              href="/"
              className="rounded-md bg-primary px-4 py-2 font-medium text-primary-foreground hover:opacity-90"
            >
              Open App
            </Link>
          </nav>
        </div>
      </header>

      <main>
        {/* Hero */}
        <section className="container mx-auto px-4 py-20 text-center">
          <BrandMark className="mx-auto mb-6 h-24 w-24" />
          <h1 className="text-4xl md:text-5xl font-bold tracking-tight">{PRODUCT_NAME}</h1>
          <p className="mx-auto mt-4 max-w-2xl text-lg text-muted-foreground">
            Self-host Supabase as your own Supabase.com-style cloud — one infrastructure, many
            isolated databases, with scalable multitenancy.
          </p>
          <div className="mt-8 flex flex-wrap items-center justify-center gap-3">
            <Link
              href="/"
              className="rounded-md bg-emerald-600 px-5 py-2.5 font-medium text-white hover:bg-emerald-500"
            >
              Get Started
            </Link>
          </div>
        </section>

        {/* Features */}
        <section className="container mx-auto px-4 py-20">
          <h2 className="text-center text-2xl font-bold">Features</h2>
          <div className="mt-10 grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-4">
            {features.map((f) => (
              <div key={f.title} className="rounded-lg border bg-card p-5">
                <h3 className="font-semibold">{f.title}</h3>
                <p className="mt-1 text-sm text-muted-foreground">{f.desc}</p>
              </div>
            ))}
          </div>
        </section>

        {/* Tech stack */}
        <section className="container mx-auto px-4 py-20">
          <h2 className="text-center text-2xl font-bold">Tech Stack</h2>
          <div className="mx-auto mt-8 max-w-2xl divide-y rounded-lg border">
            {stack.map(([k, v]) => (
              <div key={k} className="flex items-center justify-between px-5 py-3">
                <span className="font-medium">{k}</span>
                <span className="text-sm text-muted-foreground">{v}</span>
              </div>
            ))}
          </div>
        </section>
      </main>

      <footer className="border-t">
        <div className="container mx-auto px-4 py-8 text-center text-sm text-muted-foreground">
          <p>Self-host Supabase — your own Supabase-style cloud.</p>
          <p className="mt-2">
            <Link href="/" className="hover:text-foreground">
              Open App
            </Link>
          </p>
        </div>
      </footer>
    </div>
  )
}
