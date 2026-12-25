import Link from 'next/link'
import { BrandMark } from '@/components/brand'
import { SiteHeader } from '@/components/site-header'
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

const steps = [
  { title: 'Create an organization', desc: 'It groups your projects and the people who work on them.' },
  { title: 'Create a project', desc: 'It gets its own database, sign-in, storage and edge functions. Wait until it is running.' },
  { title: 'Connect your app', desc: 'Open the project, press Connect, and copy the project URL and the anon key into your app.' },
  { title: 'Bring what you have', desc: 'Import a Supabase Cloud project under Backups, or connect a GitHub repository under GitHub.' },
  { title: 'Before real users arrive', desc: 'Set the Site URL under Authentication, and turn on Row Level Security for every table.' },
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
      <SiteHeader />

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

        {/* Getting started */}
        <section id="getting-started" className="container mx-auto max-w-3xl scroll-mt-20 px-4 pb-4">
          <h2 className="text-center text-2xl font-bold">Getting started</h2>
          <ol className="mt-10 space-y-3">
            {steps.map((step, index) => (
              <li key={step.title} className="flex gap-4 rounded-lg border bg-card p-5">
                <span className="font-mono text-sm text-brand">{index + 1}</span>
                <div>
                  <h3 className="font-semibold">{step.title}</h3>
                  <p className="mt-1 text-sm text-muted-foreground">{step.desc}</p>
                </div>
              </li>
            ))}
          </ol>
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
