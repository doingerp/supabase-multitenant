import { existsSync } from 'node:fs'
import path from 'node:path'

import { redirect } from 'next/navigation'

import { AppTopbar } from '@/components/app-topbar'
import { getSessionUser } from '@/lib/auth'
import { getCoreBasePath } from '@/lib/paths'

import DashboardClient from './dashboard-client'

export const dynamic = 'force-dynamic'

export default async function DashboardPage() {
  const user = await getSessionUser()
  if (!user) redirect('/auth/login?next=/dashboard')
  // An empty project list does not mean that this server still has to be set up.
  const ready = existsSync(path.join(getCoreBasePath(), 'docker'))
  return (
    <div className="min-h-screen bg-background">
      <AppTopbar crumbs={[{ label: 'All projects' }]} user={user} />
      <DashboardClient ready={ready} />
    </div>
  )
}
