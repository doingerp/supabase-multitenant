import { spawn } from 'node:child_process'
import { promises as fs } from 'node:fs'
import path from 'node:path'

import { backupDirectory, createDatabaseBackup, dbContainerName, pruneBackups } from './backup'

/** Back up before migrations run, and check that the file can be read back. Returns a log line. */
export async function createVerifiedDeployBackup(project: { id: string; slug: string }): Promise<string> {
  const { fileName } = await createDatabaseBackup(project, { reason: 'deploy' })
  const file = await fs.open(path.join(backupDirectory(project.slug), fileName), 'r')
  try {
    const entries = await new Promise<number>((resolve, reject) => {
      const child = spawn('docker', ['exec', '-i', dbContainerName(project.slug), 'pg_restore', '-l'], {
        stdio: [file.fd, 'pipe', 'ignore'],
        timeout: 120_000,
      })
      let list = ''
      child.stdout?.on('data', (c) => (list += String(c)))
      child.on('error', reject)
      child.on('close', (code) => resolve(code === 0 ? list.split('\n').filter((l) => /^\d+;/.test(l)).length : 0))
    })
    if (!entries) throw new Error(`The backup ${fileName} of ${project.slug} could not be read back`)
    await pruneBackups(project.id)
    return `Backup taken and checked: ${fileName}`
  } finally {
    await file.close()
  }
}
