import { describe, expect, it } from 'vitest'

import { reachableShared } from '../src/lib/function-files'

const files = (o: Record<string, string>) => Object.entries(o).map(([name, content]) => ({ name, content }))
const names = (own: Record<string, string>, shared: Record<string, string>) =>
  reachableShared(files(own), files(shared)).map((f) => f.name)

describe('shared files a function reaches', () => {
  const shared = {
    '../_shared/a.ts': `export * from "./b.ts"`,
    '../_shared/b.ts': `import type { T } from './deep/c.ts'\nimport '../_other/o.ts'`,
    '../_shared/deep/c.ts': `import '../a.ts'`,
    '../_shared/unused.ts': `import './a.ts'`,
    '../_other/o.ts': '',
    '../_other/p.ts': '',
  }

  it('follows imports through shared code, circles included, and leaves the rest', () => {
    expect(names({ 'index.ts': `import { x } from "../_shared/a.ts"` }, shared)).toEqual([
      '../_shared/a.ts', '../_shared/b.ts', '../_shared/deep/c.ts', '../_other/o.ts',
    ])
    expect(names({ 'index.ts': `import './own.ts'`, 'own.ts': '' }, shared)).toEqual([])
  })

  it('starts from every own file, also in subfolders', () => {
    expect(names({ 'index.ts': '', 'lib/x.ts': `await import('../../_shared/deep/c.ts')` }, { ...shared, '../_shared/a.ts': '' }))
      .toEqual(['../_shared/a.ts', '../_shared/deep/c.ts'])
  })

  it('takes the whole folder when the path is a folder or has a variable', () => {
    const other = ['../_other/o.ts', '../_other/p.ts']
    expect(names({ 'index.ts': '', 'deno.json': `{"imports":{"o/":"../_other/"}}` }, shared)).toEqual(other)
    expect(names({ 'index.ts': 'await import(`../_other/${n}.ts`)' }, shared)).toEqual(other)
    expect(names({ 'index.ts': `new URL('../_other/o.ts?x=1', import.meta.url)` }, shared)).toEqual(['../_other/o.ts'])
  })
})
