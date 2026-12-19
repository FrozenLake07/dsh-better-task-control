// Real DSH AgentLoop, projection service and in-process descendants. The local
// adapter emits synthetic usage chunks and the only tool increments a counter.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const { join } = require('node:path')
const { tmpdir } = require('node:os')
const { createRequire } = require('node:module')
const { setImmediate: tick } = require('node:timers/promises')

const scratch = fs.mkdtempSync(join(tmpdir(), 'dsh-offline-usage-'))
process.env.DSH_HOME = scratch
const file = process.env.BETTER_TASK_CONTROL_MEMORY_FILE = join(scratch, 'memory.json')
process.once('exit', () => {
  if (fs.existsSync(file)) fs.unlinkSync(file)
  fs.rmdirSync(scratch)
})
const load = createRequire(join(process.env.DSH_INSTALL_DIR, 'package.json'))
const dsh = name => load('@deepseek-ai/dsh-' + name)
const { Context } = load('@deepseek-ai/cordis')
const { SessionDataService, ArraySessionData } = dsh('session-data')
const { checkSessionLog } = dsh('session')
const { LlmAdapter, createUserMessage } = dsh('llm')
const { CleanupMemory, MEMORY_SOURCE } = require('../memory.js')

class InMemory extends SessionDataService {
  async createData(header) {
    return new ArraySessionData(checkSessionLog(header.id, header, [], 0, 'snapshot'), this)
  }
}

const runs = new Map()
const errors = []
const sample = (inputTokens, outputTokens, cacheReadTokens = 0, cacheWriteTokens = 0, reasoningTokens = 0) =>
  ({ inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens, reasoningTokens,
    totalTokens: inputTokens + outputTokens + cacheReadTokens + cacheWriteTokens })
function scenario(id, plans) {
  const run = { id, plans, requests: [], events: [], tools: 0 }
  runs.set(id, run)
  return run
}
const held = usage => ({ usage, entered: Promise.withResolvers(), go: Promise.withResolvers() })
class Offline extends LlmAdapter {
  async *stream({ sessionId, messages, signal }) {
    const run = runs.get(sessionId)
    const i = run.requests.push(messages) - 1
    const plan = run.plans[i]
    assert(plan, 'unexpected call ' + sessionId + ' #' + i)
    if (plan.entered) {
      plan.entered.resolve()
      await plan.go.promise
      signal.throwIfAborted()
    }
    const block = plan.tool
      ? { type: 'tool-call', name: 'count_only', id: 'count-' + i, arguments: '{}' }
      : { type: 'text', text: 'sample response' }
    yield { type: 'block-start', blockType: block.type, index: 0 }
    if (plan.usage) yield { type: 'usage', usage: sample(1, 0) }
    yield plan.tool
      ? { type: 'tool-call-delta', index: 0, id: block.id, name: block.name, argumentsDelta: '{}' }
      : { type: 'text-delta', index: 0, text: block.text }
    yield { type: 'block-end', index: 0, block }
    if (plan.usage) yield { type: 'usage', usage: plan.usage }
    yield { type: 'finish', reason: { kind: plan.tool ? 'tool-calls' : 'stop' } }
  }
}

const ctx = new Context()
const signal = new AbortController().signal
const owner = { principal: { kind: 'owner' } }
const text = () => [{ type: 'text', text: 'offline request' }]
let handler
const rpc = (id, action, payload = {}) => handler(action, { sessionId: id, ...payload }, signal, owner)
async function request(id, action, payload) {
  const result = await rpc(id, action, payload)
  assert(result.ok, JSON.stringify(result))
  return result.value
}
const view = run => request(run.id, 'observe')
const projection = run => ctx.sessionProjections.getProjections(run.agent.session, ['localTaskUsage']).values.localTaskUsage
const follow = run => run.agent.followup(createUserMessage({ content: text(), source: { kind: 'user' } }))
async function start(id, plans) {
  const run = scenario(id, plans)
  run.agent = (await ctx.agents.create({ sessionId: id, agentOptions: { provider: 'local', model: 'sample' } })).agent
  follow(run)
  await plans[0].entered?.promise
  return run
}
async function spawn(parent, id, usage) {
  const run = scenario(id, [held(usage)])
  run.activation = await ctx.subagents.startActivation({ provider: 'spawn', parent: parent.agent, childId: id,
    name: id, maxDepth: 3, label: id, delivery: 'caller', prompt: text(), signal })
  run.agent = ctx.agents.get(id)
  await run.plans[0].entered.promise
  return run
}
async function settle(run, index = 0) {
  run.plans[index].go?.resolve()
  if (run.activation) await run.activation.result
  else await run.agent.whenIdle()
  assert.deepEqual(errors, [])
  assert.equal(run.events.findLast(e => e.type === 'turn/end')?.data.reason.kind, 'completed')
}
const assistant = run => run.events.filter(e => e.type === 'assistant/message')

async function main() {
  ctx.provide('webServer', {})
  ctx.provide('workingDirectory', { ensure: async () => scratch, set: async () => {} })
  ctx.provide('connection', { rpc: { handle(channel, fn) {
    assert.equal(channel, '/local-task-controls')
    handler = fn
  } } })
  for (const name of [InMemory, 'session-store', 'session-projection', 'agent', 'llm', 'system-prompt',
    'tools', 'tool-registry-native', 'agent-loop', 'subagent', 'subagent-spawn-in-process']) {
    const entry = typeof name === 'string' ? dsh(name) : name
    await ctx.plugin(entry.default ?? entry).await()
  }
  await ctx.plugin(require('../index.js'), { usage: {
    currency: 'CNY', budget: 0.001, pauseOnBudget: true,
    rates: [{ provider: 'local', model: 'sample', input: 1, cacheRead: 0.2, output: 5 }],
  } }).await()
  ctx.llm.registerAdapter(['local'], new Offline())
  ctx.on('agent/error', ({ error }) => errors.push(error))
  ctx.on('session/event', (session, event) => runs.get(session.id)?.events.push(event))
  ctx.tools.register({
    name: 'count_only', description: 'Count calls in memory', parameters: { type: 'object', properties: {} },
    output: { schema: { type: 'string' }, render: (_, text) => [{ type: 'text', text }] },
    async execute(_, { agent }) { runs.get(agent.id).tools++; return 'ok' },
  })

  const root = await start('usage-root', [held(sample(100, 20, 50, 30, 4)), held(sample(7, 2))])
  const other = await start('usage-independent', [held(sample(70, 5))])
  const child = await spawn(root, 'usage-child', sample(300, 10))
  const leaf = await spawn(child, 'usage-leaf', sample(40, 5))
  assert.equal((await view(root)).usage, null)
  await settle(leaf)
  assert.equal((await view(root)).usage.total, 45)
  await settle(child)
  const interim = await view(root)
  assert.equal(interim.children, 0)
  assert.equal(interim.usage.total, 355)
  assert.equal(interim.usage.calls, 2)
  assert.equal((await view(other)).usage, null)
  await settle(other)
  assert.equal((await view(other)).usage.total, 75)
  assert.equal((await view(other)).usage.cost, 0.000095)
  await settle(root)
  const calls = assistant(root)
  assert.equal(calls.length, 1)
  const settled = calls[0].data
  assert.deepEqual(settled.usage, root.plans[0].usage)
  assert.equal(settled.stream.filter(item => item.chunk?.type === 'usage').length, 2)
  const parent = projection(root)
  assert.equal(parent.total, 200)
  assert.equal(parent.calls, 1)
  assert.equal(parent.input, 100)
  assert.equal(parent.cacheRead, 50)
  assert.equal(parent.cacheWrite, 30)
  assert.equal(parent.output, 20)
  assert.equal(parent.reasoning, 4)
  assert.equal(parent.cost, 0.00024)
  const report = (await view(root)).usage
  assert.equal(report.turn, 1)
  assert.equal(report.currency, 'CNY')
  assert.equal(report.calls, 3)
  assert.equal(report.estimated, 0)
  assert.equal(report.partial, false)
  assert.equal(report.total, 555)
  assert.equal(report.cost, 0.000655)
  assert.equal(report.rows.length, 3)
  assert.equal(report.rows.find(row => row.child === 0).total, 200)
  assert.deepEqual(report.rows.filter(row => row.child > 0).map(row => row.total).sort((a, b) => a - b), [45, 310])
  assert.equal(new Set(report.rows.map(row => row.child)).size, 3)
  assert.deepEqual((await view(root)).usage, report)
  console.log('PASS settled usage counted once, exact custom prices, child and grandchild retained separately after exit')

  follow(root)
  await root.plans[1].entered.promise
  assert.equal((await view(root)).usage, null)
  await settle(root, 1)
  const second = (await view(root)).usage
  assert.equal(second.turn, 2)
  assert.equal(second.total, 9)
  assert.equal(second.cost, 0.000017)
  assert.equal(second.rows.length, 1)
  assert.equal((await view(other)).usage.total, 75)
  console.log('PASS isolated conversations and new-turn usage reset')

  const lateRoot = await start('usage-late-parent', [held(sample(10, 5)), held(sample(25, 1))])
  const beforeNext = await spawn(lateRoot, 'usage-late-first', sample(20, 2))
  const afterNext = await spawn(lateRoot, 'usage-late-second', sample(30, 3))
  await settle(lateRoot)
  assert.equal((await view(lateRoot)).usage.total, 15)
  await settle(beforeNext)
  assert.equal((await view(lateRoot)).usage.total, 37)
  follow(lateRoot)
  await lateRoot.plans[1].entered.promise
  await settle(afterNext)
  assert.equal((await view(lateRoot)).usage, null)
  await settle(lateRoot, 1)
  assert.equal((await view(lateRoot)).usage.total, 26)
  assert.equal((await view(lateRoot)).usage.calls, 1)
  console.log('PASS late results update the idle parent but never the next independent turn')

  const budget = await start('usage-threshold', [
    { tool: true, usage: sample(1000, 100, 20) }, { tool: true, usage: sample(50, 10) }, { usage: sample(10, 1) },
  ])
  let state
  for (let i = 0; i < 100; i++) {
    await tick()
    state = await view(budget)
    if (state.phase === 'paused' || budget.agent.status === 'idle') break
  }
  assert.equal(state.phase, 'paused', JSON.stringify(state))
  assert.equal(state.usage.limit, 0.001)
  assert.equal(state.usage.overBudget, true)
  assert.equal(state.usage.cost, 0.001504)
  assert.equal(budget.requests.length, 1)
  assert.equal(budget.tools, 1)
  assert.equal(budget.events.filter(e => e.type === 'step/start').length, 1)
  await request(budget.id, 'resume', { turn: state.turn, token: state.token })
  await settle(budget)
  assert.equal(budget.requests.length, 3)
  assert.equal(budget.tools, 2)
  const final = (await view(budget)).usage
  assert.equal(final.calls, 3)
  assert.equal(final.total, 1191)
  assert.equal(final.cost, 0.001619)
  assert.equal(final.overBudget, true)
  console.log('PASS soft budget blocks the next step once, manual resume completes this turn')

  const noUsage = await start('usage-fallback', [{}])
  await settle(noUsage)
  assert.equal(assistant(noUsage)[0].data.usage, undefined)
  const estimated = (await view(noUsage)).usage
  assert.equal(estimated.calls, 1)
  assert.equal(estimated.estimated, 1)
  assert(estimated.input > 0 && estimated.output > 0)
  assert.equal(estimated.total, estimated.input + estimated.output)
  assert.equal(estimated.cost, (estimated.input + estimated.output * 5) / 1_000_000)
  console.log('PASS missing usage is visibly estimated from the local context')

  const storage = new CleanupMemory(file, undefined, { now: () => Date.now() - 31 * 86_400_000 })
  const summary = '临时配置备忘\n历史端口 8787'
  for (const id of ['usage-warm', 'usage-cold']) {
    const saved = storage.remember(id, { summary })
    const cold = id === 'usage-cold'
    if (!cold) {
      const warm = await start(id, [{ usage: sample(1, 1) }])
      await settle(warm)
      assert.equal(warm.requests.flat().some(m => m.source?.kind === MEMORY_SOURCE), false)
      assert.equal(JSON.stringify(warm.requests).includes('历史端口 8787'), false)
    }
    const state = await request(id, 'observe')
    assert.equal(state.hasMemo, true)
    if (cold) assert.equal(state.cold, true)
    const memo = await request(id, 'memo')
    assert.equal(memo.expired, true)
    assert.equal(memo.summary, summary)
    assert.equal(memo.memoryId, saved.id)
    assert.equal((await rpc(id, 'forget', { memoryId: 'stale-id' })).error.code, 'stale')
    assert.equal((await request(id, 'forget', { memoryId: memo.memoryId })).removed, true)
    assert.equal((await request(id, 'observe')).hasMemo, false)
    assert.equal(storage.record(id, { includeExpired: true }), null)
    if (cold) assert(!ctx.agents.get(id))
  }
  assert.deepEqual(errors, [])
  console.log('PASS expired memos can be inspected and deleted without injection or starting a cold session')

  const prefs = await request(root.id, 'settings')
  await request(root.id, 'saveSettings', { ...prefs, budgetAction: 'finish' })
  try {
    const wrapping = held(sample(60, 4))
    const task = await start('usage-closing', [{ tool: true, usage: sample(2000, 10) }, wrapping])
    await wrapping.entered.promise
    assert.equal((await view(task)).phase, 'finishing')
    const newcomer = scenario('usage-joining-too-late', [])
    const activation = await ctx.subagents.startActivation({ provider: 'spawn', parent: task.agent,
      childId: newcomer.id, name: newcomer.id, maxDepth: 3, label: newcomer.id, delivery: 'caller', prompt: text(), signal })
    const result = await activation.result
    assert.equal(result.stopReason, 'aborted')
    assert.equal(newcomer.requests.length, 0)
    assert.equal((await view(task)).children, 0)
    await settle(task, 1)
    assert.equal(task.tools, 0)
    console.log('PASS a child joining during automatic finish settles without a model call or a stuck activation')
  } finally {
    fs.unlinkSync(join(scratch, 'memory.settings.json'))
  }
}

const watchdog = setTimeout(() => { console.error('Test stalled:', [...runs.keys()]); process.exit(1) }, 12000)
main().catch(error => { console.error(error); process.exitCode = 1 }).finally(async () => {
  for (const run of runs.values()) for (const plan of run.plans) plan.go?.resolve()
  await ctx.fiber.dispose()
  clearTimeout(watchdog)
})
