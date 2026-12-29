// Line-by-line diff for the Sable Code workbench. Pure functions with no DOM
// and no dependencies, so the same code runs in the browser and under Node in
// the test suite.

const MAX_DIFF_LINES = 2000
// Above this many cells (changed lines before × after) the changed region is
// shown as one removed block followed by one added block instead of aligning
// every line; it keeps the editor responsive on huge pastes.
const MAX_LCS_CELLS = 1_500_000

/** Split text into lines, normalising CRLF and ignoring one trailing newline. */
export function splitLines(text) {
  const norm = String(text ?? '').replace(/\r\n?/g, '\n')
  if (!norm) return []
  const lines = norm.split('\n')
  if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop()
  return lines
}

/**
 * Compare two texts line by line.
 * Returns { lines: [{ type: 'same' | 'add' | 'del', text }], added, removed,
 * unchanged, truncated, coarse }.
 */
export function diffLines(before, after, { maxLines = MAX_DIFF_LINES } = {}) {
  let a = splitLines(before)
  let b = splitLines(after)
  const truncated = a.length > maxLines || b.length > maxLines
  if (truncated) {
    a = a.slice(0, maxLines)
    b = b.slice(0, maxLines)
  }

  // Common prefix and suffix never need the expensive comparison.
  let start = 0
  while (start < a.length && start < b.length && a[start] === b[start]) start++
  let endA = a.length
  let endB = b.length
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--
    endB--
  }

  const midA = a.slice(start, endA)
  const midB = b.slice(start, endB)
  const lines = []
  for (let i = 0; i < start; i++) lines.push({ type: 'same', text: a[i] })

  let coarse = false
  if (midA.length && midB.length && midA.length * midB.length > MAX_LCS_CELLS) {
    coarse = true
    for (const text of midA) lines.push({ type: 'del', text })
    for (const text of midB) lines.push({ type: 'add', text })
  } else if (midA.length || midB.length) {
    const n = midA.length
    const m = midB.length
    const width = m + 1
    // dp[i][j] = length of the longest common subsequence of midA[i..] and midB[j..]
    const dp = new Uint32Array((n + 1) * width)
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        dp[i * width + j] = midA[i] === midB[j]
          ? dp[(i + 1) * width + j + 1] + 1
          : Math.max(dp[(i + 1) * width + j], dp[i * width + j + 1])
      }
    }
    let i = 0
    let j = 0
    while (i < n && j < m) {
      if (midA[i] === midB[j]) {
        lines.push({ type: 'same', text: midA[i] })
        i++
        j++
      } else if (dp[(i + 1) * width + j] >= dp[i * width + j + 1]) {
        lines.push({ type: 'del', text: midA[i] })
        i++
      } else {
        lines.push({ type: 'add', text: midB[j] })
        j++
      }
    }
    while (i < n) lines.push({ type: 'del', text: midA[i++] })
    while (j < m) lines.push({ type: 'add', text: midB[j++] })
  }
  for (let i = endA; i < a.length; i++) lines.push({ type: 'same', text: a[i] })

  let added = 0
  let removed = 0
  let unchanged = 0
  for (const line of lines) {
    if (line.type === 'add') added++
    else if (line.type === 'del') removed++
    else unchanged++
  }
  return { lines, added, removed, unchanged, truncated, coarse }
}

/**
 * Collapse long runs of unchanged lines so a diff panel shows only the changed
 * parts and `context` lines around each change. Hidden runs become
 * { type: 'gap', count }.
 */
export function collapseDiff(diff, { context = 3 } = {}) {
  const out = []
  const lines = diff.lines
  const isChange = (line) => line.type !== 'same'
  let i = 0
  while (i < lines.length) {
    if (isChange(lines[i])) {
      out.push(lines[i])
      i++
      continue
    }
    let j = i
    while (j < lines.length && !isChange(lines[j])) j++
    const run = j - i
    const afterChange = out.length > 0 && isChange(out[out.length - 1])
    const beforeChange = j < lines.length
    if (run <= context * 2 + 1 || (!afterChange && !beforeChange)) {
      for (let k = i; k < j; k++) out.push(lines[k])
    } else {
      const head = afterChange ? context : 0
      const tail = beforeChange ? context : 0
      for (let k = i; k < i + head; k++) out.push(lines[k])
      const hidden = run - head - tail
      if (hidden > 0) out.push({ type: 'gap', count: hidden })
      for (let k = j - tail; k < j; k++) out.push(lines[k])
    }
    i = j
  }
  return out
}
