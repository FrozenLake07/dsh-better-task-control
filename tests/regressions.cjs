// Offline regression suite for the real DSH agent loop. Set DSH_INSTALL_DIR to
// the installed DSH runtime, and ELECTRON_RUN_AS_NODE=1 on the desktop app.
// Sessions, model responses and the test tool are local to this process.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const { join } = require('node:path')
const { tmpdir } = require('node:os')
const { createRequire } = require('node:module')
const { setImmediate: tick } = require('node:timers/promises')

const load = createRequire(join(process.env.DSH_INSTALL_DIR, 'package.json'))
const dsh = name => load('@deepseek-ai/dsh-' + name)
const scratch = fs.mkdtempSync(join(tmpdir(), 'dsh-control-regressions-'))
process.env.DSH_HOME = scratch
const file = process.env.BETTER_TASK_CONTROL_MEMORY_FILE = join(scratch, 'memo.json')
const backups = () => fs.readdirSync(scratch).filter(name => /^memo\.json\.corrupt-[a-f0-9]+\.bak$/.test(name))
process.once('exit', () => {
  for (const name of backups()) fs.unlinkSync(join(scratch, name))
  if (fs.existsSync(file)) fs.unlinkSync(file)
  fs.rmdirSync(scratch)
})

const { Context } = load('@deepseek-ai/cordis')
const { SessionDataService, ArraySessionData } = dsh('session-data')
const { checkSessionLog } = dsh('session')
const { LlmAdapter, createUserMessage } = dsh('llm')
const { CleanupMemory, MEMORY_SOURCE } = require('../memory.js')
const { CLEANUP_SOURCE, LIMITED, PARKED } = require('../controls.js')
const warnings = []
const memo = new CleanupMemory(file, text => warnings.push(text))
const user = text => createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] })
const isCleanup = m => m.source?.kind === CLEANUP_SOURCE
const isMemo = m => m.source?.kind === MEMORY_SOURCE
const pending = c => [...c.agent.inbox.nextStep, ...c.agent.inbox.nextTurn]
const cases = new Map()
const deferred = () => Promise.withResolvers()
const pauseModel = text => ({ entered: deferred(), release: deferred(), text })
let passed = 0
function pass(name) {
  console.log('PASS', name)
  passed++
}

class InMemory extends SessionDataService {
  async createData(header) {
    return new ArraySessionData(checkSessionLog(header.id, header, [], 0, 'snapshot'), this)
  }
}
class Offline extends LlmAdapter {
  async *stream({ sessionId, messages, signal }) {
    const c = cases.get(sessionId)
    const index = c.requests.push(messages) - 1
    assert(index < 5, 'unexpected extra requests for ' + sessionId)
    if (index === 0) {
      c.signal = signal
      c.started.resolve()
      await c.resume.promise
    }
    signal.throwIfAborted()
    const part = c.plan[index] ?? {}
    if (part.entered) {
      part.entered.resolve()
      await part.release.promise
      signal.throwIfAborted()
    }
    if (part.error) {
      yield { type: 'finish', reason: { kind: 'error', failure: { code: 'TRANSPORT', message: 'offline' } } }
      return
    }
    const block = part.tool
      ? { type: 'tool-call', id: 'count-1', name: 'count_once', arguments: '{}' }
      : { type: 'text', text: part.text ?? '普通回复' }
    yield { type: 'block-start', index: 0, blockType: block.type }
    yield part.tool
      ? { type: 'tool-call-delta', index: 0, id: block.id, name: block.name, argumentsDelta: '{}' }
      : { type: 'text-delta', index: 0, text: block.text }
    yield { type: 'block-end', index: 0, block }
    yield { type: 'finish', reason: { kind: part.tool ? 'tool-calls' : part.limit ? 'max-tokens' : 'stop' } }
  }
}

const ctx = new Context()
const errors = []
let handle, fiber
const owner = { principal: { kind: 'owner' } }
const signal = new AbortController().signal
const rpc = (c, action, input = {}, peer = owner) =>
  handle(action, { sessionId: c.id, language: 'zh', ...input }, signal, peer)
async function request(c, action, input) {
  const result = await rpc(c, action, input)
  assert.equal(result.ok, true, JSON.stringify(result))
  return result.value
}
async function act(c, action) {
  const state = await request(c, 'observe')
  const result = await request(c, action, { token: state.token, turn: state.turn })
  const phases = { pause: 'paused', finish: 'finishing', force: 'stopping' }
  assert.equal(result.phase, phases[action])
}
async function mount() {
  handle = undefined
  fiber = ctx.plugin(require('../index.js'))
  await fiber.await()
  assert.equal(typeof handle, 'function')
}
async function reload() {
  await fiber.dispose()
  await mount()
}
async function start(id, plan = []) {
  const c = { id, plan, started: deferred(), resume: deferred(), requests: [], events: [], calls: 0 }
  cases.set(id, c)
  c.agent = (await ctx.agents.create({ sessionId: id, agentOptions: { provider: 'local', model: 'offline' } })).agent
  c.agent.followup(user('原任务'))
  await c.started.promise
  return c
}
async function settle(c) {
  c.resume.resolve()
  await c.agent.whenIdle()
  assert.equal(c.agent.status, 'idle')
  assert.deepEqual(errors, [])
  const reason = c.events.findLast(e => e.type === 'turn/end')?.data.reason
  assert(reason)
  return reason
}
const point = c => ctx.sessionProjections.getProjections(c.agent.session, ['localTaskCheckpoint']).values.localTaskCheckpoint

function assertQueuedMarker(c) {
  const markers = c.agent.inbox.nextStep.filter(isCleanup)
  assert.equal(markers.length, 1)
  assert.equal(markers[0].source.kind, 'better-task-control-cleanup')
  assert.deepEqual(markers[0].content, [])
}
function assertNoCleanup(c) {
  assert.equal(pending(c).some(isCleanup), false)
  assert.equal(c.requests.flat().some(isCleanup), false)
  assert.equal(c.events.some(e => e.type === 'user/message' && isCleanup(e.data)), false)
}

async function main() {
  ctx.provide('webServer', {})
  ctx.provide('connection', { rpc: { handle(channel, fn) {
    assert.equal(channel, '/local-task-controls')
    handle = fn
  } } })
  for (const name of [InMemory, 'session-store', 'session-projection', 'agent', 'llm', 'system-prompt',
    'tools', 'tool-registry-native', 'agent-loop']) {
    const entry = typeof name === 'string' ? dsh(name) : name
    await ctx.plugin(entry.default ?? entry).await()
  }
  ctx.llm.registerAdapter(['local'], new Offline())
  ctx.on('agent/error', ({ agent, error }) => {
    if (agent.id === 'transport' && error.code === 'TRANSPORT') return
    errors.push(error)
  })
  ctx.on('session/event', (session, event) => cases.get(session.id)?.events.push(event))
  ctx.on('agent/pre-step', async ({ agent, messages, step }, next) => {
    const c = cases.get(agent.id)
    if (c?.claimed && (messages.some(isCleanup) || messages.some(m => m.source.betterTaskControl === 'resume-cleanup') || (step === 2 &&
        ['pause-on-boundary', 'claimed-steering'].includes(c.id)))) {
      c.claimed.resolve()
      await c.proceed.promise
    }
    return next()
  })
  ctx.on('tools/pre-execute', async ({ agent }, next) => {
    const c = cases.get(agent.id)
    const gate = await next()
    if (c?.id === 'before-dispatch') {
      c.approved.resolve()
      await c.proceed.promise
    }
    return gate
  })
  ctx.tools.register({
    name: 'count_once', description: 'Increment a test counter', parameters: { type: 'object', properties: {} },
    output: { schema: { type: 'string' }, render: (_, text) => [{ type: 'text', text }] },
    async execute(_, { agent }) { cases.get(agent.id).calls++; return 'ok' },
  })
  await mount()

  {
    const c = await start('pending-tool', [{ tool: true }])
    await act(c, 'pause')
    c.resume.resolve()
    await tick()
    assert.equal(c.calls, 0)
    await act(c, 'finish')
    assert.equal((await settle(c)).kind, 'completed')
    assert.equal(c.calls, 0)
    assert.equal(c.requests.length, 2)
    const cleanup = c.requests[1].filter(isCleanup)
    assert.equal(cleanup.length, 1)
    assert.match(cleanup[0].content[0].text, /进入收尾阶段/)
    assert.equal(c.events.find(e => e.type === 'tool/result').data.message.isError, true)
    pass('A finishing a paused task blocks unstarted tools and enters wrap-up')
  }

  {
    const c = await start('before-dispatch', [{ tool: true }])
    c.approved = deferred()
    c.proceed = deferred()
    c.resume.resolve()
    await c.approved.promise
    await act(c, 'finish')
    c.proceed.resolve()
    assert.equal((await settle(c)).kind, 'completed')
    assert.equal(c.calls, 0)
    assert.equal(c.requests.length, 2)
    assert(c.requests[1].some(isCleanup))
    pass('A2 finish between tool policy and dispatch cancels the original call')
  }
  {
    const c = await start('pause-on-boundary', [{ tool: true }])
    c.claimed = deferred()
    c.proceed = deferred()
    c.resume.resolve()
    await c.claimed.promise
    await act(c, 'pause')
    await act(c, 'finish')
    c.proceed.resolve()
    assert.equal((await settle(c)).kind, 'completed')
    assert.equal(c.calls, 1)
    assert.equal(c.requests.length, 2)
    assert(c.requests[1].some(isCleanup))
    assert.deepEqual(pending(c), [])
    pass('A3 finish during step admission does not request an extra ordinary answer')
  }
  for (const mode of ['transport', 'native-stop']) {
    const c = await start(mode, [{ error: mode === 'transport' }])
    await act(c, 'finish')
    assertQueuedMarker(c)
    if (mode === 'native-stop') c.agent.cancel({ kind: 'user' }, { keepInbox: true })
    const reason = await settle(c)
    assert.equal(reason.kind, mode === 'transport' ? 'error' : 'aborted')
    assertNoCleanup(c)
    assert.equal(c.requests.length, 1)
    const saved = point(c)
    assert.equal(saved.kind, reason.kind)
    assert.equal(saved.cleanup, true)
    if (mode === 'transport') {
      await reload()
      assert.deepEqual(point(c), saved)
      assert.equal((await request(c, 'continue', saved)).accepted, true)
    } else {
      c.agent.followup(user('与上轮无关的新任务'))
    }
    assert.equal((await settle(c)).kind, 'completed')
    assert.equal(c.requests.length, 2)
    assertNoCleanup(c)
    if (mode === 'transport') {
      const last = c.requests[1].at(-1)
      assert.equal(last.source.betterTaskControl, 'resume-cleanup')
      assert.match(last.content[0].text, /仅继续上次中断的收尾/)
      assert.doesNotMatch(last.content[0].text, /完成原任务/)
    }
    pass(mode === 'transport'
      ? 'B1 transport failure cannot leak an unused cleanup into continuation'
      : 'B2 native stop cannot leak an unused cleanup into another task')
  }

  {
    const c = await start('cancel-on-prestep')
    c.claimed = deferred()
    c.proceed = deferred()
    await act(c, 'finish')
    assertQueuedMarker(c)
    c.resume.resolve()
    await c.claimed.promise
    assert.equal(pending(c).length, 0)
    await act(c, 'force')
    c.proceed.resolve()
    assert.equal((await settle(c)).kind, 'aborted')
    assertNoCleanup(c)
    assert.equal(c.requests.length, 1)
    assert.equal(point(c).cleanup, true)
    c.agent.followup(user('新的独立任务'))
    assert.equal((await settle(c)).kind, 'completed')
    assert.equal(c.requests.length, 2)
    assertNoCleanup(c)
    pass('B3 force stop after pre-step claim leaves no queued or delivered cleanup')
  }

  {
    const c = await start('disable')
    await act(c, 'finish')
    assertQueuedMarker(c)
    await fiber.dispose()
    assert.equal((await settle(c)).kind, 'aborted')
    assert.equal(c.signal.aborted, true)
    assert.equal(c.requests.length, 1)
    assertNoCleanup(c)
    await mount()
    pass('C1 unloading before cleanup interrupts the turn and removes the marker')
  }

  {
    const c = await start('disable-after-claim')
    c.claimed = deferred()
    c.proceed = deferred()
    const steer = user('请保留插话')
    const follow = user('请保留排队事项')
    c.agent.steer(steer)
    c.agent.followup(follow)
    await act(c, 'finish')
    assertQueuedMarker(c)
    c.resume.resolve()
    await c.claimed.promise
    assert.equal(c.agent.inbox.nextStep.length, 0)
    assert.deepEqual(c.agent.inbox.nextTurn.map(m => m.id), [steer.id, follow.id])
    await fiber.dispose()
    c.proceed.resolve()
    assert.equal((await settle(c)).kind, 'aborted')
    assert.equal(c.requests.length, 1)
    assertNoCleanup(c)
    assert.deepEqual(c.agent.inbox.nextTurn.map(m => m.id), [steer.id, follow.id])
    await mount()
    assert.deepEqual(pending(c).map(m => m.id), [steer.id, follow.id])
    pass('C2 unloading after claim removes only the plugin marker and preserves user queue order')
  }

  for (const queued of [false, true]) {
    const c = await start('limit-' + queued, [{}, { text: '临时配置备忘：网关已恢', limit: true }])
    const follow = user('排队消息')
    if (queued) c.agent.followup(follow)
    await act(c, 'finish')
    const reason = await settle(c)
    assert.equal(c.requests.length, 2)
    assert.equal(memo.record(c.id), null)
    assert.equal(point(c).kind, 'max-tokens')
    assert.equal(point(c).cleanup, true)
    if (queued) {
      assert.equal(reason.kind, 'aborted')
      assert.equal(reason.reason.kind, 'hook')
      assert.equal(reason.reason.reason, LIMITED)
      assert.deepEqual(c.agent.inbox.nextTurn.map(m => m.id), [follow.id])
      assert.equal((await rpc(c, 'continue', point(c))).error.code, 'busy')
      assert.deepEqual(c.agent.inbox.nextTurn.map(m => m.id), [follow.id])
    } else assert.equal(reason.kind, 'max-tokens')
    pass(queued
      ? 'D2 a parked queue preserves a max-tokens cleanup checkpoint without saving the partial memo'
      : 'D1 truncated cleanup has a checkpoint and no partial memo')
  }

  {
    const text = '测试标记 FAKE_VALUE\n' + '甲'.repeat(4050) + '\n临时配置备忘：原值 123'
    const c = await start('memory-long', [{}, { text }])
    await act(c, 'finish')
    assert.equal((await settle(c)).kind, 'completed')
    const saved = memo.record(c.id)
    assert.equal(saved.summary, '临时配置备忘\n原值 123')
    pass('E only the actual memo section after a long preamble is stored')

    await reload()
    await reload()
    assert.deepEqual(pending(c), [])
    assert.equal(c.requests.length, 2)
    c.agent.followup(user('继续相关调试'))
    assert.equal((await settle(c)).kind, 'completed')
    assert.equal(c.requests.length, 3)
    const delivered = c.requests[2].filter(isMemo)
    assert.equal(delivered.length, 1)
    assert.equal(delivered[0].source.memoryId, saved.id)
    assert.match(delivered[0].content[0].text, /原值 123/)
    assert.doesNotMatch(delivered[0].content[0].text, /FAKE_VALUE/)
    assert.deepEqual(pending(c), [])
    pass('F repeated reloads leave no queued memo and attach it exactly once on user input')
  }

  {
    const interrupted = pauseModel()
    const resumed = pauseModel('已完成恢复。\n临时配置备忘：核实原端口为 8282')
    const c = await start('force-during-cleanup', [{}, interrupted, resumed])
    await act(c, 'finish')
    c.resume.resolve()
    await interrupted.entered.promise
    await act(c, 'force')
    interrupted.release.resolve()
    assert.equal((await settle(c)).kind, 'aborted')
    const saved = point(c)
    assert.equal(saved.kind, 'aborted')
    assert.equal(saved.cleanup, true)
    assert.equal(memo.record(c.id), null)
    assert.equal((await request(c, 'continue', saved)).accepted, true)
    await resumed.entered.promise
    const last = c.requests[2].at(-1)
    assert.equal(last.role, 'user')
    assert.equal(last.source.kind, 'user')
    assert.equal(last.source.betterTaskControl, 'resume-cleanup')
    assert.match(last.content[0].text, /仅继续上次中断的收尾/)
    assert.doesNotMatch(last.content[0].text, /完成原任务/)
    assert.equal((await request(c, 'observe')).phase, 'finishing')
    resumed.release.resolve()
    assert.equal((await settle(c)).kind, 'completed')
    assert.equal(c.requests.length, 3)
    assert.equal(point(c), null)
    assert.equal(memo.record(c.id).summary, '临时配置备忘\n核实原端口为 8282')
    pass('G interrupted cleanup resumes only wrap-up and records its final memo')
  }

  {
    const gate = pauseModel()
    const c = await start('mount-busy', [{}, { text: '临时配置备忘：无' }, gate])
    await act(c, 'finish')
    assert.equal((await settle(c)).kind, 'completed')
    assert.equal(c.requests.length, 2)
    assert.equal(memo.record(c.id).summary, '临时配置备忘\n无')
    c.agent.followup(user('现在只需回答一次'))
    await gate.entered.promise
    await reload()
    assert.deepEqual(pending(c), [])
    gate.release.resolve()
    assert.equal((await settle(c)).kind, 'completed')
    assert.equal(c.requests.length, 3)
    pass('H hot reload during generation never starts another model request')
  }

  {
    const gate = pauseModel('临时配置备忘：已恢复设置')
    const c = await start('steer-during-cleanup', [{}, gate, { text: '这是插话的普通答复' }])
    await act(c, 'finish')
    c.resume.resolve()
    await gate.entered.promise
    const follow = user('顺便回答另一个问题')
    c.agent.steer(follow)
    assert.deepEqual(c.agent.inbox.nextTurn, [follow])
    assert.deepEqual(c.agent.inbox.nextStep, [])
    assert.equal((await request(c, 'observe')).queueId, null)
    gate.release.resolve()
    const reason = await settle(c)
    assert.equal(reason.kind, 'aborted')
    assert.equal(reason.reason.reason, PARKED)
    assert.equal(c.requests.length, 2)
    assert.deepEqual(c.agent.inbox.nextTurn, [follow])
    assert.equal((await request(c, 'observe')).queueId, follow.id)
    const input = { queueId: follow.id }
    assert.equal((await rpc(c, 'releaseQueue', { queueId: 'stale' })).error.code, 'stale')
    assert.equal((await rpc(c, 'releaseQueue', input, { principal: { kind: 'guest' } })).error.code, 'forbidden')
    assert.equal((await request(c, 'releaseQueue', input)).accepted, true)
    assert.equal((await settle(c)).kind, 'completed')
    assert.equal(c.requests.length, 3)
    assert.equal(c.requests[2].filter(m => m.id === follow.id).length, 1)
    assert.equal((await request(c, 'observe')).queueId, null)
    assert.equal((await rpc(c, 'releaseQueue', input)).error.code, 'stale')
    assert.equal(memo.record(c.id).summary, '临时配置备忘\n已恢复设置')
    pass('I steering during cleanup stays parked until owner confirmation and cannot overwrite the memo')
  }

  {
    const gate = pauseModel('临时配置备忘：无')
    const c = await start('queued-steering', [{}, gate])
    const before = user('先前插话')
    const existing = user('排队的下一轮')
    const during = user('收尾中发来的新消息')
    c.agent.followup(existing)
    c.agent.steer(before)
    await act(c, 'finish')
    assert.deepEqual(c.agent.inbox.nextTurn, [before, existing])
    c.resume.resolve()
    await gate.entered.promise
    c.agent.steer(during)
    assert.equal((await rpc(c, 'releaseQueue', { queueId: before.id })).error.code, 'busy')
    gate.release.resolve()
    assert.equal((await settle(c)).reason.reason, PARKED)
    assert.equal(c.requests.length, 2)
    const order = [before, existing, during]
    assert.deepEqual(c.agent.inbox.nextTurn, order)
    assert.equal(c.requests[1].some(m => order.some(user => user.id === m.id)), false)
    await reload()
    assert.equal((await request(c, 'observe')).queueId, before.id)
    assert.equal((await request(c, 'releaseQueue', { queueId: before.id })).accepted, true)
    assert.equal((await settle(c)).kind, 'completed')
    assert.equal(c.requests.length, 5)
    assert.deepEqual(c.requests.slice(2).map(list => list.at(-1).id), order.map(m => m.id))
    assert.deepEqual(c.events.filter(e => e.type === 'user/message' && order.some(m => m.id === e.data.id))
      .map(e => e.data.id), order.map(m => m.id))
    assert.deepEqual(pending(c), [])
    pass('I2 existing and incoming steering retain original ids and order after reload and one queue release')
  }

  {
    const c = await start('claimed-steering', [{}, { text: '临时配置备忘：无' }])
    c.claimed = deferred()
    c.proceed = deferred()
    const before = user('正在进入上下文的插话')
    c.agent.steer(before)
    c.resume.resolve()
    await c.claimed.promise
    assert.deepEqual(pending(c), [])
    await act(c, 'finish')
    c.proceed.resolve()
    assert.equal((await settle(c)).reason.reason, PARKED)
    assert.equal(c.requests.length, 2)
    assert.equal(c.requests[1].some(m => m.id === before.id), false)
    assert(c.requests[1].some(isCleanup))
    assert.deepEqual(c.agent.inbox.nextTurn, [before])
    pass('I3 finishing while pre-step holds a steering claim parks it before model admission')
  }

  {
    const gate = pauseModel()
    const c = await start('force-with-steering', [{}, gate])
    await act(c, 'finish')
    c.resume.resolve()
    await gate.entered.promise
    const follow = user('收尾期间的插话')
    c.agent.steer(follow)
    await act(c, 'force')
    gate.release.resolve()
    assert.equal((await settle(c)).reason.kind, 'user')
    assert.equal(point(c).cleanup, true)
    assert.deepEqual(c.agent.inbox.nextTurn, [follow])
    assert.equal((await request(c, 'observe')).queueId, follow.id)
    assert.equal(c.requests.length, 2)
    pass('I4 forcing an interrupted cleanup does not discard its pending steering message')
  }

  {
    const gate = pauseModel()
    const c = await start('resumed-claim', [{}, gate, { text: '临时配置备忘：无' }])
    await act(c, 'finish')
    c.resume.resolve()
    await gate.entered.promise
    await act(c, 'force')
    gate.release.resolve()
    assert.equal((await settle(c)).reason.kind, 'user')
    c.claimed = deferred()
    c.proceed = deferred()
    assert.equal((await request(c, 'continue', point(c))).accepted, true)
    await c.claimed.promise
    const follow = user('恢复收尾准备中发来的插话')
    c.agent.steer(follow)
    c.proceed.resolve()
    const resumedReason = await settle(c)
    assert.equal(resumedReason.kind, 'aborted')
    assert.equal(resumedReason.reason.reason, PARKED)
    assert.deepEqual(c.agent.inbox.nextTurn, [follow])
    assert.equal(c.requests.length, 3)
    assert.equal(c.requests[2].some(m => m.id === follow.id), false)
    pass('I5 steering during admission of a cleanup continuation stays parked')
  }

  {
    const c = await start('final-turn-barrier', [{}, { text: '临时配置备忘：无' }])
    const entered = deferred()
    c.proceed = deferred()
    const dispose = ctx.on('agent/turn-stopping', async ({ agent }) => {
      if (agent !== c.agent) return
      entered.resolve()
      await c.proceed.promise
    })
    await act(c, 'finish')
    c.resume.resolve()
    await entered.promise
    const follow = user('收尾回复已生成但回合尚未结束时发来的插话')
    c.agent.steer(follow)
    c.proceed.resolve()
    assert.equal((await settle(c)).reason.reason, PARKED)
    assert.deepEqual(c.agent.inbox.nextTurn, [follow])
    assert.equal(c.requests.length, 2)
    dispose()
    pass('I6 steering during a late turn-stopping barrier cannot drain the queue')
  }

  {
    const c = cases.get('steer-during-cleanup')
    const other = memo.record('memory-long')
    const guest = { principal: { kind: 'guest' } }
    for (const action of ['memo', 'forget']) {
      assert.equal((await rpc(c, action, {}, guest)).error.code, 'forbidden')
    }
    const before = await request(c, 'observe')
    assert.equal(before.hasMemo, true)
    assert.doesNotMatch(JSON.stringify(before), /已恢复设置/)
    const viewed = await request(c, 'memo')
    assert.equal(viewed.summary, '临时配置备忘\n已恢复设置')
    assert.match(viewed.evidence, /成功 0 次，失败 0 次/)
    const change = request(c, 'observe', { cursor: before.cursor })
    assert.equal((await request(c, 'forget')).removed, true)
    const after = await change
    assert.notEqual(before.cursor, after.cursor)
    assert.equal(after.hasMemo, false)
    assert.equal((await rpc(c, 'memo')).error.code, 'inactive')
    assert.equal(memo.record(c.id), null)
    assert.deepEqual(memo.record('memory-long'), other)
    await reload()
    c.agent.followup(user('另一项工作'))
    assert.equal((await settle(c)).kind, 'completed')
    assert.equal(c.requests.length, 4)
    assert.equal(c.requests[3].some(isMemo), false)
    pass('owner can inspect and delete one memo without revealing or affecting another session')
  }

  {
    // Corrupt only this test process's private temporary file.
    const original = fs.readFileSync(file, 'utf8')
    assert(Object.keys(JSON.parse(original).sessions).length > 0)
    const damaged = Buffer.from(original.trimEnd().slice(0, -1))
    fs.writeFileSync(file, damaged)
    assert.equal(memo.remember('new-session', { summary: '临时配置备忘：无' }), null)
    assert.equal(memo.read(), null)
    assert.equal(warnings.length, 1)
    assert.match(warnings[0], /Invalid cleanup memo file.*Backup:/)
    assert.deepEqual(fs.readFileSync(file), damaged)
    const names = backups()
    assert.equal(names.length, 1)
    assert.deepEqual(fs.readFileSync(join(scratch, names[0])), damaged)
    pass('J corrupt storage is preserved byte for byte with one matching backup')
  }
  console.log('Passed ' + passed + ' offline regression scenarios')
}

const watchdog = setTimeout(() => {
  console.error('Test stalled:', [...cases.keys()])
  process.exit(2)
}, 15000)
main().catch(error => {
  console.error(error)
  process.exitCode = 1
}).finally(async () => {
  for (const c of cases.values()) {
    c.resume.resolve()
    c.proceed?.resolve()
    for (const part of c.plan) part.release?.resolve()
  }
  await ctx.fiber.dispose()
  clearTimeout(watchdog)
})
