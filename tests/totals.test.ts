import { expect, test } from 'claude-code/testing'

const answer = (tokens: number) => ({
  input_tokens: 1, output_tokens: tokens, cache_read_input_tokens: 10, cache_creation_input_tokens: 2, model: 'claude-opus-5-6',
})

// Stands for the engine beneath the mod: a store in memory, one session id, and
// a model whose every answer has `tokens` output tokens.
const engine = (on: any, store: Map<string, any>, id: string, tokens = 5) => {
  let now = 1_000_000
  on('store.get', (_: any, e: any) => ({ value: store.get(e.key) }))
  on('store.set', async (_: any, e: any) => {
    // the first writes are the slowest: parallel saves would land out of order
    await new Promise<void>(r => { let k = Math.max(0, 40 - store.size - writes++); const f = (): any => (k-- > 0 ? Promise.resolve().then(f) : r()); f() })
    store.set(e.key, JSON.parse(JSON.stringify(e.value)))
    return { value: undefined }
  })
  let writes = 0
  on('store.delete', (_: any, e: any) => { store.delete(e.key); return { value: undefined } })
  on('store.keys', () => ({ value: [...store.keys()] }))
  on('session.id', () => ({ value: id }))
  on('clock.now', () => ({ value: now++ }))
  on('clock.every', () => ({ value: undefined }))
  on('command.register', () => ({ value: { command: 'meter' } }))
  on('process.run', () => ({ value: { exitCode: 1, stdout: '', stderr: '' } }))
  on('session.start', (_: any, e: any) => ({ cwd: e.cwd }))
  on('turn.step', async function* (_: any, e: any) {
    return { turnId: e.turnId, index: e.index, answer: 'ok', toolUses: [], stopReason: 'end_turn', usage: answer(tokens) }
  })
}
const step = async ($: any, index: number, agentId?: string) => {
  const s = $.turn.step({ turnId: agentId ?? 'main', index, model: 'claude-opus-5-6', messageCount: 1, ...(agentId ? { agentId } : {}) })
  for await (const _ of s) { /* the answer is in the result */ }
}
const start = ($: any) => $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

test('the main agent, subagents and workflow agents are all counted', async ($, on) => {
  const store = new Map<string, any>()
  engine(on, store, 's1')
  await start($)
  await step($, 0)
  await Promise.all(Array.from({ length: 12 }, (_, k) => step($, 0, `agent-${k}`)))
  const t = store.get('total:s1')
  expect(t.steps).toBe(13)
  expect(t.output).toBe(65)
  expect(t.cacheRead).toBe(130)
})

test('a resumed session goes on from what an earlier version stored', async ($, on) => {
  const old = { steps: 7, input: 7, output: 70, cacheRead: 700, cacheWrite: 14, hist: [1], lastAt: 5, goals: 1, ttl: '1h', at: 5 }
  const store = new Map<string, any>([['totals', { s2: old, other: old }]])
  engine(on, store, 's2')
  await start($)
  await step($, 0, 'agent-1')
  expect(store.get('total:s2').steps).toBe(8)
  expect(store.get('total:s2').output).toBe(75)
  expect(store.get('totals').other.steps).toBe(7)
})

test('only the sessions unused the longest are dropped, past 500', async ($, on) => {
  const store = new Map<string, any>(Array.from({ length: 503 }, (_, k) => [`total:x${k}`, { steps: 1, at: k === 0 ? 9999 : k }]))
  store.set('theme', '')
  engine(on, store, 's3')
  await start($)
  for (let k = 0; k < 3000 && store.size > 501; k++) await Promise.resolve()
  expect([...store.keys()].filter(k => k.startsWith('total:')).length).toBe(500)
  expect(store.has('total:x0')).toBe(true)
  expect(store.has('total:x1')).toBe(false)
  expect(store.has('theme')).toBe(true)
})
