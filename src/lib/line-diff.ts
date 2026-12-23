export interface DiffLine {
  kind: 'same' | 'removed' | 'added'
  text: string
}

/** Above this many table cells, the changed block is shown as removed then added. */
const MAX_CELLS = 4_000_000

/** Line-by-line difference from `before` to `after`. */
export function lineDiff(before: string, after: string): DiffLine[] {
  const a = before.split('\n')
  const b = after.split('\n')
  let start = 0
  while (start < a.length && start < b.length && a[start] === b[start]) start++
  let endA = a.length
  let endB = b.length
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--
    endB--
  }

  const same = (text: string): DiffLine => ({ kind: 'same', text })
  const removed = (text: string): DiffLine => ({ kind: 'removed', text })
  const added = (text: string): DiffLine => ({ kind: 'added', text })
  const out: DiffLine[] = a.slice(0, start).map(same)
  const midA = a.slice(start, endA)
  const midB = b.slice(start, endB)
  const width = midB.length + 1

  if ((midA.length + 1) * width > MAX_CELLS) {
    out.push(...midA.map(removed), ...midB.map(added))
  } else {
    // lcs[i * width + j]: longest common subsequence of midA[i..] and midB[j..].
    const lcs = new Uint32Array((midA.length + 1) * width)
    for (let i = midA.length - 1; i >= 0; i--) {
      for (let j = midB.length - 1; j >= 0; j--) {
        lcs[i * width + j] =
          midA[i] === midB[j]
            ? lcs[(i + 1) * width + j + 1] + 1
            : Math.max(lcs[(i + 1) * width + j], lcs[i * width + j + 1])
      }
    }
    let i = 0
    let j = 0
    while (i < midA.length && j < midB.length) {
      if (midA[i] === midB[j]) {
        out.push(same(midA[i++]))
        j++
      } else if (lcs[(i + 1) * width + j] >= lcs[i * width + j + 1]) out.push(removed(midA[i++]))
      else out.push(added(midB[j++]))
    }
    out.push(...midA.slice(i).map(removed), ...midB.slice(j).map(added))
  }
  out.push(...a.slice(endA).map(same))
  return out
}
