'use client'

import {
  Activity,
  Archive,
  Database,
  FolderClosed,
  GitBranch,
  Github,
  Home,
  Lock,
  ScrollText,
  Settings,
  SquareTerminal,
  Table2,
  Zap,
} from 'lucide-react'

/**
 * The project sidebar: a rail of icons that opens over the page on hover or keyboard focus, with the
 * order and grouping of Supabase Cloud's. Pages of the project's own Studio open in a new tab.
 */
type Entry =
  | { id: string; label: string; icon: typeof Home }
  | { studio: string; label: string; icon: typeof Home }

const GROUPS: Entry[][] = [
  [
    { id: 'overview', label: 'Project Overview', icon: Home },
    { studio: 'editor', label: 'Table Editor', icon: Table2 },
    { studio: 'sql', label: 'SQL Editor', icon: SquareTerminal },
  ],
  [
    { studio: 'database/tables', label: 'Database', icon: Database },
    { studio: 'auth/users', label: 'Authentication', icon: Lock },
    { id: 'storage', label: 'Storage', icon: FolderClosed },
    { id: 'functions', label: 'Edge Functions', icon: Zap },
  ],
  [
    { id: 'reports', label: 'Reports', icon: Activity },
    { id: 'logs', label: 'Logs', icon: ScrollText },
    { id: 'backups', label: 'Backups', icon: Archive },
    { id: 'branches', label: 'Branches', icon: GitBranch },
    { id: 'github', label: 'GitHub', icon: Github },
  ],
  [{ id: 'settings', label: 'Project Settings', icon: Settings }],
]

export function ProjectSidebar({
  active,
  visible,
  studioUrl,
}: {
  active: string
  /** Sections this role may open. */
  visible: readonly string[]
  /** The project's Studio, or null when this role may not open it. */
  studioUrl: string | null
}) {
  const groups = GROUPS.map((group) =>
    group.filter((e) => ('id' in e ? visible.includes(e.id) : studioUrl !== null))
  ).filter((group) => group.length > 0)

  return (
    <div className="shrink-0 md:w-[52px]">
      <nav
        aria-label="Project"
        className="group z-30 flex overflow-x-auto border-b border-border bg-surface md:fixed md:bottom-0 md:left-0 md:top-12 md:w-[52px] md:flex-col md:overflow-y-auto md:overflow-x-hidden md:border-b-0 md:border-r md:transition-[width] md:duration-150 md:focus-within:w-56 md:hover:w-56 md:hover:shadow-xl"
      >
        {groups.map((group, i) => (
          <ul
            key={i}
            className="flex gap-0.5 p-2 md:flex-col md:[&:not(:first-child)]:border-t md:[&:not(:first-child)]:border-border"
          >
            {group.map((e) => {
              const current = 'id' in e && e.id === active
              return (
                <li key={e.label}>
                  <a
                    href={'id' in e ? `#${e.id}` : `${studioUrl}/project/default/${e.studio}`}
                    {...('studio' in e ? { target: '_blank', rel: 'noreferrer' } : {})}
                    aria-current={current ? 'page' : undefined}
                    className={`flex h-9 items-center gap-3 whitespace-nowrap rounded-md px-2 text-sm ${
                      current
                        ? 'bg-accent text-foreground'
                        : 'text-muted-foreground hover:bg-accent hover:text-foreground'
                    }`}
                  >
                    <e.icon className="h-5 w-5 shrink-0" strokeWidth={1.5} />
                    <span className="transition-opacity md:opacity-0 md:group-focus-within:opacity-100 md:group-hover:opacity-100">
                      {e.label}
                    </span>
                  </a>
                </li>
              )
            })}
          </ul>
        ))}
      </nav>
    </div>
  )
}
