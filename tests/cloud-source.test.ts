import { describe, expect, it } from 'vitest'

import { describeContent, parseCloudUrl, rewriteAddress, safeObjectPath } from '../src/lib/cloud-source'

const REF = 'abcdefghijklmnopqrst'
const HOST = 'aws-0-eu-central-1.pooler.supabase.com'
const url = (password = 'pw', host = `${HOST}:5432`, user = `postgres.${REF}`) => `postgresql://${user}:${password}@${host}/postgres`

describe('Cloud connection string', () => {
  it('reads the project and the password, encoded or not', () => {
    expect(parseCloudUrl(` ${url()} `)).toEqual({ source: { ref: REF, host: HOST, port: 5432, user: `postgres.${REF}`, password: 'pw', database: 'postgres' } })
    for (const [typed, real] of [['p%40ss', 'p@ss'], ['a@b:c/d', 'a@b:c/d'], ['100%', '100%']]) {
      expect(parseCloudUrl(url(typed))).toHaveProperty('source.password', real)
    }
  })

  it.each([
    '', 'https://example.com', url('pw', `${HOST}:6543`), url('pw', `db.${REF}.supabase.co:5432`), url('pw', 'localhost:5432'),
    url('pw', 'smbt-db:5432'), url('pw', 'x.pooler.supabase.com.evil.com:5432'), url('pw', `${HOST}:5432`, 'postgres'), url('[YOUR-PASSWORD]'), url(''),
  ])('refuses %j', (text) => expect(parseCloudUrl(text)).toHaveProperty('error'))
})

describe('the old address', () => {
  it('becomes the new one, and nothing else changes', () => {
    const sql = `'https://${REF}.supabase.co/functions/v1/x' "https://${REF}.functions.supabase.co/y" https://other.supabase.co x${REF}.supabase.co ${REF}.supabase.com`
    expect(rewriteAddress(sql, REF, 'https://new.example.com')).toEqual({
      count: 2,
      sql: `'https://new.example.com/functions/v1/x' "https://new.example.com/functions/v1/y" https://other.supabase.co x${REF}.supabase.co ${REF}.supabase.com`,
    })
  })
})

describe('what a project holds', () => {
  it('is said in words, and nothing for an empty project', () => {
    expect(describeContent({ tables: 0, functions: 0, users: 0, buckets: 0, jobs: 0 })).toBe('')
    expect(describeContent({ tables: 2, functions: 0, users: 1, buckets: 1, jobs: 3 })).toBe('2 tables, 1 user, 1 bucket, 3 scheduled jobs')
  })
})

describe('file paths', () => {
  it('stay inside the bucket', () => {
    expect(safeObjectPath('pics', 'a b/ü.png', 'v1')).toBe('pics/a b/ü.png/v1')
    expect(safeObjectPath('pics', 'a.png', null)).toBe('pics/a.png')
    for (const [b, n, v] of [['pics', '../x', null], ['pics', 'a//b', null], ['..', 'a', null], ['a/b', 'c', null], ['pics', 'a', '../../x'], ['pics', '/etc/x', null]] as const) {
      expect(safeObjectPath(b, n, v)).toBeNull()
    }
  })
})
