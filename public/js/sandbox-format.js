// Shared limits and value formatting for the Sable Code sandbox worker.
// No DOM access, so this module also runs under Node in the test suite.

export const RUN_TIMEOUT_MS = 5000
export const MAX_OUTPUT_LINES = 400
export const MAX_OUTPUT_CHARS = 40_000
export const MAX_OUTPUT_LINE_CHARS = 4000

const MAX_DEPTH = 4
const MAX_ITEMS = 100
const MAX_STRING_CHARS = 2000

function clip(text) {
  return text.length > MAX_OUTPUT_LINE_CHARS
    ? `${text.slice(0, MAX_OUTPUT_LINE_CHARS)}… [${text.length.toLocaleString('en-US')} chars]`
    : text
}

function quote(text) {
  const clipped = text.length > MAX_STRING_CHARS
    ? `${text.slice(0, MAX_STRING_CHARS)}… [${text.length.toLocaleString('en-US')} chars]`
    : text
  return `'${clipped.replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\n/g, '\\n').replace(/\r/g, '\\r').replace(/\t/g, '\\t')}'`
}

function collect(iterable, depth, seen, pair) {
  const shown = []
  let count = 0
  try {
    for (const item of iterable) {
      if (count >= MAX_ITEMS) {
        shown.push('…')
        break
      }
      shown.push(pair ? pair(item) : formatValue(item, depth + 1, seen))
      count++
    }
  } catch (error) {
    shown.push(`[unprintable: ${describeError(error)}]`)
  }
  return shown.join(', ')
}

/**
 * Render any JavaScript value as short console-style text. `depth === 0` is a
 * top-level console argument (strings print bare); nested strings are quoted.
 */
export function formatValue(value, depth = 0, seen = new Set()) {
  const top = depth === 0
  if (value === null) return 'null'
  if (value === undefined) return 'undefined'
  const type = typeof value
  if (type === 'string') return top ? clip(value) : quote(value)
  if (type === 'number') return Object.is(value, -0) ? '-0' : String(value)
  if (type === 'bigint') return `${value}n`
  if (type === 'boolean') return String(value)
  if (type === 'symbol') return String(value)
  if (type === 'function') {
    let name = ''
    try { name = value.name } catch { /* ignore */ }
    return name ? `[Function: ${name}]` : '[Function (anonymous)]'
  }

  let tag = ''
  try { tag = Object.prototype.toString.call(value) } catch { return '[unprintable]' }
  if (tag === '[object Error]' || (typeof Error === 'function' && value instanceof Error)) return describeError(value)
  if (seen.has(value)) return '[Circular]'
  if (depth > MAX_DEPTH) {
    try {
      if (Array.isArray(value)) return `[Array(${value.length})]`
      const name = value.constructor?.name
      return name && name !== 'Object' ? `[${name}]` : '[Object]'
    } catch { return '[Object]' }
  }

  seen.add(value)
  try {
    if (Array.isArray(value)) {
      const shown = []
      let hidden = 0
      for (let i = 0; i < value.length; i++) {
        if (i >= MAX_ITEMS) { hidden = value.length - MAX_ITEMS; break }
        try {
          shown.push(i in value ? formatValue(value[i], depth + 1, seen) : '<empty>')
        } catch (error) {
          shown.push(`[Thrown: ${describeError(error)}]`)
        }
      }
      if (hidden) shown.push(`… ${hidden} more`)
      return `[ ${shown.join(', ')} ]`
    }
    if (tag === '[object Date]') {
      try {
        const time = value.getTime()
        return Number.isNaN(time) ? 'Invalid Date' : value.toISOString()
      } catch { return 'Invalid Date' }
    }
    if (tag === '[object RegExp]') return String(value)
    if (tag === '[object Map]') {
      return `Map(${value.size}) { ${collect(value.entries(), depth, seen, ([k, v]) => `${formatValue(k, depth + 1, seen)} => ${formatValue(v, depth + 1, seen)}`)} }`
    }
    if (tag === '[object Set]') {
      return `Set(${value.size}) { ${collect(value.values(), depth, seen)} }`
    }
    if (ArrayBuffer.isView(value) && tag !== '[object DataView]') {
      const name = value.constructor?.name || 'TypedArray'
      return `${name}(${value.length}) [ ${collect(value, depth, seen)} ]`
    }
    if (tag === '[object Promise]') return 'Promise { … }'
    if (tag === '[object Object]' || tag === '[object Arguments]') {
      let name = ''
      try {
        const ctorName = value.constructor?.name
        if (ctorName && ctorName !== 'Object') name = `${ctorName} `
      } catch { /* ignore */ }
      const keys = []
      try {
        for (const key in value) {
          if (Object.prototype.hasOwnProperty.call(value, key)) keys.push(key)
        }
      } catch { return '[unprintable]' }
      const shown = keys.slice(0, MAX_ITEMS).map((key) => {
        let rendered
        try {
          rendered = formatValue(value[key], depth + 1, seen)
        } catch (error) {
          rendered = `[Thrown: ${describeError(error)}]`
        }
        const label = /^[A-Za-z_$][\w$]*$/.test(key) ? key : quote(key)
        return `${label}: ${rendered}`
      })
      if (keys.length > MAX_ITEMS) shown.push(`… ${keys.length - MAX_ITEMS} more`)
      return `${name}{ ${shown.join(', ')} }`
    }
    return tag.slice(8, -1) || 'Object'
  } catch (error) {
    return `[unprintable: ${describeError(error)}]`
  } finally {
    seen.delete(value)
  }
}

/** One readable line for a thrown value or rejected promise reason. */
export function describeError(error) {
  try {
    const isError = error instanceof Error || Object.prototype.toString.call(error) === '[object Error]'
    if (isError) {
      const name = typeof error.name === 'string' && error.name ? error.name : 'Error'
      const message = typeof error.message === 'string' ? error.message : ''
      return clip(message ? `${name}: ${message}` : name)
    }
    return `Uncaught ${formatValue(error, 1, new Set())}`
  } catch {
    return 'Unknown error'
  }
}
