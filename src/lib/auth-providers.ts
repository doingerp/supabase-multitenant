/**
 * Social sign-in providers for a project's Auth service (GoTrue).
 *
 * GoTrue reads each provider from its environment: `GOTRUE_EXTERNAL_<NAME>_ENABLED`, `_CLIENT_ID`,
 * `_SECRET` and `_REDIRECT_URI`. Self-hosted Studio has no screen that writes them, so the panel owns
 * this: it stores the four values in the project's `.env`, makes sure the project's compose passes
 * them to the `auth` container, and recreates only that container.
 *
 * Everything here is pure so the rules are testable without a platform.
 */

export interface AuthProviderInfo {
  id: string
  label: string
  /** Where the account owner registers the OAuth app. */
  consoleUrl: string
  /** Set when GoTrue also takes an address for this provider (`_URL`). */
  url?: { label: string; placeholder: string; required: boolean }
  /** What is different about this provider, shown in its form. */
  hint?: string
}

/**
 * The providers Supabase Cloud lists, in its order, without the two it marks as deprecated (the
 * OAuth 1.0a Twitter and the old Slack). GoTrue names LinkedIn and Slack after their OIDC versions.
 */
export const AUTH_PROVIDERS: AuthProviderInfo[] = [
  {
    id: 'apple',
    label: 'Apple',
    consoleUrl: 'https://developer.apple.com/account/resources/identifiers/list/serviceId',
    hint: 'The client ID is your Services ID. The secret is a token you generate from your Apple key; it expires after at most 6 months, so it has to be renewed.',
  },
  {
    id: 'azure',
    label: 'Azure',
    consoleUrl: 'https://portal.azure.com/#view/Microsoft_AAD_RegisteredApps/ApplicationsListBlade',
    url: { label: 'Tenant URL', placeholder: 'https://login.microsoftonline.com/<tenant-id>', required: false },
    hint: 'Leave the tenant URL empty to accept every Microsoft account.',
  },
  { id: 'bitbucket', label: 'Bitbucket', consoleUrl: 'https://bitbucket.org/account/settings/app-passwords/' },
  { id: 'discord', label: 'Discord', consoleUrl: 'https://discord.com/developers/applications' },
  { id: 'facebook', label: 'Facebook', consoleUrl: 'https://developers.facebook.com/apps' },
  { id: 'figma', label: 'Figma', consoleUrl: 'https://www.figma.com/developers/apps' },
  { id: 'github', label: 'GitHub', consoleUrl: 'https://github.com/settings/developers' },
  {
    id: 'gitlab',
    label: 'GitLab',
    consoleUrl: 'https://gitlab.com/-/user_settings/applications',
    url: { label: 'GitLab URL', placeholder: 'https://gitlab.example.com', required: false },
    hint: 'Leave the URL empty to use gitlab.com.',
  },
  { id: 'google', label: 'Google', consoleUrl: 'https://console.cloud.google.com/apis/credentials' },
  { id: 'kakao', label: 'Kakao', consoleUrl: 'https://developers.kakao.com/console/app' },
  {
    id: 'keycloak',
    label: 'Keycloak',
    consoleUrl: 'https://www.keycloak.org/docs/latest/server_admin/',
    url: { label: 'Realm URL', placeholder: 'https://keycloak.example.com/realms/<realm>', required: true },
  },
  { id: 'linkedin_oidc', label: 'LinkedIn (OIDC)', consoleUrl: 'https://www.linkedin.com/developers/apps' },
  { id: 'notion', label: 'Notion', consoleUrl: 'https://www.notion.so/my-integrations' },
  { id: 'twitch', label: 'Twitch', consoleUrl: 'https://dev.twitch.tv/console/apps' },
  { id: 'x', label: 'X / Twitter (OAuth 2.0)', consoleUrl: 'https://developer.x.com/en/portal/dashboard' },
  { id: 'slack_oidc', label: 'Slack (OIDC)', consoleUrl: 'https://api.slack.com/apps' },
  { id: 'spotify', label: 'Spotify', consoleUrl: 'https://developer.spotify.com/dashboard' },
  {
    id: 'workos',
    label: 'WorkOS',
    consoleUrl: 'https://dashboard.workos.com/',
    hint: 'Your app has to name the WorkOS connection, organization or provider when it starts the sign-in.',
  },
  { id: 'zoom', label: 'Zoom', consoleUrl: 'https://marketplace.zoom.us/user/build' },
]

/**
 * Switches for sign-in without an outside provider. `on` is the stored value that means "on":
 * two of these variables say what is off.
 */
export const AUTH_METHODS = [
  { id: 'signup', label: 'Allow new users to sign up', key: 'DISABLE_SIGNUP', on: 'false', fallback: true },
  { id: 'email', label: 'Email', key: 'ENABLE_EMAIL_SIGNUP', on: 'true', fallback: true },
  { id: 'email_confirm', label: 'Confirm email', key: 'ENABLE_EMAIL_AUTOCONFIRM', on: 'false', fallback: true },
  { id: 'phone', label: 'Phone', key: 'ENABLE_PHONE_SIGNUP', on: 'true', fallback: false },
  { id: 'anonymous', label: 'Anonymous sign-ins', key: 'ENABLE_ANONYMOUS_USERS', on: 'true', fallback: false },
] as const

export interface MethodView {
  id: string
  label: string
  enabled: boolean
}

export function methodViews(env: Record<string, string>): MethodView[] {
  return AUTH_METHODS.map((m) => ({
    id: m.id,
    label: m.label,
    enabled: env[m.key] ? env[m.key] === m.on : m.fallback,
  }))
}

/** The one variable a switch writes, or null for a switch that does not exist. */
export function methodEnvEntry(id: string, enabled: boolean): Record<string, string> | null {
  const method = AUTH_METHODS.find((m) => m.id === id)
  if (!method) return null
  return { [method.key]: String(enabled === (method.on === 'true')) }
}

export const AUTH_PROVIDER_IDS = AUTH_PROVIDERS.map((p) => p.id)

export function providerKeys(id: string) {
  const name = id.toUpperCase()
  return {
    enabled: `GOTRUE_EXTERNAL_${name}_ENABLED`,
    clientId: `GOTRUE_EXTERNAL_${name}_CLIENT_ID`,
    secret: `GOTRUE_EXTERNAL_${name}_SECRET`,
    redirect: `GOTRUE_EXTERNAL_${name}_REDIRECT_URI`,
    url: `GOTRUE_EXTERNAL_${name}_URL`,
  }
}

/** The URL the account owner must register with the provider as the authorised redirect. */
export function callbackUrl(apiExternalUrl: string): string {
  return `${apiExternalUrl.replace(/\/+$/, '')}/auth/v1/callback`
}

export interface ProviderInput {
  provider: string
  enabled: boolean
  clientId?: string
  /** Omitted when the secret already on file should be kept. */
  secret?: string
  /** Tenant, realm or server address. Empty clears it; omitted keeps what is on file. */
  url?: string
}

/** Returns an error message, or null when the input can be applied. */
export function validateProviderInput(
  input: ProviderInput,
  state: { hasSecret: boolean; hasClientId: boolean; hasUrl?: boolean }
): string | null {
  const info = AUTH_PROVIDERS.find((p) => p.id === input.provider)
  if (!info) return `Unknown provider "${input.provider}"`
  if (!input.enabled) return null

  const clientId = input.clientId?.trim() ?? ''
  if (!clientId && !state.hasClientId) return 'A client ID is required to enable a provider'
  if (!input.secret && !state.hasSecret) return 'A client secret is required to enable a provider'
  const url = input.url?.trim() ?? ''
  if (info.url?.required && !url && (input.url !== undefined || !state.hasUrl)) {
    return `${info.url.label} is required for ${info.label}`
  }
  if (url && !/^https:\/\/[^/]+/.test(url)) return `${info.url?.label ?? 'The URL'} must start with https://`
  // These end up in a file read by `docker compose`: a newline would start a new variable, and
  // compose gives `$`, quotes, `#` and `\\` a meaning of their own.
  for (const value of [clientId, input.secret ?? '', url]) {
    if (/[\r\n]/.test(value)) return 'Values must be a single line'
    if (/[\s$'"`\\#]/.test(value)) return 'Values cannot contain spaces, quotes, $, # or \\'
  }
  return null
}

/**
 * The `.env` entries for one provider. `null` removes a line (see `mergeEnvFile`).
 *
 * Disabling keeps the client ID and secret: switching a provider off for a moment should not mean
 * pasting the credentials again.
 */
export function providerEnvEntries(
  input: ProviderInput,
  apiExternalUrl: string
): Record<string, string | null> {
  const keys = providerKeys(input.provider)
  const entries: Record<string, string | null> = {
    [keys.enabled]: input.enabled ? 'true' : 'false',
    [keys.redirect]: callbackUrl(apiExternalUrl),
  }
  if (input.clientId !== undefined && input.clientId.trim()) entries[keys.clientId] = input.clientId.trim()
  if (input.secret) entries[keys.secret] = input.secret
  if (input.url !== undefined && AUTH_PROVIDERS.some((p) => p.id === input.provider && p.url)) {
    entries[keys.url] = input.url.trim().replace(/\/+$/, '')
  }
  return entries
}

export interface ProviderView {
  id: string
  label: string
  consoleUrl: string
  enabled: boolean
  clientId: string
  /** Whether a secret is on file. The secret itself is never returned. */
  hasSecret: boolean
  callbackUrl: string
  /** Present when this provider takes an address. */
  url?: { label: string; placeholder: string; required: boolean; value: string }
  hint?: string
}

export function providerViews(env: Record<string, string>, apiExternalUrl: string): ProviderView[] {
  return AUTH_PROVIDERS.map((p) => {
    const keys = providerKeys(p.id)
    return {
      id: p.id,
      label: p.label,
      consoleUrl: p.consoleUrl,
      enabled: env[keys.enabled] === 'true',
      clientId: env[keys.clientId] ?? '',
      hasSecret: Boolean(env[keys.secret]),
      callbackUrl: callbackUrl(apiExternalUrl),
      ...(p.url ? { url: { ...p.url, value: env[keys.url] ?? '' } } : {}),
      ...(p.hint ? { hint: p.hint } : {}),
    }
  })
}

/**
 * Make the `auth` service of an existing project's compose pass every provider variable through.
 * Idempotent, and only adds lines that are missing, so a hand-edited value is never overwritten.
 *
 * Projects created before this feature have an `auth` block with the provider lines commented out;
 * without this the values would land in `.env` and never reach the container.
 */
export function ensureAuthProviderEnv(composeContent: string): string {
  const serviceMatch = composeContent.match(/^([ \t]*)auth:[ \t]*$/m)
  if (!serviceMatch) return composeContent

  const serviceIndent = serviceMatch[1]
  const blockStart = (serviceMatch.index ?? 0) + serviceMatch[0].length
  const rest = composeContent.slice(blockStart)
  const endMatch = rest.match(new RegExp(`\\n${serviceIndent}\\S|\\n\\S`))
  const blockEnd = endMatch?.index !== undefined ? blockStart + endMatch.index : composeContent.length
  const block = composeContent.slice(blockStart, blockEnd)

  const environmentMatch = block.match(/^([ \t]*)environment:[ \t]*$/m)
  if (!environmentMatch) return composeContent // not a GoTrue block we understand; leave it alone

  const additions: string[] = []
  for (const p of AUTH_PROVIDERS) {
    const keys = providerKeys(p.id)
    const lines: Array<[string, string]> = [
      [keys.enabled, '${' + keys.enabled + ':-false}'],
      [keys.clientId, '${' + keys.clientId + ':-}'],
      [keys.secret, '${' + keys.secret + ':-}'],
      [keys.redirect, '${' + keys.redirect + ':-}'],
    ]
    if (p.url) lines.push([keys.url, '${' + keys.url + ':-}'])
    for (const [key, value] of lines) {
      if (!new RegExp(`^[ \\t]*${key}:`, 'm').test(block)) additions.push(`${key}: ${value}`)
    }
  }
  if (additions.length === 0) return composeContent

  const keyIndent = `${environmentMatch[1]}  `
  const inserted = additions.map((line) => `\n${keyIndent}${line}`).join('')
  const at = blockStart + (environmentMatch.index ?? 0) + environmentMatch[0].length
  return `${composeContent.slice(0, at)}${inserted}${composeContent.slice(at)}`
}
