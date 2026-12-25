import { describe, expect, it } from 'vitest'

import { buildTenantRouterConfig, customDomainConflict, newProjectHostTaken } from '@/lib/tenant-gateway'
import { tenantInputsFromProjects } from '@/lib/tenant-gateway-apply'

const base = {
  slug: 'shop-1700000000000',
  baseDomain: 'example.com',
  panelHost: 'panel.example.com',
  domain: null as string | null,
  studioDomain: null as string | null,
  others: [{ slug: 'blog-1700000000001', domain: 'api.blog.io', studioDomain: 'studio.blog.io' }],
}

describe('customDomainConflict', () => {
  it('accepts free names, and empty fields', () => {
    expect(customDomainConflict(base)).toBeNull()
    expect(customDomainConflict({ ...base, domain: 'api.shop.io', studioDomain: 'shop-studio.example.com' })).toBeNull()
  })

  it('refuses one name for both the API and Studio', () => {
    expect(customDomainConflict({ ...base, domain: 'a.shop.io', studioDomain: 'a.shop.io' })).toMatch(/different/)
  })

  it.each(['shop.example.com', 'shop-1700000000000-studio.example.com'])('refuses its own address %s', (name) => {
    expect(customDomainConflict({ ...base, domain: name })).toMatch(/own address/)
    expect(customDomainConflict({ ...base, studioDomain: name })).toMatch(/own address/)
  })

  it.each([
    'panel.example.com', 'blog.example.com', 'blog-1700000000001-studio.example.com', 'api.blog.io', 'studio.blog.io',
  ])('refuses %s, used elsewhere', (name) => {
    expect(customDomainConflict({ ...base, domain: name })).not.toBeNull()
    expect(customDomainConflict({ ...base, studioDomain: name })).not.toBeNull()
  })
})

describe('a duplicate that is already stored', () => {
  it('is left out of the gateway and the router', () => {
    const env = { GATEWAY_SLOT: '0', ANON_KEY: 'a', SERVICE_ROLE_KEY: 's' }
    const own = 'shop.example.com'
    expect(tenantInputsFromProjects([{ slug: base.slug, env, domain: own }], 'example.com').tenants[0].customDomains).toEqual([])
    expect(tenantInputsFromProjects([{ slug: base.slug, env, domain: null }], 'example.com').tenants[0].internalHost).toBe(`${base.slug}-gw`)
    expect(tenantInputsFromProjects([{ slug: base.slug, env, domain: 'api.shop.io' }], 'example.com').tenants[0].customDomains).toEqual(['api.shop.io'])
    const router = (api: string, studio: string) =>
      buildTenantRouterConfig({ slug: base.slug, baseDomain: 'example.com', publishedPort: 11130, customApiDomain: api, customStudioDomain: studio })
    expect(router(own, own)).not.toContain('-custom-')
    expect(router('api.shop.io', 'studio.shop.io')).toContain('Host(`studio.shop.io`)')
  })
})

describe('newProjectHostTaken', () => {
  const taken = (slug: string, others: Array<{ slug: string; domain: string | null; studioDomain: string | null }> = base.others) =>
    newProjectHostTaken({ slug, baseDomain: 'example.com', panelHost: 'panel.example.com', others })

  it('refuses the address of the panel or of another project', () => {
    expect(taken('blog-1800000000000')).toBe(true)
    expect(taken('panel-1800000000000')).toBe(true)
    expect(taken('blog-1700000000001-studio-1800000000000')).toBe(true)
    expect(taken('api-1800000000000', [{ slug: 'x-1', domain: 'api.example.com', studioDomain: null }])).toBe(true)
  })

  it('accepts a free one, also a numbered name', () => {
    expect(taken('shop-1800000000000')).toBe(false)
    expect(taken('blog-2-1800000000000')).toBe(false)
  })
})
