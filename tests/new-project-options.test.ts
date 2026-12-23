import { describe, expect, it } from 'vitest'
import {
  DEFAULT_API_SCHEMAS,
  DISABLED_API_SCHEMA,
  SECURITY_PENDING_KEY,
  databasePasswordError,
  pendingSecuritySql,
  securityEnv,
} from '@/lib/new-project-options'

describe('database password', () => {
  it('accepts a long password made of URL-safe characters', () => {
    expect(databasePasswordError('Abc123._~-xyz')).toBeNull()
  })

  it.each(['short', 'has space in it', 'with@at-sign-1234', 'dollar$sign-1234', 'line\nbreak-123456'])(
    'refuses %j',
    (password) => {
      expect(databasePasswordError(password)).not.toBeNull()
    }
  )
})

describe('security settings', () => {
  it('opens new tables to the API with the defaults, whatever the template does', () => {
    const env = securityEnv()
    expect(env.PGRST_DB_SCHEMAS).toBe(DEFAULT_API_SCHEMAS)
    const sql = pendingSecuritySql(env)
    expect(sql).toContain('for role postgres in schema public grant all on tables to anon, authenticated, service_role')
    expect(sql).not.toMatch(/revoke|event trigger/)
  })

  it('exposes nothing when the Data API is off', () => {
    const env = securityEnv({ dataApi: false })
    expect(env.PGRST_DB_SCHEMAS).toBe(DISABLED_API_SCHEMA)
    expect(pendingSecuritySql(env)).toContain(`create schema if not exists ${DISABLED_API_SCHEMA}`)
  })

  it('revokes default grants when new tables are not exposed', () => {
    const sql = pendingSecuritySql(securityEnv({ exposeNewTables: false }))
    expect(sql).toContain('for role postgres in schema public revoke all on tables from anon, authenticated')
    expect(sql).not.toMatch(/ grant |event trigger/)
  })

  it('installs the RLS trigger when asked', () => {
    const sql = pendingSecuritySql(securityEnv({ autoRls: true }))
    expect(sql).toContain('create event trigger ensure_rls')
    expect(sql).toContain('enable row level security')
  })

  it('does nothing once applied', () => {
    expect(pendingSecuritySql({ ...securityEnv({ autoRls: true }), [SECURITY_PENDING_KEY]: 'false' })).toBe('')
  })
})
