import Link from 'next/link'

import { PRODUCT_NAME } from '@/lib/brand'

export function BrandMark({ className = 'h-6 w-6' }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} aria-hidden="true">
      <defs>
        <linearGradient id="brandGrad" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="hsl(var(--brand))" />
          <stop offset="100%" stopColor="hsl(var(--brand-strong))" />
        </linearGradient>
      </defs>
      <rect x="1" y="1" width="22" height="22" rx="6" fill="url(#brandGrad)" />
      <path
        d="M6.5 17V7.5L12 13.5l5.5-6V17"
        fill="none"
        stroke="hsl(var(--brand-foreground))"
        strokeWidth="2.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

export function BrandLogo({ label = PRODUCT_NAME }: { label?: string }) {
  return (
    <Link href="/" className="flex items-center gap-2">
      <BrandMark />
      <span className="text-[15px] font-semibold tracking-tight text-foreground">{label}</span>
    </Link>
  )
}
