import { describe, expect, it } from 'vitest'

import { parseAuthWrite } from '../src/lib/auth-provider-settings'
import { authUrlEntries, authUrls } from '../src/lib/auth-urls'

const SITE = 'https://app.example.com'
const save = (redirectUrls: string[], siteUrl = SITE) => authUrlEntries({ siteUrl, redirectUrls })

describe('URL configuration', () => {
  it('writes the variables GoTrue reads, trimmed and without repeats', () => {
    const good = ['https://a.example.app/**', ' http://localhost:3000/* ', 'https://*.example.app/**', 'myapp://login', 'https://a.example.app/**', 'http://127.0.0.1:5173/cb?x=1&y=2']
    const result = save(good, ` ${SITE} `)
    expect(result).toEqual({
      entries: {
        SITE_URL: SITE,
        ADDITIONAL_REDIRECT_URLS: 'https://a.example.app/**,http://localhost:3000/*,https://*.example.app/**,myapp://login,http://127.0.0.1:5173/cb?x=1&y=2',
      },
    })
    if ('entries' in result) expect(authUrls(result.entries).redirectUrls).toHaveLength(5)
    expect(save([])).toEqual({ entries: { SITE_URL: SITE, ADDITIONAL_REDIRECT_URLS: '' } })
  })

  it.each([
    'app.example.com', 'https://', 'https://[a', 'https://a.com/{x', 'https://a.com/\\', 'https://a.com,https://b.com',
    'https://a.com/$HOME', 'https://a.com/\nJWT_SECRET=x', 'https://a.com/#x', 'javascript://a.com/%0aalert(1)',
    'https://u@a.com', 'https://*', 'https://**', 'https://*.*/x', 'https://*:3000/**', 'http://10.0.0.5/**',
  ])('refuses %j', (url) => {
    expect(save([url])).toHaveProperty('error')
  })

  it('needs one exact Site URL', () => {
    for (const site of ['', 'app.example.com', 'https://*.example.com']) expect(save([], site)).toHaveProperty('error')
  })

  it('never takes a missing list for an empty one', () => {
    expect(parseAuthWrite({ siteUrl: SITE })).toBeNull()
    expect(parseAuthWrite({ siteUrl: SITE, redirectUrls: [1] })).toBeNull()
    expect(parseAuthWrite({ siteUrl: SITE, redirectUrls: [] })).toEqual({ siteUrl: SITE, redirectUrls: [] })
  })
})
