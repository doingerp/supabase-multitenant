import { describe, expect, it } from 'vitest'

import { backupFileName } from '../src/lib/backup'
import { type OffsiteConfig, offsiteFilesToPrune, offsiteKey, parseOffsiteInput, parseOffsiteKey } from '../src/lib/offsite'

const input = { endpoint: 'https://s3.example.com/', bucket: 'my-backups', accessKeyId: 'id', secretAccessKey: 'secret' }
const config = (over = {}, existing: OffsiteConfig | null = null) => parseOffsiteInput({ ...input, ...over }, existing)

describe('off-server backup settings', () => {
  it('fills in the defaults', () => {
    expect(config()).toEqual({
      config: { endpoint: 'https://s3.example.com', region: 'auto', bucket: 'my-backups', prefix: 'supabase-backups', accessKeyId: 'id', secretAccessKey: 'secret', keep: 30 },
    })
  })

  it.each([
    { endpoint: 'http://s3.example.com' }, { endpoint: 's3.example.com' }, { endpoint: 'https://s3.example.com/my-backups' },
    { bucket: 'My Bucket' }, { bucket: '' }, { prefix: '../x' }, { prefix: 'a//b' }, { accessKeyId: '' }, { secretAccessKey: '' },
    { keep: 0 }, { keep: 'many' }, { region: 'a b' },
  ])('refuses %j', (over) => expect(config(over)).toHaveProperty('error'))

  it('keeps a saved secret only for the same service and key', () => {
    const saved = (config() as { config: OffsiteConfig }).config
    expect(config({ secretAccessKey: '' }, saved)).toHaveProperty('config.secretAccessKey', 'secret')
    expect(config({ secretAccessKey: '', endpoint: 'https://evil.example.com' }, saved)).toHaveProperty('error')
    expect(config({ secretAccessKey: '', accessKeyId: 'other' }, saved)).toHaveProperty('error')
  })
})

describe('off-server backup files', () => {
  it('uses the names of the local backups', () => {
    const at = new Date('2026-12-25T20:17:00Z')
    expect(offsiteKey('p/q', 'ava-1', 'database', '20261225T201700Z')).toBe(`p/q/ava-1/${backupFileName('ava-1', 'database', at)}`)
    expect(parseOffsiteKey('p/q', 'p/q/ava-1/ava-1_storage_20261225T201700Z.tar.gz', 5)).toMatchObject({ slug: 'ava-1', kind: 'storage', sizeBytes: 5 })
  })

  it.each(['p/connection-test', 'other/ava/ava_database_20261225T201700Z.dump', 'p/ava/bob_database_20261225T201700Z.dump', 'p/ava/ava_database_20261225T201700Z.tar.gz', 'p/ava/notes.txt'])(
    'does not know %s', (key) => expect(parseOffsiteKey('p', key)).toBeNull())

  it('prunes whole old copies of one project, and counts only complete ones', () => {
    const file = (slug: string, kind: 'database' | 'storage', day: number) => parseOffsiteKey('p', offsiteKey('p', slug, kind, `202612${day}T000000Z`))!
    const files = [10, 11, 12].flatMap((day) => [file('a', 'database', day), file('a', 'storage', day)])
    files.push(file('a', 'storage', 13), file('b', 'database', 10)) // 13: the database never arrived
    expect(offsiteFilesToPrune(files, 'a', 2).map((f) => f.fileName)).toEqual(['a_database_20261210T000000Z.dump', 'a_storage_20261210T000000Z.tar.gz'])
    expect(offsiteFilesToPrune(files, 'a', 3)).toEqual([])
    expect(offsiteFilesToPrune(files, 'b', 1)).toEqual([])
  })
})
