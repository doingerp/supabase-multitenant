/**
 * Repairs one mistake that smaller models make when Studio's assistant asks them for SQL.
 *
 * Studio's `execute_sql` tool requires `chartConfig.view`, "table" or "chart". Models such as
 * gpt-oss often send an empty `chartConfig`, and Studio then drops the whole answer with
 * AI_InvalidToolInputError. The field only decides how a result is shown, so it can be filled in.
 * Nothing else is: the SQL, and whether it writes, must be what the model said.
 */
export function repairToolArguments(name: unknown, args: unknown): string | null {
  if (name !== 'execute_sql' || typeof args !== 'string') return null
  let input: unknown
  try {
    input = JSON.parse(args)
  } catch {
    return null
  }
  if (typeof input !== 'object' || input === null || Array.isArray(input)) return null
  const chart = (input as { chartConfig?: unknown }).chartConfig
  const config = typeof chart === 'object' && chart !== null && !Array.isArray(chart) ? (chart as Record<string, unknown>) : {}
  if (config.view === 'table' || config.view === 'chart') return null
  const view = typeof config.xAxis === 'string' && typeof config.yAxis === 'string' ? 'chart' : 'table'
  return JSON.stringify({ ...input, chartConfig: { ...config, view } })
}

/** Repair every function call in a Responses API object. True when something changed. */
function repairCalls(value: unknown): boolean {
  if (typeof value !== 'object' || value === null) return false
  if (Array.isArray(value)) return value.map(repairCalls).some(Boolean)
  const node = value as Record<string, unknown>
  if (node.type === 'function_call') {
    const fixed = repairToolArguments(node.name, node.arguments)
    if (fixed === null) return false
    node.arguments = fixed
    return true
  }
  // An event holds the call in `item`, a finished answer in `response.output` or `output`.
  return [node.item, node.response, node.output].map(repairCalls).some(Boolean)
}

export function repairJson(text: string): string {
  if (!text.includes('execute_sql')) return text
  try {
    const value: unknown = JSON.parse(text)
    return repairCalls(value) ? JSON.stringify(value) : text
  } catch {
    return text
  }
}

/** The same for a stream of server-sent events. Each line is passed on as soon as it is complete. */
export function repairEventStream(): TransformStream<Uint8Array, Uint8Array> {
  const decoder = new TextDecoder()
  const encoder = new TextEncoder()
  let rest = ''
  const line = (text: string) => (text.startsWith('data:') ? `data: ${repairJson(text.slice(5).trim())}` : text)
  return new TransformStream({
    transform(chunk, controller) {
      const lines = (rest + decoder.decode(chunk, { stream: true })).split('\n')
      rest = lines.pop() as string
      if (lines.length) controller.enqueue(encoder.encode(lines.map((l) => `${line(l)}\n`).join('')))
    },
    flush(controller) {
      rest += decoder.decode()
      if (rest) controller.enqueue(encoder.encode(line(rest)))
    },
  })
}
