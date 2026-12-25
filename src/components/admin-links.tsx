import Link from 'next/link'
import { Archive, Boxes, Building2, Gauge, Globe, Users } from 'lucide-react'
import { SYSTEM_ADMIN_ROLES } from '@/lib/system-admin'

const links = [
  { label: 'Platform', icon: Gauge, href: '/admin', ownerOnly: false },
  { label: 'Accounts', icon: Users, href: '/admin#accounts', ownerOnly: false },
  { label: 'All organizations', icon: Building2, href: '/admin#organizations', ownerOnly: false },
  { label: 'Every project', icon: Boxes, href: '/admin#projects', ownerOnly: false },
  // Last part of the Admin page.
  { label: 'Outside backups', icon: Archive, href: '/admin#offsite', ownerOnly: true },
  { label: 'Panel domain', icon: Globe, href: '/dashboard/settings', ownerOnly: true },
]

/**
 * The Admin part of a side menu. `role` is the account's own role (`users.role`), never a role in an
 * organization. It only decides what is shown: the pages check the account in the database.
 */
export function AdminLinks({ role }: { role?: string }) {
  if (!(SYSTEM_ADMIN_ROLES as readonly string[]).includes(role ?? '')) return null
  return (
    <nav
      aria-label="Admin"
      className="flex items-center gap-1 overflow-x-auto border-t border-border p-2 md:flex-col md:items-stretch md:p-3"
    >
      <p className="px-3 py-1 text-xs font-medium text-muted-foreground">Admin</p>
      {links.map((link) =>
        link.ownerOnly && role !== 'owner' ? null : (
          <Link
            key={link.href}
            href={link.href}
            className="flex items-center gap-2.5 whitespace-nowrap rounded-md px-3 py-2 text-sm text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            <link.icon className="h-4 w-4" /> {link.label}
          </Link>
        )
      )}
    </nav>
  )
}
