import { describe, expect, it } from 'vitest'

import { EdgeFunctionError } from '../src/lib/edge-functions'
import { filesHash } from '../src/lib/function-files'
import { parseVersion, planVersions } from '../src/lib/function-versions'
import { lineDiff } from '../src/lib/line-diff'

const code = (source: string) => ({ 'index.ts': source })
const latest = (version: number, source: string) => ({ version, sha256: filesHash(code(source)) })
const panel = (source: string) => ({ files: code(source), origin: 'panel' as const })
const brief = (input: Parameters<typeof planVersions>[0]) =>
  planVersions(input).map((v) => [v.version, v.origin, v.files['index.ts']])

describe('planning function versions (spec 014 US1)', () => {
  it('starts at version 1 and counts up', () => {
    expect(brief({ latest: null, live: null, next: panel('a') })).toEqual([[1, 'panel', 'a']])
    expect(brief({ latest: latest(1, 'a'), live: code('a'), next: panel('b') })).toEqual([[2, 'panel', 'b']])
  })

  it('saves live code that was never recorded before replacing it', () => {
    expect(brief({ latest: null, live: code('old'), next: panel('new') })).toEqual([
      [1, 'existing', 'old'],
      [2, 'panel', 'new'],
    ])
    expect(brief({ latest: latest(4, 'a'), live: code('hand-edited'), next: panel('b') })).toEqual([
      [5, 'existing', 'hand-edited'],
      [6, 'panel', 'b'],
    ])
  })

  it('adds nothing when the live code is deployed again', () => {
    expect(brief({ latest: latest(2, 'a'), live: code('a'), next: panel('a') })).toEqual([])
  })

  it('records unrecorded code on delete, and nothing when it is already recorded', () => {
    expect(brief({ latest: null, live: code('old'), next: null })).toEqual([[1, 'existing', 'old']])
    expect(brief({ latest: latest(2, 'a'), live: code('a'), next: null })).toEqual([])
  })

  it('records bringing a deleted function back, even with the same code', () => {
    expect(brief({ latest: latest(2, 'a'), live: null, next: { files: code('a'), origin: 'restore' } })).toEqual([
      [3, 'restore', 'a'],
    ])
  })

  it('accepts only positive whole versions', () => {
    expect(parseVersion('12')).toBe(12)
    for (const bad of ['0', '-1', '1.5', '1e3', 'x', '', '9999999999']) {
      expect(() => parseVersion(bad)).toThrow(EdgeFunctionError)
    }
  })
})

describe('line diff', () => {
  const marks = (a: string, b: string) =>
    lineDiff(a, b).map((l) => ({ same: ' ', removed: '-', added: '+' })[l.kind] + l.text)

  it('shows changed lines in place', () => {
    expect(marks('a\nb\nc\nd', 'a\nx\nc\nd\ne')).toEqual([' a', '-b', '+x', ' c', ' d', '+e'])
    expect(marks('a\nb', 'a\nb')).toEqual([' a', ' b'])
  })

  it('always rebuilds both sides, including past the size limit', () => {
    const big = (tag: string) => Array.from({ length: 2500 }, (_, i) => `${tag}${i}`).join('\n')
    for (const [a, b] of [['a\na\nb', 'a\nb\nb\na'], ['', 'x\ny'], [big('p'), big('q')]]) {
      const diff = lineDiff(a, b)
      expect(diff.filter((l) => l.kind !== 'added').map((l) => l.text).join('\n')).toBe(a)
      expect(diff.filter((l) => l.kind !== 'removed').map((l) => l.text).join('\n')).toBe(b)
    }
  })
})
