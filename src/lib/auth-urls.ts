/**
 * Where a project's users may be sent after they sign in: the Site URL and the Redirect URLs.
 *
 * GoTrue reads the list from one comma-separated variable, does not trim it, and compiles every entry
 * with `glob.MustCompile`, which panics on a malformed pattern. One bad entry would therefore stop the
 * whole sign-in service, so entries are checked here and not left to it.
 */

export const MAX_REDIRECT_URLS = 100
const MAX_LENGTH = 500

export interface AuthUrls {
  siteUrl: string
  redirectUrls: string[]
}

export function authUrls(env: Record<string, string>): AuthUrls {
  const redirectUrls = (env.ADDITIONAL_REDIRECT_URLS ?? '').split(',').map((u) => u.trim()).filter(Boolean)
  return { siteUrl: env.SITE_URL ?? '', redirectUrls: [...new Set(redirectUrls)] }
}

/** What is wrong with one address, or null. */
function problem(url: string): string | null {
  if (url.length > MAX_LENGTH) return `is longer than ${MAX_LENGTH} characters`
  const match = /^([a-z][a-z0-9+.-]*):\/\/([^/?#]*)/i.exec(url)
  if (!match) return 'must start with https://, http:// or the scheme of your app, such as myapp://'
  // Commas separate the entries, `$` and quotes mean something in an .env file, the brackets are the
  // pattern syntax that can fail to compile, and GoTrue drops everything after `#` before it matches.
  const bad = /[\s,$"'`\\<>[\]{}#]|[^\x21-\x7e]/.exec(url)
  if (bad) return `has a character that is not allowed: "${bad[0]}"`
  const scheme = match[1].toLowerCase()
  if (['javascript', 'data', 'vbscript', 'file', 'blob'].includes(scheme)) return `cannot use ${scheme}://`
  if (scheme === 'http' || scheme === 'https') {
    const authority = match[2]
    if (authority.includes('@')) return 'cannot hold a user name'
    const host = authority.replace(/:[^:]*$/, '')
    if (!host) return 'has no domain'
  }
  return null
}

/** The variables to write, or the reason the input is refused. */
export function authUrlEntries(input: AuthUrls): { entries: Record<string, string> } | { error: string } {
  const siteUrl = input.siteUrl.trim()
  if (!siteUrl) return { error: 'Site URL is required' }
  const site = problem(siteUrl)
  if (site) return { error: `Site URL ${site}` }
  if (siteUrl.includes('*')) return { error: 'Site URL must be one exact address, without *' }

  const urls = [...new Set(input.redirectUrls.map((u) => u.trim()).filter(Boolean))]
  if (urls.length > MAX_REDIRECT_URLS) return { error: `At most ${MAX_REDIRECT_URLS} redirect URLs` }
  for (const url of urls) {
    const wrong = problem(url)
    if (wrong) return { error: `${url.slice(0, 100)} ${wrong}` }
    if (/^https?:/i.test(url)) {
      const host = url.replace(/^https?:\/\//i, '').split(/[/?]/)[0].replace(/:[^:]*$/, '')
      // `https://*` or `https://*.*` would hand a signed-in user's session to any website.
      if (!/[a-z0-9]/i.test(host)) return { error: `${url.slice(0, 100)} allows every website. Name the domain.` }
      if (/^[\d.]+$/.test(host) && !host.startsWith('127.')) {
        return { error: `${url.slice(0, 100)} is an IP address, which the sign-in service never accepts. Use a domain.` }
      }
    }
  }
  return { entries: { SITE_URL: siteUrl, ADDITIONAL_REDIRECT_URLS: urls.join(',') } }
}
