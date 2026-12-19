// The real DSH loop with an in-memory session store, fake account service and
// local model routes. Never mount a credential, network or paid model plugin.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const { join } = require('node:path')
const { tmpdir } = require('node:os')
const { createRequire } = require('node:module')

const scratch = fs.mkdtempSync(join(tmpdir(), 'dsh-balance-loop-'))
process.env.DSH_HOME = scratch
process.env.BETTER_TASK_CONTROL_MEMORY_FILE = join(scratch, 'unused.json')
process.once('exit', () => fs.rmdirSync(scratch))
const load = createRequire(join(process.env.DSH_INSTALL_DIR, 'package.json'))
const dsh = name => load('@deepseek-ai/dsh-' + name)
const { Context } = load('@deepseek-ai/cordis')
const { SessionDataService, ArraySessionData } = dsh('session-data')
const { checkSessionLog } = dsh('session')
const { LlmAdapter, createUserMessage } = dsh('llm')
const { CLEANUP_SOURCE, resumesCleanup } = require('../controls.js')
const account = 'deepseek-account'
const balance = { enabled: true, reserveCNY: 1, reserveUSD: 0.15, intervalSeconds: 30 }
const usage = { currency: 'CNY', budget: 0.001,
  rates: [{ provider: 'local', model: 'sample', input: 1, cacheRead: 0.2, output: 5 }] }
const ready = (amount, currency = 'CNY', bonus = []) => ({
  status: 'ready', value: [{ currency, balance: amount }], bonusWallets: bonus,
})
const hold = (plan = {}) => ({ ...plan, entered: Promise.withResolvers(), go: Promise.withResolvers() })
const isCleanup = message => message.source?.kind === CLEANUP_SOURCE
const original = 'offline-original-request'
let current

class InMemory extends SessionDataService {
  async createData(header) {
    return new ArraySessionData(checkSessionLog(header.id, header, [], 0, 'snapshot'), this)
  }
}

// A fresh Host for each case keeps the different fake wallets independent
// without bypassing or resetting the plugin's normal balance caching.
async function run(id, wallet, plans, check, {
  provider = account, defaults = false, disabled = false, balanceAction, priceAccount = false,
} = {}) {
  current = id
  const ctx = new Context()
  const requests = [], queries = [], events = [], errors = []
  let handler, agent, tools = 0
  const signal = new AbortController().signal
  const rpc = async (action, payload = {}) => {
    const result = await handler(action, { sessionId: id, language: 'zh', ...payload }, signal, { principal: { kind: 'owner' } })
    assert.equal(result.ok, true, JSON.stringify(result))
    return result.value
  }
  const projection = key => ctx.sessionProjections.getProjections(agent.session, [key]).values[key]
  const status = () => projection('localTaskCleanupStatus')
  const checkpoint = () => projection('localTaskCheckpoint')
  const end = () => events.findLast(e => e.type === 'turn/end')
  const idle = async () => {
    await agent.whenIdle()
    assert.equal(agent.status, 'idle')
    assert(end(), 'expected turn/end for ' + id)
    return end().data.reason.kind
  }
  function report(autoExit, result, succeeded = 0, failed = 0) {
    const value = status()
    assert(value, 'missing cleanup status in ' + id)
    assert.equal(value.autoExit, autoExit)
    assert.equal(value.result, result)
    assert.equal(value.succeeded, succeeded)
    assert.equal(value.failed, failed)
    if (result !== 'finishing') assert.equal(value.end, end().seq)
  }
  class Offline extends LlmAdapter {
    async *stream({ messages, signal }) {
      const index = requests.push(messages) - 1
      const plan = plans[index]
      assert(plan, 'unexpected model request ' + (index + 1) + ' in ' + id)
      if (plan.entered) {
        plan.entered.resolve()
        await plan.go.promise
        signal.throwIfAborted()
      }
      if (plan.failure) {
        yield { type: 'finish', reason: { kind: 'error', failure: { code: plan.failure, message: 'offline error' } } }
        return
      }
      const block = plan.tool
        ? { type: 'tool-call', name: 'check_local', id: 'check-' + index, arguments: '{}' }
        : { type: 'text', text: 'offline answer' }
      yield { type: 'block-start', blockType: block.type, index: 0 }
      yield plan.tool
        ? { type: 'tool-call-delta', index: 0, id: block.id, name: block.name, argumentsDelta: '{}' }
        : { type: 'text-delta', index: 0, text: block.text }
      yield { type: 'block-end', index: 0, block }
      yield { type: 'usage', usage: { inputTokens: plan.input ?? 10, outputTokens: 1 } }
      yield { type: 'finish', reason: { kind: plan.tool ? 'tool-calls' : 'stop' } }
    }
  }
  try {
    ctx.provide('webServer', {})
    ctx.provide('workingDirectory', { ensure: async () => scratch, set: async () => {} })
    ctx.provide('connection', { rpc: { handle(channel, fn) {
      assert.equal(channel, '/local-task-controls')
      handler = fn
    } } })
    ctx.provide('deepseekAccount', { async getBalance(meta) {
      queries.push(meta)
      if (wallet instanceof Error) throw wallet
      if (typeof wallet === 'function') return wallet(queries.length)
      return wallet
    } })
    for (const name of [InMemory, 'session-store', 'session-projection', 'agent', 'llm', 'system-prompt',
      'tools', 'tool-registry-native', 'agent-loop']) {
      const entry = typeof name === 'string' ? dsh(name) : name
      await ctx.plugin(entry.default ?? entry).await()
    }
    const config = { usage, memoryEnabled: false }
    if (priceAccount) config.usage = { ...usage, rates: [{ ...usage.rates[0], provider: account }] }
    if (!defaults) config.balance = { ...balance, enabled: !disabled }
    if (balanceAction !== undefined) config.balance.action = balanceAction
    await ctx.plugin(require('../index.js'), config).await()
    ctx.llm.registerAdapter([provider], new Offline())
    ctx.on('agent/error', ({ error }) => errors.push(error))
    ctx.on('session/event', (session, event) => { if (session.id === id) events.push(event) })
    ctx.tools.register({
      name: 'check_local', description: 'Count an offline verification', parameters: { type: 'object', properties: {} },
      output: { schema: { type: 'string' }, render: (_, text) => [{ type: 'text', text }] },
      async execute() { tools++; return 'checked' },
    })
    agent = (await ctx.agents.create({ sessionId: id, agentOptions: { provider, model: 'sample' } })).agent
    const follow = text => agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }))
    follow(original)
    const asGuest = (action, data) => handler(action, data, signal, { principal: { kind: 'guest' } })
    const save = data => handler('saveSettings', data, signal, { principal: { kind: 'owner' } })
    await check({ requests, queries, events, rpc, asGuest, save, follow, agent, idle, report, status, checkpoint, tools: () => tools })
    assert.deepEqual(errors.map(e => e.code), plans.filter(p => p.failure).map(p => p.failure))
    if (provider === account && !defaults && !disabled) {
      assert(queries.length > 0, 'expected a balance query for ' + id)
      for (const meta of queries) {
        assert.equal(typeof meta.version, 'string')
        assert(meta.version.length)
        assert.equal(typeof meta.locale, 'string')
        assert.equal(meta.timezoneOffsetSeconds, -new Date().getTimezoneOffset() * 60)
      }
    } else assert.equal(queries.length, 0, 'account wallet cannot authorize this route')
  } finally {
    for (const plan of plans) plan.go?.resolve()
    if (agent?.status === 'running') agent.cancel({ kind: 'user' }, { keepInbox: true })
    await ctx.fiber.dispose()
  }
}

function verifyInstruction(messages, reason) {
  const markers = messages.filter(isCleanup)
  assert.equal(markers.length, 1)
  assert.equal(markers[0].source.autoExit, reason)
  const text = markers[0].content.map(part => part.text).join('\n')
  assert.match(text, reason === 'low' ? /余额|balance|credit/i : /预算|费用|限额|budget|spending/i)
  assert.match(text, /收尾|wrap.up|finish/i)
}

async function main() {
  const first = hold()
  await run('balance-low', ready('0.40'), [first], async c => {
    await first.entered.promise
    assert.equal(c.queries.length, 1)
    assert.equal(c.requests.length, 1)
    const messages = c.requests[0]
    assert.equal(messages.filter(m => m.content?.some(b => b.text === original)).length, 1)
    verifyInstruction(messages, 'low')
    assert.match(messages.find(isCleanup).content[0].text, /绝不启动原任务|do not start that request/i)
    c.report('low', 'finishing')
    const live = await c.rpc('observe')
    assert.equal(live.phase, 'finishing')
    assert.equal(live.balance.action, 'finish')
    assert.equal(live.balance.triggered, true)
    first.go.resolve()
    assert.equal(await c.idle(), 'completed')
    assert.equal(c.requests.length, 1)
    assert.equal(c.tools(), 0)
    assert.equal(c.queries.length, 1)
    c.report('low', 'completed')
    assert.equal(c.checkpoint(), null)
  })
  console.log('PASS low account balance switches the first request to cleanup and reports progress and completion')

  await run('balance-blocked-tool', ready('0.35'), [{ tool: true }], async c => {
    assert.equal(await c.idle(), 'aborted')
    assert.equal(c.requests.length, 1)
    assert.equal(c.tools(), 0)
    assert.equal(c.events.find(e => e.type === 'tool/result').data.message.isError, true)
    c.report('low', 'incomplete', 0, 1)
    assert.equal(c.checkpoint().cleanup, true)
  })
  console.log('PASS a model ignoring the initial stop cannot run a tool or start a retry loop')

  await run('balance-usd', ready('0.10', 'USD'), [{}], async c => {
    assert.equal(await c.idle(), 'completed')
    verifyInstruction(c.requests[0], 'low')
    c.report('low', 'completed')
  })
  console.log('PASS enabled protection applies the USD threshold')

  await run('balance-declines', n => ready(n === 1 ? '5.00' : '0.50'), [{ tool: true }, {}], async c => {
    assert.equal(await c.idle(), 'completed')
    assert.equal(c.requests.length, 2)
    assert.equal(c.requests[0].some(isCleanup), false)
    verifyInstruction(c.requests[1], 'low')
    assert.equal(c.tools(), 1)
    assert.equal(c.queries.length, 2)
    c.report('low', 'completed')
  })
  console.log('PASS an account balance falling between steps switches only the next step to cleanup')

  await run('balance-empty', ready('0.00'), [], async c => {
    assert.equal(await c.idle(), 'aborted')
    assert.equal(c.requests.length, 0)
    assert.equal(c.tools(), 0)
    c.report('empty', 'incomplete')
  })
  console.log('PASS a confirmed empty wallet stops before any model or tool call')

  for (const [amount, status] of [['0.40', 'low'], ['0.00', 'empty']]) {
    const first = hold({ tool: true })
    const next = hold()
    let funds = ready(amount)
    await run('balance-warn-' + status, () => funds, [first, {}, next], async c => {
      await first.entered.promise
      const active = await c.rpc('observe')
      assert.equal(active.phase, 'running')
      assert.equal(active.balance.action, 'warn')
      assert.equal(active.balance.status, status)
      assert.equal(active.balance.triggered, false)
      assert.notEqual(active.balance.lastCheck, true)
      assert.equal(c.status(), null)
      first.go.resolve()
      assert.equal(await c.idle(), 'completed')
      assert.equal(c.tools(), 1)
      assert.equal(c.requests.length, 2)
      assert.equal(c.events.find(e => e.type === 'tool/result').data.message.isError, false)
      assert.equal(c.requests.flat().some(isCleanup), false)
      assert.equal(c.events.some(e => e.type === 'user/message' && isCleanup(e.data)), false)
      assert.equal(c.status(), null)
      assert.equal(c.checkpoint(), null)
      const count = c.queries.length
      const idle = await c.rpc('observe')
      assert.equal(idle.phase, null)
      assert.equal(idle.balance.lastCheck, true)
      assert.equal(idle.balance.action, 'warn')
      assert.equal(idle.balance.status, status)
      assert.equal(idle.balance.triggered, false)
      assert.deepEqual((await c.rpc('observe')).balance, idle.balance)
      assert.equal(c.queries.length, count)

      funds = ready('10.00')
      c.follow('independent next turn')
      await next.entered.promise
      const fresh = await c.rpc('observe')
      assert.equal(fresh.turn, 2)
      assert.equal(fresh.balance.status, 'ok')
      assert.notEqual(fresh.balance.lastCheck, true)
      next.go.resolve()
      assert.equal(await c.idle(), 'completed')
      assert.equal((await c.rpc('observe')).balance, null)
      assert.equal(c.status(), null)
    }, { balanceAction: 'warn' })
    console.log('PASS warn-only ' + status + ' balance permits tools, survives idle and clears on the next turn')
  }

  for (const failure of ['QUOTA', 'ACCOUNT_QUOTA']) {
    await run('balance-warn-' + failure.toLowerCase(), ready('0.00'), [{ failure }], async c => {
      assert.equal(await c.idle(), 'error')
      assert.equal(c.requests.length, 1)
      assert.equal(c.requests[0].some(isCleanup), false)
      assert.equal(c.events.find(e => e.type === 'turn/end').data.reason.error.code, failure)
      c.report('empty', 'incomplete')
      assert.equal(c.checkpoint().cleanup, true)
      assert.equal(c.checkpoint().autoExit, 'empty')
    }, { balanceAction: 'warn' })
  }
  console.log('PASS warn-only balance does not hide a real model quota failure or retry it')

  const budgetClose = hold()
  await run('balance-warn-separate-limit', ready('0.35'), [{ tool: true, input: 1200 }, budgetClose], async c => {
    await budgetClose.entered.promise
    const state = await c.rpc('observe')
    assert.equal(state.balance.action, 'warn')
    assert.equal(state.balance.status, 'low')
    assert.equal(state.balance.triggered, false)
    assert.equal(state.usage.overBudget, true)
    assert.equal(state.phase, 'finishing')
    assert.equal(c.tools(), 0)
    assert.equal(c.requests[0].some(isCleanup), false)
    verifyInstruction(c.requests[1], 'budget')
    c.report('budget', 'finishing')
    budgetClose.go.resolve()
    assert.equal(await c.idle(), 'completed')
    c.report('budget', 'completed')
  }, { balanceAction: 'warn', priceAccount: true })
  console.log('PASS a separate spending limit still triggers cleanup during a low balance warning')

  for (const [id, wallet, options] of [
    ['adequate', ready('9.00')], ['bonus', ready('0.00', 'CNY', [{ currency: 'CNY', balance: '5.00' }])],
    ['failed', { status: 'failed' }], ['signed-out', null], ['unreachable', new Error('offline')],
    ['no-wallet', { status: 'ready', value: [], bonusWallets: [] }],
    ['third-party', ready('0.00'), { provider: 'local' }],
    ['api-key', ready('0.00'), { provider: 'deepseek-official' }],
    ['defaults', ready('0.00'), { defaults: true }],
    ['disabled', ready('0.00'), { disabled: true }],
  ]) {
    await run('balance-' + id, wallet, [{}], async c => {
      assert.equal(await c.idle(), 'completed', id)
      assert.equal(c.requests.length, 1)
      assert.equal(c.requests[0].some(isCleanup), false, id)
      assert.equal(c.status(), null, id)
    }, options)
  }
  console.log('PASS adequate/unknown balances remain active, bonus funds count, API-key and third-party routes stay isolated')

  const forced = hold()
  await run('balance-force', ready('0.12'), [forced], async c => {
    await forced.entered.promise
    c.report('low', 'finishing')
    const state = await c.rpc('observe')
    await c.rpc('force', { turn: state.turn, token: state.token })
    forced.go.resolve()
    assert.equal(await c.idle(), 'aborted')
    c.report('low', 'incomplete')
    assert.equal(c.checkpoint().cleanup, true)
  })
  console.log('PASS a user interrupt during automatic cleanup reports incomplete and exposes only a cleanup checkpoint')

  await run('balance-error', ready('0.20'), [{ failure: 'TRANSPORT' }, {}], async c => {
    assert.equal(await c.idle(), 'error')
    c.report('low', 'incomplete')
    const point = c.checkpoint()
    assert.equal(point.kind, 'error')
    assert.equal(point.cleanup, true)
    await c.rpc('continue', point)
    assert.equal(await c.idle(), 'completed')
    assert.equal(c.requests.length, 2)
    assert.equal(c.requests[1].filter(resumesCleanup).length, 1)
    assert(resumesCleanup(c.requests[1].at(-1)))
    assert.match(c.requests[1].at(-1).content[0].text, /仅继续上次中断的收尾/)
    c.report('low', 'completed')
    assert.equal(c.checkpoint(), null)
  })
  console.log('PASS a failed automatic exit can continue cleanup without resuming the original request')

  await run('balance-quota', ready('5.00'), [{ failure: 'ACCOUNT_QUOTA' }], async c => {
    assert.equal(await c.idle(), 'error')
    assert.equal(c.requests.length, 1)
    c.report('empty', 'incomplete')
    assert.equal(c.checkpoint().cleanup, true)
    assert.equal(c.checkpoint().autoExit, 'empty')
  })
  console.log('PASS an account quota error after a positive wallet check never restarts the original work')

  const closing = hold({ tool: true })
  await run('balance-budget', ready('0.00'), [{ tool: true, input: 1200 }, closing, {}], async c => {
    await closing.entered.promise
    assert.equal(c.tools(), 0)
    assert.equal(c.events.find(e => e.type === 'tool/result').data.message.isError, true)
    assert.equal(c.requests.length, 2)
    assert.equal(c.requests[0].some(isCleanup), false)
    verifyInstruction(c.requests[1], 'budget')
    c.report('budget', 'finishing')
    const state = await c.rpc('observe')
    assert.equal(state.phase, 'finishing')
    assert.equal(state.usage.cost, 0.001205)
    assert.equal(state.usage.overBudget, true)
    closing.go.resolve()
    assert.equal(await c.idle(), 'completed')
    c.report('budget', 'completed', 1)
    assert.equal(c.requests.length, 3)
    assert.equal(c.tools(), 1)
  }, { provider: 'local' })
  console.log('PASS configured limit stops undispatched ordinary work and permits a cleanup tool on the next step')

  const settingsFile = join(scratch, 'unused.settings.json')
  const active = hold({ tool: true, input: 1200 })
  try {
    await run('settings-warning', null, [active, {}], async c => {
      await active.entered.promise
      const originalSettings = await c.rpc('settings')
      assert.equal(originalSettings.budgetAction, 'finish')
      assert.equal(originalSettings.balanceAction, 'finish')
      assert.equal((await c.asGuest('settings', {})).error.code, 'forbidden')
      assert.equal((await c.asGuest('saveSettings', originalSettings)).error.code, 'forbidden')
      assert.equal(fs.existsSync(settingsFile), false)
      const edited = await c.rpc('saveSettings', { ...originalSettings, budgetAction: 'warn', balanceEnabled: false })
      assert.equal(edited.budgetAction, 'warn')
      active.go.resolve()
      assert.equal(await c.idle(), 'completed')
      assert.equal(c.tools(), 1)
      assert.equal(c.status(), null)
      const state = await c.rpc('observe')
      assert.equal(state.usage.overBudget, true)
      await c.rpc('saveSettings', { ...edited, budgetEnabled: false, balanceEnabled: true })
      assert.equal((await c.rpc('observe')).usage.limit, null)
    }, { provider: 'local' })
    await run('settings-reload', ready('0.60'), [{}], async c => {
      const saved = await c.rpc('settings')
      assert.equal(saved.budgetEnabled, false)
      assert.equal(saved.balanceEnabled, true)
      assert.equal(saved.balanceAction, 'finish')
      assert.equal(await c.idle(), 'completed')
      c.report('low', 'completed')
      assert.equal((await c.save({ ...saved, balanceAction: 'pause' })).error.code, 'invalid')
      const warning = await c.rpc('saveSettings', { ...saved, balanceAction: 'warn', budgetAction: 'finish' })
      assert.equal(warning.balanceAction, 'warn')
      assert.equal(warning.budgetAction, 'finish')
      assert.equal((await c.save({ ...saved, balanceAction: 'finish' })).error.code, 'stale')
    })
    console.log('PASS owner-only settings change live actions, invalidate old totals and survive Host reload')
    await run('settings-warn-reload', ready('0.00'), [{ tool: true }, {}], async c => {
      const saved = await c.rpc('settings')
      assert.equal(saved.balanceAction, 'warn')
      assert.equal(saved.budgetAction, 'finish')
      assert.equal(await c.idle(), 'completed')
      assert.equal(c.tools(), 1)
      assert.equal(c.status(), null)
      assert.equal((await c.rpc('observe')).balance.lastCheck, true)
      const { balanceAction, ...olderForm } = saved
      const kept = await c.rpc('saveSettings', olderForm)
      assert.equal(kept.balanceAction, balanceAction)
      const restored = await c.rpc('saveSettings', { ...kept, balanceAction: 'finish' })
      assert.equal(restored.balanceAction, 'finish')
      assert.equal((await c.rpc('observe')).balance, null)
    })
    await run('settings-finish-reload', ready('0.30'), [{}], async c => {
      assert.equal((await c.rpc('settings')).balanceAction, 'finish')
      assert.equal(await c.idle(), 'completed')
      c.report('low', 'completed')
    }, { balanceAction: 'warn' })
    console.log('PASS owner saves both low-balance modes independently, old forms retain selection and reload uses it')
  } finally {
    if (fs.existsSync(settingsFile)) fs.unlinkSync(settingsFile)
  }
}

const watchdog = setTimeout(() => { console.error('Test stalled:', current); process.exit(1) }, 15000)
main().catch(error => { console.error(current, error); process.exitCode = 1 }).finally(() => clearTimeout(watchdog))
