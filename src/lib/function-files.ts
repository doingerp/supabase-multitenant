import { createHash } from 'node:crypto'

import { EdgeFunctionError } from './edge-function-error'

/**
 * The files of one edge function (spec 014).
 *
 * Names are relative to the function's folder, as in a repository: `index.ts`, `lib/x.ts`, and
 * `../_shared/cors.ts` for code beside it. Two things differ on disk, both because of how the
 * self-hosted runtime works:
 *
 *  - A function that uses `../` files keeps its own copy of them under `_src/`, laid out as in the
 *    repository, behind a one-line index.ts. Restoring one function therefore restores the shared
 *    code it was deployed with and cannot change another function.
 *  - The runtime reads one import map for all functions and ignores a function's own deno.json. The
 *    function's imports are added to that map under a scope that applies to its folder only.
 */
export type FunctionFiles = Record<string, string>

export const ENTRY = 'index.ts'
const PRIVATE = '_src'

export const MAX_FILE_BYTES = 512 * 1024
export const MAX_TOTAL_BYTES = 5 * 1024 * 1024
export const MAX_FILES = 200

const SEGMENT = /^[A-Za-z0-9_@+()[\]-][A-Za-z0-9_.@+()[\] -]*$/

function normalizeName(raw: string): string {
  const name = raw.replace(/^(\.\/)+/, '')
  const parts = name.split('/')
  const inner = parts[0] === '..' ? parts.slice(1) : parts
  const valid =
    name.length <= 200 &&
    // A file beside the function is always inside a folder there: `../_shared/x.ts`.
    (parts[0] !== '..' || inner.length >= 2) &&
    inner.every((p) => SEGMENT.test(p)) &&
    parts[0] !== PRIVATE
  if (!valid) throw new EdgeFunctionError(`File name "${raw.slice(0, 200)}" is not allowed`)
  return name
}

/** Check a set of files and return it with clean names. */
export function normalizeFiles(files: { name: string; content: string }[]): FunctionFiles {
  if (files.length > MAX_FILES) throw new EdgeFunctionError(`A function can have at most ${MAX_FILES} files`)
  const out: FunctionFiles = {}
  let total = 0
  for (const { name: raw, content } of files) {
    const name = normalizeName(raw)
    if (Object.hasOwn(out, name)) throw new EdgeFunctionError(`File "${name}" appears twice`)
    // Postgres text cannot hold NUL, and it never appears in source.
    if (typeof content !== 'string' || content.includes('\0')) {
      throw new EdgeFunctionError(`"${name}" is not a text file`)
    }
    const size = Buffer.byteLength(content, 'utf8')
    if (size > MAX_FILE_BYTES) throw new EdgeFunctionError(`"${name}" is larger than ${MAX_FILE_BYTES / 1024} KiB`)
    total += size
    out[name] = content
  }
  if (total > MAX_TOTAL_BYTES) {
    throw new EdgeFunctionError(`The function's files are larger than ${MAX_TOTAL_BYTES / 1024 / 1024} MiB in total`)
  }
  if (!out[ENTRY]?.trim()) throw new EdgeFunctionError(`A function needs a non-empty ${ENTRY}`)
  return out
}

export function filesSize(files: FunctionFiles): number {
  return Object.values(files).reduce((sum, c) => sum + Buffer.byteLength(c, 'utf8'), 0)
}

export function filesHash(files: FunctionFiles): string {
  const names = Object.keys(files).sort()
  const text = names.length === 1 ? files[names[0]] : JSON.stringify(names.map((n) => [n, files[n]]))
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

/** Where each file goes inside the function's folder on disk. */
export function diskLayout(fn: string, files: FunctionFiles): FunctionFiles {
  if (!Object.keys(files).some((n) => n.startsWith('../'))) return files
  const out: FunctionFiles = { [ENTRY]: `import './${PRIVATE}/${fn}/${ENTRY}'\n` }
  for (const [name, content] of Object.entries(files)) out[diskPath(fn, name)] = content
  return out
}

function diskPath(fn: string, name: string): string {
  return name.startsWith('../') ? `${PRIVATE}/${name.slice(3)}` : `${PRIVATE}/${fn}/${name}`
}

/** The inverse of `diskLayout`. */
export function fromDiskLayout(fn: string, disk: FunctionFiles): FunctionFiles {
  if (!Object.hasOwn(disk, `${PRIVATE}/${fn}/${ENTRY}`)) return disk
  const out: FunctionFiles = {}
  for (const [path, content] of Object.entries(disk)) {
    if (path.startsWith(`${PRIVATE}/${fn}/`)) out[path.slice(PRIVATE.length + fn.length + 2)] = content
    else if (path.startsWith(`${PRIVATE}/`)) out[`../${path.slice(PRIVATE.length + 1)}`] = content
  }
  return out
}

/** Parse JSON that may have comments and trailing commas (deno.jsonc). */
export function parseJsonc(text: string): Record<string, unknown> {
  const plain = text
    .replace(/("(?:\\.|[^"\\])*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (_, string) => string ?? '')
    .replace(/("(?:\\.|[^"\\])*")|,(?=\s*[}\]])/g, (_, string) => string ?? '')
  const value: unknown = JSON.parse(plain)
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error('not an object')
  return value as Record<string, unknown>
}

/** Join a relative address onto a folder; null when it leaves the root. */
function resolveIn(folder: string, address: string): string | null {
  const out: string[] = folder ? folder.split('/') : []
  for (const part of address.split('/')) {
    if (part === '.') continue
    if (part === '..') {
      if (out.pop() === undefined) return null
    } else out.push(part)
  }
  return out.join('/')
}

/**
 * The shared files a function reaches from its own files, named `../_shared/x.ts` like the input.
 *
 * Every quoted relative path counts, not only import statements, so `new URL('./x', import.meta.url)`
 * and import map entries are followed too. A path that is a folder, or is built from a variable,
 * brings in that whole folder: too many files is harmless, a missing one breaks the function.
 */
export function reachableShared<T extends { name: string; content: string }>(own: T[], shared: T[]): T[] {
  // Seen from the folder that holds all functions; `.` stands for the function's own folder.
  const at = (name: string) => (name.startsWith('../') ? name.slice(3) : `./${name}`)
  const byPath = new Map(shared.map((f) => [at(f.name), f]))
  const used = new Set<T>()
  const queue = [...own]
  for (let file = queue.pop(); file; file = queue.pop()) {
    const folder = file.name.startsWith('../') ? at(file.name).split('/').slice(0, -1) : ['.', ...file.name.split('/').slice(0, -1)]
    for (const [, quoted] of file.content.matchAll(/["'`](\.\.?\/[^"'`\n]*)/g)) {
      const variable = quoted.indexOf('${')
      const text = variable < 0 ? quoted : quoted.slice(0, quoted.lastIndexOf('/', variable) + 1)
      const parts = [...folder]
      for (const part of text.replace(/[?#].*$/, '').split('/')) {
        if (part === '..') parts.pop()
        else if (part !== '.' && part !== '') parts.push(part)
      }
      const target = parts.join('/')
      const exact = byPath.get(target)
      const found = exact ? [exact] : shared.filter((f) => target === '' || at(f.name).startsWith(`${target}/`))
      for (const f of found) {
        if (used.has(f)) continue
        used.add(f)
        queue.push(f)
      }
    }
  }
  return shared.filter((f) => used.has(f))
}

/**
 * The function's own imports, with relative addresses pointing at the files on disk, seen from the
 * folder that holds all functions. Null when it has none.
 */
export function importScope(fn: string, files: FunctionFiles): Record<string, string> | null {
  const read = (name: string) => {
    try {
      return parseJsonc(files[name])
    } catch {
      throw new EdgeFunctionError(`${fn}/${name} is not valid JSON`)
    }
  }
  let source = ['deno.json', 'deno.jsonc', 'import_map.json'].find((n) => Object.hasOwn(files, n))
  if (!source) return null
  let config = read(source)
  if (typeof config.importMap === 'string') {
    const target = config.importMap.replace(/^\.\//, '')
    if (!Object.hasOwn(files, target)) throw new EdgeFunctionError(`${fn}/${source} names a missing import map: ${target}`)
    source = target
    config = read(target)
  }
  const imports = config.imports
  if (typeof imports !== 'object' || imports === null) return null

  const shared = Object.keys(files).some((n) => n.startsWith('../'))
  // Folder of the file that declares the imports, as laid out on disk.
  const declared = source.startsWith('../') ? source.slice(3) : `${fn}/${source}`
  const folder = declared.split('/').slice(0, -1).join('/')
  const out: Record<string, string> = {}
  for (const [key, address] of Object.entries(imports)) {
    if (typeof address !== 'string') continue
    if (!/^\.\.?\//.test(address)) {
      out[key] = address
      continue
    }
    const target = resolveIn(folder, address)
    const inside = target !== null && (target.startsWith(`${fn}/`) || target === fn)
    if (target === null || (!inside && !shared)) {
      throw new EdgeFunctionError(`${fn}/${source}: "${key}" points outside the function's files`)
    }
    out[key] = shared ? `./${fn}/${PRIVATE}/${target}` : `./${target}`
  }
  return Object.keys(out).length ? out : null
}
