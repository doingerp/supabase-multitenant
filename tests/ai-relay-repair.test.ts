import { describe, expect, it } from 'vitest'

import { repairEventStream, repairJson, repairToolArguments } from '../src/lib/ai-relay-repair'

const SQL = { label: 'x', sql: 'create table "é" ();', isWriteQuery: true }
const args = (chartConfig?: unknown) => JSON.stringify({ ...SQL, chartConfig })
const event = (a: string, name = 'execute_sql') =>
  JSON.stringify({ type: 'response.output_item.done', item: { type: 'function_call', name, arguments: a } })

async function stream(text: string, size: number): Promise<string> {
  const bytes = new TextEncoder().encode(text)
  const source = new ReadableStream<Uint8Array>({
    start(c) {
      for (let i = 0; i < bytes.length; i += size) c.enqueue(bytes.slice(i, i + size))
      c.close()
    },
  })
  return new Response(source.pipeThrough(repairEventStream())).text()
}

describe('completing the SQL tool input of smaller models', () => {
  it('fills in only the missing view', () => {
    for (const bad of [{}, undefined, null, { view: 'bar' }]) {
      expect(JSON.parse(repairToolArguments('execute_sql', args(bad)) as string)).toEqual({ ...SQL, chartConfig: { view: 'table' } })
    }
    expect(JSON.parse(repairToolArguments('execute_sql', args({ xAxis: 'a', yAxis: 'b' })) as string).chartConfig.view).toBe('chart')
  })

  it('leaves good input, other tools and broken JSON alone', () => {
    expect(repairToolArguments('execute_sql', args({ view: 'chart' }))).toBeNull()
    expect(repairToolArguments('deploy_edge_function', '{}')).toBeNull()
    expect(repairToolArguments('execute_sql', '{"sql":')).toBeNull()
    expect(repairJson(event('{}', 'other'))).toBe(event('{}', 'other'))
  })

  it('works in a stream cut at any place, and in a finished answer', async () => {
    const other = 'event: response.output_text.delta\ndata: {"delta": "é"}\n\n'
    const text = `${other}data: ${event(args({}))}\n\ndata: [DONE]\n\n`
    const want = `${other}data: ${event(args({ view: 'table' }))}\n\ndata: [DONE]\n\n`
    for (const size of [1, 7, 10_000]) expect(await stream(text, size)).toBe(want)
    const done = { response: { output: [{ type: 'message' }, { type: 'function_call', name: 'execute_sql', arguments: args({}) }] } }
    expect(JSON.parse(JSON.parse(repairJson(JSON.stringify(done))).response.output[1].arguments).chartConfig).toEqual({ view: 'table' })
  })
})
