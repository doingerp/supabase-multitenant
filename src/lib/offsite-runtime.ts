import { spawn } from 'node:child_process'
import { createReadStream, promises as fs } from 'node:fs'
import path from 'node:path'
import { PassThrough, type Readable } from 'node:stream'

import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3'
import { Upload } from '@aws-sdk/lib-storage'
import { getSignedUrl } from '@aws-sdk/s3-request-presigner'

import { TAR_XATTRS, importDatabaseBackup, importStorageBackup, parseBackupFileName } from '@/lib/backup'
import { prisma } from '@/lib/db'
import {
  type OffsiteConfig,
  type OffsiteFile,
  offsiteFilesToPrune,
  offsiteKey,
  parseOffsiteInput,
  parseOffsiteKey,
} from '@/lib/offsite'
import { getProjectVolumesPath } from '@/lib/paths'

/** Backup copies outside this server: storing the settings, sending the files and fetching them back. */

const SETTING = 'offsite:config'
const MAX_FETCH_BYTES = 200 * 1024 * 1024 * 1024

// The scheduler and the API routes are separate bundles, so the state lives on the process.
interface OffsiteState {
  running: boolean
  fetching: { fileName: string; done: boolean; error: string | null; project: string } | null
}
const holder = globalThis as unknown as { __offsite?: OffsiteState }
export const offsiteState: OffsiteState = (holder.__offsite ??= { running: false, fetching: null })

export async function readOffsiteConfig(): Promise<OffsiteConfig | null> {
  const row = await prisma.panelSettings.findUnique({ where: { key: SETTING } })
  return row ? (JSON.parse(row.value) as OffsiteConfig) : null
}

function client(config: OffsiteConfig): S3Client {
  return new S3Client({
    endpoint: config.endpoint,
    region: config.region,
    forcePathStyle: true,
    credentials: { accessKeyId: config.accessKeyId, secretAccessKey: config.secretAccessKey },
    // Several compatible services reject the newer checksum headers.
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
  })
}

/** One line for a person, without the request details an SDK error carries. */
export function offsiteError(error: unknown): string {
  const e = error as { name?: string; message?: string; code?: string; $metadata?: { httpStatusCode?: number } }
  const status = e?.$metadata?.httpStatusCode
  if (e?.name === 'NoSuchBucket') return 'The bucket does not exist'
  if (e?.name === 'InvalidAccessKeyId' || e?.name === 'SignatureDoesNotMatch') return 'The access key or the secret is wrong'
  if (status === 401 || status === 403) return 'Access denied: the key may not read, write and delete in this bucket'
  if (e?.code === 'ENOTFOUND') return 'The endpoint address does not exist'
  return (e?.message || e?.code || e?.name || 'Unknown error').split('\n')[0].slice(0, 300)
}

/** Write, list and delete one small file: the three rights the copies need. */
async function testAccess(config: OffsiteConfig): Promise<void> {
  const s3 = client(config)
  const Key = `${config.prefix}/connection-test`
  await s3.send(new PutObjectCommand({ Bucket: config.bucket, Key, Body: 'ok' }))
  await s3.send(new ListObjectsV2Command({ Bucket: config.bucket, Prefix: Key, MaxKeys: 1 }))
  await s3.send(new DeleteObjectCommand({ Bucket: config.bucket, Key }))
}

export async function saveOffsiteConfig(input: Record<string, unknown>): Promise<{ error: string } | { config: OffsiteConfig }> {
  const existing = await readOffsiteConfig()
  const parsed = parseOffsiteInput(input, existing)
  if ('error' in parsed) return parsed
  try {
    await testAccess(parsed.config)
  } catch (error) {
    return { error: `Not saved. ${offsiteError(error)}` }
  }
  const value = JSON.stringify(parsed.config)
  await prisma.panelSettings.upsert({ where: { key: SETTING }, update: { value }, create: { key: SETTING, value } })
  const moved = existing?.endpoint !== parsed.config.endpoint || existing.bucket !== parsed.config.bucket || existing.prefix !== parsed.config.prefix
  // In a new place nothing is copied yet, whatever the rows say about the old one.
  if (moved) await prisma.projectBackup.updateMany({ data: { offsiteAt: null, offsiteError: null } })
  return parsed
}

/** Stop copying. What is in the bucket stays there. */
export async function removeOffsiteConfig(): Promise<void> {
  await prisma.panelSettings.deleteMany({ where: { key: SETTING } })
}

export async function listOffsiteFiles(config: OffsiteConfig, slug?: string): Promise<OffsiteFile[]> {
  const s3 = client(config)
  const files: OffsiteFile[] = []
  let ContinuationToken: string | undefined
  do {
    const page = await s3.send(
      new ListObjectsV2Command({ Bucket: config.bucket, Prefix: `${config.prefix}/${slug ? `${slug}/` : ''}`, ContinuationToken })
    )
    for (const object of page.Contents ?? []) {
      const file = object.Key && parseOffsiteKey(config.prefix, object.Key, Number(object.Size ?? 0))
      if (file) files.push(file)
    }
    ContinuationToken = page.IsTruncated ? page.NextContinuationToken : undefined
  } while (ContinuationToken)
  return files
}

/** Send a stream of unknown length, and check that everything arrived. */
async function send(config: OffsiteConfig, Key: string, body: Readable, metadata?: Record<string, string>): Promise<void> {
  const s3 = client(config)
  let sent = 0
  const counted = new PassThrough()
  body.on('data', (chunk: Buffer) => (sent += chunk.length))
  body.on('error', (error) => counted.destroy(error))
  body.pipe(counted)
  const upload = new Upload({
    client: s3,
    params: { Bucket: config.bucket, Key, Body: counted, Metadata: metadata },
    partSize: 32 * 1024 * 1024,
    queueSize: 2,
  })
  await upload.done()
  const head = await s3.send(new HeadObjectCommand({ Bucket: config.bucket, Key }))
  if (Number(head.ContentLength) !== sent) throw new Error(`The stored file has ${head.ContentLength} bytes instead of ${sent}`)
}

/** `tar cz` of a folder as a stream that fails when tar fails, so half an archive is never kept. */
function tarStream(folder: string): Readable {
  const out = new PassThrough()
  const child = spawn('tar', ['cz', ...TAR_XATTRS, '-C', folder, '.'])
  let stderr = ''
  child.stderr.on('data', (chunk) => (stderr = (stderr + chunk).slice(-500)))
  child.stdout.pipe(out, { end: false })
  child.on('error', (error) => out.destroy(error))
  child.on('close', (code) => {
    // 1 is GNU tar's "a file changed while it was read", normal for a project in use.
    if (code === 0 || code === 1) out.end()
    else out.destroy(new Error(`tar failed: ${stderr.trim()}`))
  })
  out.on('close', () => child.kill())
  return out
}

async function exists(folder: string): Promise<boolean> {
  return fs.stat(folder).then((s) => s.isDirectory(), () => false)
}

interface CopyRow {
  id: string
  fileName: string
  filePath: string
  sha256: string | null
}

async function copyOut(config: OffsiteConfig, slug: string, backup: CopyRow): Promise<void> {
  const stamp = parseBackupFileName(backup.fileName)?.stamp
  if (!stamp) throw new Error(`Unexpected backup name ${backup.fileName}`)
  await fs.access(backup.filePath)

  const volumes = getProjectVolumesPath(slug)
  for (const kind of ['storage', 'functions'] as const) {
    const folder = path.join(volumes, kind)
    if (await exists(folder)) await send(config, offsiteKey(config.prefix, slug, kind, stamp), tarStream(folder))
  }
  // Last, so a copy that has its database is complete.
  await send(config, offsiteKey(config.prefix, slug, 'database', stamp), createReadStream(backup.filePath), {
    ...(backup.sha256 ? { sha256: backup.sha256 } : {}),
  })

  const s3 = client(config)
  for (const file of offsiteFilesToPrune(await listOffsiteFiles(config, slug), slug, config.keep)) {
    await s3.send(new DeleteObjectCommand({ Bucket: config.bucket, Key: file.key }))
  }
}

/** Send the newest backup of every project that is not outside yet. Safe to call at any time. */
export async function offsitePass(): Promise<void> {
  if (offsiteState.running) return
  offsiteState.running = true
  try {
    const config = await readOffsiteConfig()
    if (!config) return
    const projects = await prisma.project.findMany({ where: { branch: null }, select: { id: true, slug: true } })
    for (const project of projects) {
      const backup = await prisma.projectBackup.findFirst({
        where: { projectId: project.id, kind: 'database', status: 'completed', reason: null },
        orderBy: { createdAt: 'desc' },
      })
      if (!backup || backup.offsiteAt) continue
      let data: { offsiteAt?: Date; offsiteError: string | null }
      try {
        await copyOut(config, project.slug, backup)
        data = { offsiteAt: new Date(), offsiteError: null }
        console.log(`[offsite] ${project.slug}: ${backup.fileName} copied`)
      } catch (error) {
        data = { offsiteError: offsiteError(error) }
        console.error(`[offsite] ${project.slug} failed: ${data.offsiteError}`)
      }
      // updateMany: retention may have removed the row meanwhile.
      await prisma.projectBackup.updateMany({ where: { id: backup.id }, data })
    }
  } finally {
    offsiteState.running = false
  }
}

/** Load a copy into a project's own backups, from where the normal Restore applies. */
export async function fetchOffsiteFile(config: OffsiteConfig, key: string, project: { id: string; slug: string }): Promise<void> {
  const file = parseOffsiteKey(config.prefix, key)
  if (!file || file.kind === 'functions') throw new Error('This file cannot be loaded into a project')
  const object = await client(config).send(new GetObjectCommand({ Bucket: config.bucket, Key: key }))
  const body = object.Body?.transformToWebStream() as ReadableStream<Uint8Array> | undefined
  const options = { sha256: object.Metadata?.sha256, maxBytes: MAX_FETCH_BYTES }
  if (file.kind === 'database') await importDatabaseBackup(project, body ?? null, options)
  else await importStorageBackup(project, body ?? null, options)
}

/** A link that downloads one file straight from the bucket, for ten minutes. */
export async function offsiteDownloadUrl(config: OffsiteConfig, key: string): Promise<string | null> {
  const file = parseOffsiteKey(config.prefix, key)
  if (!file) return null
  return getSignedUrl(
    client(config),
    new GetObjectCommand({ Bucket: config.bucket, Key: key, ResponseContentDisposition: `attachment; filename="${file.fileName}"` }),
    { expiresIn: 600 }
  )
}
