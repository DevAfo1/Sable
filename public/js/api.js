// Fetch wrapper and SSE reader for the Sable API.

export class ApiError extends Error {
  constructor(message, status = 0, data = {}) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.data = data || {}
  }
}

export async function api(path, { method = 'GET', body, signal } = {}) {
  const options = { method, credentials: 'same-origin', headers: { Accept: 'application/json' }, signal }
  if (body !== undefined) {
    options.headers['Content-Type'] = 'application/json'
    options.body = JSON.stringify(body)
  }
  let response
  try {
    response = await fetch(path, options)
  } catch (error) {
    if (error?.name === 'AbortError') throw error
    throw new ApiError('Could not reach the server. Check your connection and try again.', 0)
  }
  const text = await response.text()
  let data = null
  if (text) { try { data = JSON.parse(text) } catch { data = null } }
  if (!response.ok) {
    throw new ApiError(data?.error || `The request failed (${response.status}).`, response.status, data || {})
  }
  return data
}

/**
 * POST a message and consume the Server-Sent Events stream.
 * Handlers: onMeta, onDelta, onSkillStart, onSkillResult, onDone, signal.
 */
export async function streamChat(conversationId, payload, handlers = {}) {
  let response
  try {
    response = await fetch(`/api/conversations/${encodeURIComponent(conversationId)}/messages`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
      body: JSON.stringify(payload),
      signal: handlers.signal,
    })
  } catch (error) {
    if (error?.name === 'AbortError') throw error
    throw new ApiError('Could not reach the server. Check your connection and try again.', 0)
  }
  if (!response.ok) {
    const data = await response.json().catch(() => null)
    throw new ApiError(data?.error || `The request failed (${response.status}).`, response.status, data || {})
  }
  if (!response.body) throw new ApiError('Streaming is not supported in this browser.', 0)

  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''

  const dispatch = (raw) => {
    let event = 'message'
    let data = ''
    for (const line of raw.split('\n')) {
      if (line.startsWith('event:')) event = line.slice(6).trim()
      else if (line.startsWith('data:')) data += line.slice(5).trim()
    }
    if (!data) return
    let parsed
    try { parsed = JSON.parse(data) } catch { return }
    if (event === 'meta') handlers.onMeta?.(parsed)
    else if (event === 'delta') handlers.onDelta?.(parsed)
    else if (event === 'skill_start') handlers.onSkillStart?.(parsed)
    else if (event === 'skill_result') handlers.onSkillResult?.(parsed)
    else if (event === 'done') handlers.onDone?.(parsed)
  }

  while (true) {
    const { value, done } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    let index
    while ((index = buffer.indexOf('\n\n')) !== -1) {
      dispatch(buffer.slice(0, index))
      buffer = buffer.slice(index + 2)
    }
  }
  if (buffer.trim()) dispatch(buffer)
}
