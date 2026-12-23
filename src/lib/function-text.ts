/** One text of all of a function's files, index.ts first, for comparing two versions. */
export function filesText(files: Record<string, string>): string {
  const entry = 'index.ts'
  const names = Object.keys(files).sort((a, b) => Number(b === entry) - Number(a === entry) || a.localeCompare(b))
  return names.length === 1 ? files[names[0]] : names.map((n) => `=== ${n} ===\n${files[n]}`).join('\n')
}
