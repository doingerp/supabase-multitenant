import { redirect } from 'next/navigation'

import { AppTopbar } from '@/components/app-topbar'
import { getSessionUser } from '@/lib/auth'

import DashboardClient from './dashboard-client'

export const dynamic = 'force-dynamic'

export default async function DashboardPage() {
  const user = await getSessionUser()
  if (!user) redirect('/auth/login?next=/dashboard')
  return (
    <div className="min-h-screen bg-background">
      <AppTopbar crumbs={[{ label: 'All projects' }]} user={user} />
      <DashboardClient />
    </div>
  )
}
