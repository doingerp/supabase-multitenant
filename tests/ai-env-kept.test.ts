import { beforeEach, describe, expect, it, vi } from 'vitest'

const rows = vi.hoisted(() => ({ list: [] as { key: string; value: string }[] }))
vi.mock('../src/lib/db', () => ({ prisma: { panelSettings: { findMany: async () => rows.list } } }))

import { savedAiEnv } from '../src/lib/ai-settings'

const save = (o: Record<string, string>) => (rows.list = Object.entries(o).map(([k, value]) => ({ key: `ai:p1:${k}`, value })))

describe('the AI variables that win over the Configure page', () => {
  beforeEach(() => {
    process.env.AUTH_URL = 'https://panel.example.com'
    rows.list = []
  })

  it('is null without a saved provider', async () => {
    expect(await savedAiEnv('p1')).toBeNull()
    save({ provider: 'openai', model: 'gpt-x', token: 't' })
    expect(await savedAiEnv('p1')).toBeNull()
  })

  it('gives OpenAI its own key, and another provider only the panel address and token', async () => {
    save({ provider: 'openai', api_key: 'real-key', model: 'gpt-x', token: 't' })
    expect((await savedAiEnv('p1'))?.OPENAI_API_KEY).toBe('real-key')
    save({ provider: 'deepseek', api_key: 'real-key', base_url: 'https://ai.example.com/v1', model: 'm', token: 'tok' })
    const env = await savedAiEnv('p1')
    expect(env?.OPENAI_API_KEY).toBeTruthy()
    expect(JSON.stringify(env)).not.toContain('real-key')
    expect(env?.OPENAI_BASE_URL).toContain('https://panel.example.com/')
  })
})
