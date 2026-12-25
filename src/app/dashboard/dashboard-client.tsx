'use client'

import { useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import Link from 'next/link'
import { Plus, Settings } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import ServerMetricsCards from '@/components/dashboard/ServerMetricsCard'
import { PRODUCT_NAME } from '@/lib/brand'

interface Project {
  id: string
  name: string
  slug: string
  description?: string
  status: string
  createdAt: string
  runtime?: { state: 'running' | 'degraded' | 'down' | 'missing'; problems: string[] } | null
}

export default function DashboardPage({ ready }: { ready: boolean }) {
  const [projects, setProjects] = useState<Project[]>([])
  const [loading, setLoading] = useState(true)
  const [initializing, setInitializing] = useState(false)
  const [initialized, setInitialized] = useState(ready)
  const [initProgress, setInitProgress] = useState('')
  const [error, setError] = useState('')
  const [selectedProject, setSelectedProject] = useState<Project | null>(null)
  const [projectUrls, setProjectUrls] = useState<Record<string, string>>({})
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const router = useRouter()

  const fetchProjects = async () => {
    try {
      const response = await fetch('/api/projects')
      if (response.ok) {
        const data = await response.json()
        setProjects(data.projects)
        if (data.projects.length > 0) {
          setInitialized(true)
        }
      } else if (response.status === 401) {
        router.push('/auth/login')
        return
      }
    } catch {
      setError('Failed to load projects')
    } finally {
      setLoading(false)
    }
  }

  const handleInitialize = async () => {
    setInitializing(true)
    setError('')
    setInitProgress('Starting initialization...')

    try {
      setInitProgress('Creating directories...')
      await new Promise(resolve => setTimeout(resolve, 500)) // Small delay for UX

      setInitProgress('Cloning Supabase repository (this may take a few minutes)...')
      const response = await fetch('/api/projects/initialize', {
        method: 'POST',
      })

      if (response.ok) {
        setInitProgress('Repository cloned successfully!')
        await new Promise(resolve => setTimeout(resolve, 1000))
        setInitialized(true)
        setInitProgress('')
        // The next step on a new server: an organization to put projects in.
        router.push('/organizations')
      } else {
        const data = await response.json()
        setError(data.error || 'Initialization failed')
        setInitProgress('')
      }
    } catch {
      setError('An error occurred during initialization')
      setInitProgress('')
    } finally {
      setInitializing(false)
    }
  }

  const handleCreateProject = () => {
    router.push('/dashboard/create-project')
  }

  const handleManageProject = async (project: Project) => {
    setSelectedProject(project)

    // Fetch project URLs from environment variables
    try {
      const response = await fetch(`/api/projects/${project.id}/env`)
      if (response.ok) {
        const data = await response.json()
        const envVars = data.envVars || {}

        // Extract URLs from environment variables
        const urls: Record<string, string> = {}
        if (envVars.KONG_HTTP_PORT) {
          urls['API Gateway'] = `http://localhost:${envVars.KONG_HTTP_PORT}`
        }
        if (envVars.STUDIO_PORT) {
          urls['Supabase Studio'] = `http://localhost:${envVars.KONG_HTTP_PORT || 8000}`
        }
        if (envVars.ANALYTICS_PORT) {
          urls['Analytics (Logflare)'] = `http://localhost:${envVars.ANALYTICS_PORT}`
        }
        if (envVars.POSTGRES_PORT) {
          urls['Database'] = `postgresql://postgres:${envVars.POSTGRES_PASSWORD || 'password'}@localhost:${envVars.POSTGRES_PORT}/postgres`
        }

        setProjectUrls(urls)
      }
    } catch (error) {
      console.error('Failed to fetch project URLs:', error)
    }
  }

  const handleDeleteProject = async () => {
    if (!selectedProject) return

    setDeleting(true)
    try {
      const response = await fetch(`/api/projects/${selectedProject.id}`, {
        method: 'DELETE',
      })

      if (response.ok) {
        // Remove project from local state
        setProjects(prev => prev.filter(p => p.id !== selectedProject.id))
        setSelectedProject(null)
        setShowDeleteConfirm(false)
      } else {
        const data = await response.json()
        setError(data.error || 'Failed to delete project')
      }
    } catch (error) {
      setError('Failed to delete project')
      console.error('Delete project error:', error)
    } finally {
      setDeleting(false)
    }
  }

  const closeModal = () => {
    setSelectedProject(null)
    setShowDeleteConfirm(false)
    setProjectUrls({})
  }

  useEffect(() => {
    fetchProjects()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center">
        <div>Loading...</div>
      </div>
    )
  }

  return (
    <div>
      <main className="mx-auto max-w-6xl px-6 py-10">
        {!initialized && projects.length === 0 ? (
          <div className="flex flex-col items-center justify-center min-h-[400px] text-center">
            <Card className="w-full max-w-md">
              <CardHeader>
                <CardTitle>Welcome to {PRODUCT_NAME}</CardTitle>
                <CardDescription>
                  Initialize your workspace to get started with managing Supabase projects
                </CardDescription>
              </CardHeader>
              <CardContent>
                {error && (
                  <div className="bg-red-500/10 border border-red-500/20 text-red-500 px-4 py-3 rounded mb-4">
                    {error}
                  </div>
                )}

                {initProgress && (
                  <div className="mb-4">
                    <div className="flex items-center gap-2 text-blue-500 mb-2">
                      <div className="w-4 h-4 border-2 border-blue-500/30 border-t-blue-500 rounded-full animate-spin"></div>
                      <span className="text-sm">{initProgress}</span>
                    </div>
                    <div className="w-full bg-gray-700 rounded-full h-2">
                      <div className="bg-blue-500 h-2 rounded-full animate-pulse" style={{ width: '45%' }}></div>
                    </div>
                  </div>
                )}

                <Button
                  onClick={handleInitialize}
                  disabled={initializing}
                  className="w-full"
                >
                  {initializing ? 'Initializing...' : 'Initialize'}
                </Button>

                <p className="text-xs text-muted-foreground mt-3 text-center">
                  This will clone the Supabase repository (~500MB) and set up the workspace
                </p>
              </CardContent>
            </Card>
          </div>
        ) : (
          <div>
            <div className="mb-8 flex flex-wrap items-center justify-between gap-3">
              <h1 className="text-2xl font-semibold">All projects</h1>
              <div className="flex gap-2">
                <Button variant="outline" size="sm" onClick={() => router.push('/dashboard/settings')}>
                  <Settings className="mr-2 h-4 w-4" /> Panel settings
                </Button>
                <Button size="sm" onClick={handleCreateProject}>
                  <Plus className="mr-2 h-4 w-4" /> New project
                </Button>
              </div>
            </div>

            <ServerMetricsCards />

            {projects.length === 0 ? (
              <Card>
                <CardContent className="flex flex-col items-center justify-center py-12 text-center">
                  <h3 className="text-lg font-medium mb-2">No projects yet</h3>
                  <p className="text-muted-foreground mb-4">
                    Create your first project to get started
                  </p>
                  <Button onClick={handleCreateProject}>
                    <svg className="w-4 h-4 mr-2" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v16m8-8H4" />
                    </svg>
                    Create Project
                  </Button>
                </CardContent>
              </Card>
            ) : (
              <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                {projects.map((project) => {
                  const broken = project.status === 'active' && project.runtime && project.runtime.state !== 'running'
                  const state = !broken
                    ? project.status
                    : { missing: 'containers missing', down: 'not running', degraded: 'degraded', running: '' }[
                        project.runtime!.state
                      ]
                  const tone = broken ? 'bg-amber-400' : project.status === 'active' ? 'bg-emerald-400' : 'bg-zinc-400'
                  return (
                    <div
                      key={project.id}
                      className="relative rounded-lg border border-border bg-surface p-5 transition-colors hover:border-brand/50 hover:bg-surface-2"
                    >
                      <Link href={`/project/${project.id}`} className="text-sm font-medium after:absolute after:inset-0">
                        {project.name}
                      </Link>
                      <p className="mt-1 truncate text-xs text-muted-foreground">
                        {project.description || <span className="font-mono">{project.slug}</span>}
                      </p>
                      <div className="mt-8 flex items-center justify-between text-xs text-muted-foreground">
                        <span
                          className="flex items-center gap-2 capitalize"
                          title={broken ? project.runtime!.problems.join(', ') : undefined}
                        >
                          <span className={`h-2 w-2 rounded-full ${tone}`} /> {state}
                        </span>
                        <button
                          className="relative rounded-md border border-border px-2 py-1 hover:bg-accent hover:text-foreground"
                          onClick={() => handleManageProject(project)}
                        >
                          Manage
                        </button>
                      </div>
                    </div>
                  )
                })}
              </div>
            )}
          </div>
        )}
      </main>

      {/* Project Management Modal */}
      {selectedProject && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50">
          <div className="rounded-lg border border-border bg-popover max-w-md w-full mx-4">
            <div className="p-6">
              <div className="flex justify-between items-center mb-4">
                <h3 className="text-lg font-semibold">Manage Project</h3>
                <button
                  onClick={closeModal}
                  className="text-muted-foreground hover:text-foreground"
                >
                  <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                  </svg>
                </button>
              </div>

              <div className="mb-6">
                <h4 className="font-medium text-foreground mb-2">{selectedProject.name}</h4>
                <p className="text-sm text-muted-foreground mb-4">{selectedProject.description}</p>

                {/* Project URLs */}
                <div className="space-y-2">
                  <h5 className="text-sm font-medium text-muted-foreground">Service URLs:</h5>
                  {Object.entries(projectUrls).map(([name, url]) => (
                    <div key={name} className="flex items-center justify-between p-2 bg-surface-2 rounded">
                      <span className="text-sm text-muted-foreground">{name}:</span>
                      <a
                        href={url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-sm text-blue-600 hover:text-blue-800 dark:text-blue-400 dark:hover:text-blue-300 font-mono truncate max-w-xs"
                        title={url}
                      >
                        {url}
                        <svg className="w-3 h-3 inline ml-1" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10 6H6a2 2 0 00-2 2v10a2 2 0 002 2h10a2 2 0 002-2v-4M14 4h6m0 0v6m0-6L10 14" />
                        </svg>
                      </a>
                    </div>
                  ))}
                  {Object.keys(projectUrls).length === 0 && (
                    <p className="text-sm text-muted-foreground">No active services found</p>
                  )}
                </div>
              </div>

              <div className="flex gap-3">
                <Button
                  variant="outline"
                  onClick={() => router.push(`/dashboard/projects/${selectedProject.id}/configure`)}
                  className="flex-1"
                >
                  <svg className="w-4 h-4 mr-2" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.065 2.572c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.572 1.065c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.065-2.572c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065z" />
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
                  </svg>
                  Configure
                </Button>
                <Button
                  variant="destructive"
                  onClick={() => setShowDeleteConfirm(true)}
                  className="flex-1"
                >
                  <svg className="w-4 h-4 mr-2" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1-1H8a1 1 0 00-1 1v3M4 7h16" />
                  </svg>
                  Delete
                </Button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Delete Confirmation Modal */}
      {showDeleteConfirm && selectedProject && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50">
          <div className="rounded-lg border border-border bg-popover max-w-md w-full mx-4">
            <div className="p-6">
              <div className="flex items-center gap-3 mb-4">
                <div className="w-10 h-10 rounded-full bg-red-100 dark:bg-red-900/20 flex items-center justify-center">
                  <svg className="w-5 h-5 text-red-600 dark:text-red-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-2.5L13.732 4c-.77-.833-1.964-.833-2.732 0L4.082 16.5c-.77.833.192 2.5 1.732 2.5z" />
                  </svg>
                </div>
                <div>
                  <h3 className="text-lg font-semibold text-foreground">Delete Project</h3>
                  <p className="text-sm text-muted-foreground">This action cannot be undone</p>
                </div>
              </div>

              <div className="mb-6">
                <p className="text-muted-foreground mb-2">
                  Are you sure you want to delete <strong>{selectedProject.name}</strong>?
                </p>
                <p className="text-sm text-muted-foreground">
                  This will:
                </p>
                <ul className="text-sm text-muted-foreground mt-1 ml-4 list-disc">
                  <li>Stop all running Docker containers</li>
                  <li>Remove all project files and data</li>
                  <li>Delete the project from the database</li>
                </ul>
              </div>

              <div className="flex gap-3">
                <Button
                  variant="outline"
                  onClick={() => setShowDeleteConfirm(false)}
                  className="flex-1"
                  disabled={deleting}
                >
                  Cancel
                </Button>
                <Button
                  variant="destructive"
                  onClick={handleDeleteProject}
                  className="flex-1"
                  disabled={deleting}
                >
                  {deleting ? (
                    <div className="flex items-center gap-2">
                      <div className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin"></div>
                      Deleting...
                    </div>
                  ) : (
                    'Delete Project'
                  )}
                </Button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}