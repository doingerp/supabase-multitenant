import { describe, expect, it } from 'vitest'

import { buildScript, cleanSqlError, jsonRowsQuery, sqlLiteral } from '../src/lib/tenant-sql'

describe('tenant SQL script', () => {
  it('quotes text so it cannot close the literal', () => {
    const text = `it's $q$ and $$ \\! id`
    const [, tag] = /^(\$q[0-9a-f]{16}\$)/.exec(sqlLiteral(text))!
    expect(sqlLiteral(text)).not.toBe(sqlLiteral(text))
    expect(text).not.toContain(tag)
  })

  it('asks for rows only from statements that have them', () => {
    expect(jsonRowsQuery('-- hi\n/* x */ select 1;')).toContain('json_agg')
    expect(jsonRowsQuery('with a as (select 1) select * from a')).toContain('json_agg')
    expect(jsonRowsQuery('delete from t returning id')).toMatch(/^with _r as/)
    expect(jsonRowsQuery('delete from t')).toBeNull()
    expect(jsonRowsQuery('create table t (id int)')).toBeNull()
  })

  it('opens a read-only transaction when asked', () => {
    expect(buildScript('select 1', { readOnly: true })).toMatch(/^begin read only;/)
    expect(buildScript('select 1')).toMatch(/^begin;/)
  })

  it('keeps the message and hint, not the wrapper', () => {
    const raw =
      'psql:<stdin>:12: ERROR:  relation "x" does not exist\nLINE 2: select * from x\n                      ^\nHINT:  Try y\nQUERY:  with\nselect 2\nCONTEXT:  PL/pgSQL function inline_code_block line 4 at EXECUTE\n'
    expect(cleanSqlError(raw)).toBe('ERROR:  relation "x" does not exist\nHINT:  Try y')
  })
})
