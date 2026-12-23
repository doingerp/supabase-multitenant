'use client'

import { useEffect, useState, useCallback } from 'react'

interface SystemMetrics {
    cpu: {
        usage: number
        cores: number
    }
    memory: {
        used: number
        total: number
        percentage: number
    }
    disk: {
        used: number
        total: number
        percentage: number
    }
    network: {
        bytesIn: number
        bytesOut: number
    }
    uptime: number
    hostname: string
}

function formatBytes(bytes: number): string {
    if (bytes === 0) return '0 B'
    const k = 1024
    const sizes = ['B', 'KB', 'MB', 'GB', 'TB']
    const i = Math.floor(Math.log(bytes) / Math.log(k))
    return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + ' ' + sizes[i]
}

function formatUptime(seconds: number): string {
    const days = Math.floor(seconds / 86400)
    const hours = Math.floor((seconds % 86400) / 3600)
    const mins = Math.floor((seconds % 3600) / 60)

    if (days > 0) return `${days}d ${hours}h`
    if (hours > 0) return `${hours}h ${mins}m`
    return `${mins}m`
}

function MetricCard({ title, value, subtitle }: { title: string; value: string; subtitle: string }) {
    return (
        <div className="rounded-lg border border-border bg-surface px-4 py-3">
            <p className="text-xs text-muted-foreground">{title}</p>
            <p className="mt-1 text-xl font-medium">{value}</p>
            <p className="mt-0.5 text-xs text-muted-foreground">{subtitle}</p>
        </div>
    )
}

export default function ServerMetricsCards() {
    const [metrics, setMetrics] = useState<SystemMetrics | null>(null)
    const [loading, setLoading] = useState(true)
    const [error, setError] = useState<string | null>(null)

    const fetchMetrics = useCallback(async () => {
        try {
            const response = await fetch('/api/system/metrics')

            if (response.ok) {
                const data = await response.json()
                setMetrics(data.metrics)
                setError(null)
            } else if (response.status === 401) {
                setError('Session expired')
            } else {
                setError('Failed to fetch metrics')
            }
        } catch {
            setError('Connection error')
        } finally {
            setLoading(false)
        }
    }, [])

    useEffect(() => {
        fetchMetrics()

        // Update every 5 seconds for real-time feel
        const interval = setInterval(fetchMetrics, 5000)

        return () => clearInterval(interval)
    }, [fetchMetrics])

    if (loading) return <div className="mb-8 h-[118px] animate-pulse rounded-lg bg-surface" />

    if (error) {
        return (
            <div className="mb-8 p-4 bg-red-500/10 border border-red-500/20 rounded-lg text-red-400 text-sm">
                <span className="font-medium">Metrics Error:</span> {error}
            </div>
        )
    }

    if (!metrics) return null

    const { cpu, memory, disk, network } = metrics
    return (
        <div className="mb-8">
            <p className="mb-2 text-xs text-muted-foreground">
                Server {metrics.hostname} · up {formatUptime(metrics.uptime)}
            </p>
            <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
                <MetricCard title="CPU" value={`${cpu.usage}%`} subtitle={`${cpu.cores} cores`} />
                <MetricCard
                    title="Memory"
                    value={`${memory.percentage}%`}
                    subtitle={`${formatBytes(memory.used)} of ${formatBytes(memory.total)}`}
                />
                <MetricCard
                    title="Disk"
                    value={`${disk.percentage}%`}
                    subtitle={`${formatBytes(disk.used)} of ${formatBytes(disk.total)}`}
                />
                <MetricCard
                    title="Network received"
                    value={formatBytes(network.bytesIn)}
                    subtitle={`${formatBytes(network.bytesOut)} sent`}
                />
            </div>
        </div>
    )
}
