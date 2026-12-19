// Run with the installed DSH runtime (ELECTRON_RUN_AS_NODE=1 on Desktop).
// Verifies graceful finish gives the model an explicit wrap-up step and lets
// it call tools to restore temporary state before the turn ends.
const assert = require('node:assert/strict')
const { existsSync, rmSync } = require('node:fs')
const { join } = require('node:path')
const { createRequire } = require('node:module')
const load = createRequire(join(process.env.DSH_INSTALL_DIR, 'package.json'))
const dsh = name => load(`@deepseek-ai/dsh-${name}`)
const { Context } = load('@deepseek-ai/cordis')
const { SessionDataService, ArraySessionData } = dsh('session-data')
const { checkSessionLog } = dsh('session')
const { LlmAdapter, createUserMessage } = dsh('llm')
const { cleanupInstruction, CLEANUP_SOURCE } = require('../controls.js')
const { CleanupMemory, MEMORY_SOURCE, memoryInstruction } = require('../memory.js')

class Memory extends SessionDataService {
  async createData(header) {
    return new ArraySessionData(checkSessionLog(header.id, header, [], 0, 'snapshot'), this)
  }
}

const cases = new Map()
const deferred = () => Promise.withResolvers()
const user = text => createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } })
const gateway = { value: 'temporary-debug', changes: 0 }

class Offline extends LlmAdapter {
  async *stream({ sessionId, signal, messages }) {
    const run = cases.get(sessionId)
    const call = ++run.calls
    run.received = messages
    if (run.memoryNext) {
      const serialized = JSON.stringify(messages)
      run.sawMemo = serialized.includes('本对话上次环境收尾备忘')
        && serialized.includes('temporary-debug')
        && serialized.includes('临时配置备忘')
      const text = '新对话正常执行。'
      yield { type: 'block-start', index: 0, blockType: 'text' }
      yield { type: 'text-delta', index: 0, text }
      yield { type: 'block-end', index: 0, block: { type: 'text', text } }
      yield { type: 'finish', reason: { kind: 'stop' } }
      return
    }
    if (call === 1) {
      run.entered.resolve()
      await run.gate.promise
      signal.throwIfAborted()
      const text = '正在调试网关配置…'
      yield { type: 'block-start', index: 0, blockType: 'text' }
      yield { type: 'text-delta', index: 0, text }
      yield { type: 'block-end', index: 0, block: { type: 'text', text } }
      yield { type: 'finish', reason: { kind: 'stop' } }
      return
    }
    if (call === 2) {
      run.cleanupAsked = JSON.stringify(messages).includes('直接进入收尾阶段')
      yield { type: 'block-start', index: 0, blockType: 'tool-call' }
      yield { type: 'tool-call-delta', index: 0, id: 'restore-1', name: 'restore_gateway', argumentsDelta: '{}' }
      yield { type: 'block-end', index: 0, block: { type: 'tool-call', id: 'restore-1', name: 'restore_gateway', arguments: '{}' } }
      yield { type: 'finish', reason: { kind: 'tool-calls' } }
      return
    }
    if (call === 3) {
      run.finalGateway = gateway.value
      run.toolResultSeen = JSON.stringify(messages).includes('gateway restored')
      const text = '网关临时配置已恢复为原配置，项目文件保留。\n\n'
        + '临时配置备忘：\n'
        + '- 网关：临时值 temporary-debug，已恢复为 original\n'
        + '- 临时服务：无\n'
        + '- 下次继续类似调试时，需要重新把网关设为临时值 temporary-debug'
      yield { type: 'block-start', index: 0, blockType: 'text' }
      yield { type: 'text-delta', index: 0, text }
      yield { type: 'block-end', index: 0, block: { type: 'text', text } }
      yield { type: 'finish', reason: { kind: 'stop' } }
      return
    }
    throw Error(`unexpected model call ${call}`)
  }
}

async function main() {
  for (const word of ['正常使用设备', '网关', '后台进程', '不要删除', '任务成果']) {
    assert.match(cleanupInstruction('zh'), new RegExp(word))
  }
  for (const word of ['normal use of the device', 'gateway', 'background processes', 'Do not undo task results or delete files', 'Keep task deliverables']) {
    assert.match(cleanupInstruction('en'), new RegExp(word))
  }
  assert.match(cleanupInstruction('zh'), /用户明确要求/)
  assert.match(cleanupInstruction('zh'), /临时配置备忘/)
  assert.match(cleanupInstruction('en'), /Temporary configuration memo/)
  const workspace = process.cwd()
  const memoryPath = join(workspace, 'tests', `.memory-cleanup-${process.pid}.json`)
  rmSync(memoryPath, { force: true })
  process.env.BETTER_TASK_CONTROL_MEMORY_FILE = memoryPath
  const ctx = new Context()
  let handler
  ctx.provide('webServer', {})
  ctx.provide('connection', { rpc: { handle(channel, fn) {
    assert.equal(channel, '/local-task-controls')
    handler = fn
  } } })
  const own = { principal: { kind: 'owner' } }
  const abort = new AbortController()
  const errors = []
  ctx.on('agent/error', ({ error }) => errors.push(error))
  try {
    for (const plugin of [Memory, 'session-store', 'session-projection', 'agent', 'llm', 'system-prompt',
      'tools', 'tool-registry-native', 'agent-loop']) {
      const entry = typeof plugin === 'string' ? dsh(plugin) : plugin
      await ctx.plugin(entry.default ?? entry).await()
    }
    const fiber = ctx.plugin(require('../index.js'))
    await fiber.await()
    ctx.llm.registerAdapter(['local'], new Offline())
    ctx.tools.register({
      name: 'restore_gateway', description: 'Restore a temporary gateway setting',
      parameters: { type: 'object', properties: {} },
      output: { schema: { type: 'string' }, render: (_, text) => [{ type: 'text', text }] },
      async execute(_, { agent }) {
        const run = cases.get(agent.id)
        run.toolCalls = (run.toolCalls ?? 0) + 1
        gateway.value = 'original'
        gateway.changes++
        return 'gateway restored'
      },
    })
    const run = {
      calls: 0, toolCalls: 0, events: [],
      entered: deferred(), gate: deferred(),
    }
    cases.set('cleanup-demo', run)
    const handle = await ctx.agents.create({
      sessionId: 'cleanup-demo', agentOptions: { provider: 'local', model: 'sample' }, meta: { cwd: workspace },
    })
    const agent = handle.agent
    ctx.on('session/event', (session, event) => {
      if (session === agent.session) run.events.push(event)
    })
    const rpc = (action, payload = {}) => handler(action, {
      sessionId: agent.id, ...payload,
    }, abort.signal, own)
    agent.followup(user('把网关改成临时值，继续调试。'))
    await run.entered.promise
    const running = await rpc('observe')
    assert.equal(running.ok, true)
    assert.equal(running.value.phase, 'running')
    const observed = rpc('observe', { cursor: running.value.cursor })
    const finished = await rpc('finish', { turn: 1, token: running.value.token, language: 'zh' })
    assert.equal(finished.ok, true)
    assert.equal(finished.value.phase, 'finishing')
    const changed = await observed
    assert.equal(changed.ok, true)
    assert.equal(changed.value.phase, 'finishing')
    assert.equal(gateway.value, 'temporary-debug')
    run.gate.resolve()
    await agent.whenIdle()
    assert.equal(agent.status, 'idle')
    assert.equal(run.calls, 3)
    assert.equal(run.cleanupAsked, true)
    assert.equal(run.toolCalls, 1)
    assert.equal(gateway.value, 'original')
    assert.equal(gateway.changes, 1)
    assert.equal(run.finalGateway, 'original')
    assert.equal(run.toolResultSeen, true)
    assert.equal(run.events.filter(e => e.type === 'turn/end').length, 1)
    assert.equal(run.events.find(e => e.type === 'turn/end').data.reason.kind, 'completed')
    assert.equal(ctx.sessionProjections.getProjections(agent.session, ['localTaskCheckpoint']).values.localTaskCheckpoint, null)
    const injected = run.events.find(e => e.type === 'user/message' && e.data.source.kind === CLEANUP_SOURCE)
    assert(injected)
    assert.notEqual(injected.data.source.kind, 'user')
    assert.equal(existsSync(memoryPath), true)
    const saved = new CleanupMemory(memoryPath).record('cleanup-demo')
    assert(saved)
    assert.match(saved.summary, /临时配置备忘/)
    assert.match(saved.summary, /temporary-debug/)
    assert.match(saved.summary, /已恢复为 original/)
    assert.deepEqual(saved.evidence, { succeeded: 1, failed: 0 })
    const status = ctx.sessionProjections.getProjections(agent.session, ['localTaskCleanupStatus']).values.localTaskCleanupStatus
    assert.deepEqual(status, { end: run.events.find(e => e.type === 'turn/end').seq, succeeded: 1, failed: 0 })
    assert.match(memoryInstruction(saved, 'zh'), /只用于本对话/)
    assert.equal(new CleanupMemory(memoryPath).record('cleanup-next'), null)

    const nextRun = { calls: 0, memoryNext: true }
    cases.set('cleanup-next', nextRun)
    const nextEvents = []
    ctx.on('session/event', (session, event) => {
      if (session.id === 'cleanup-next') nextEvents.push(event)
    })
    const nextHandle = await ctx.agents.create({
      sessionId: 'cleanup-next', agentOptions: { provider: 'local', model: 'sample' }, meta: { cwd: workspace },
    })
    nextHandle.agent.followup(user('继续上次的网关调试'))
    await nextHandle.agent.whenIdle()
    assert.equal(nextRun.calls, 1)
    assert.equal(nextRun.sawMemo, false)
    assert.equal(nextEvents.some(e => e.type === 'user/message' && e.data.source.kind === MEMORY_SOURCE), false)
    assert.equal(nextHandle.agent.inbox.nextStep.some(m => m.source.kind === MEMORY_SOURCE), false)

    // Reload never enqueues a standalone model request. Attach the memo
    // exactly once alongside the next request for its own session.
    await fiber.dispose()
    const fiber2 = ctx.plugin(require('../index.js'))
    await fiber2.await()
    assert.equal(handle.agent.inbox.nextStep.length, 0)
    assert.equal(nextHandle.agent.inbox.nextStep.some(m => m.source.kind === MEMORY_SOURCE), false)
    run.memoryNext = true
    agent.followup(user('下一项任务'))
    await agent.whenIdle()
    assert.equal(run.calls, 4)
    assert.equal(run.sawMemo, true)
    assert.equal(run.events.filter(e => e.type === 'user/message' && e.data.source.memoryId === saved.id).length, 1)
    await fiber2.dispose()
    assert.deepEqual(errors, [])
    console.log('PASS graceful finish saves a session-scoped memo; only that conversation reloads it')

    // An installation with local storage disabled must leave existing data
    // untouched and must not attach any previous record to a model request.
    const storage = new CleanupMemory(memoryPath)
    const old = storage.remember('cleanup-next', { summary: '临时配置备忘：temporary-debug' })
    const disabled = ctx.plugin(require('../index.js'), { memoryEnabled: false, quietMinutes: 1 })
    await disabled.await()
    nextHandle.agent.followup(user('不加载之前的配置'))
    await nextHandle.agent.whenIdle()
    assert.equal(nextRun.sawMemo, false)
    assert.equal(nextEvents.some(e => e.type === 'user/message' && e.data.source.kind === MEMORY_SOURCE), false)
    assert.equal((await rpc('memo')).error.code, 'inactive')
    const plain = { calls: 0, entered: deferred(), gate: deferred(), toolCalls: 0 }
    cases.set('write-disabled', plain)
    const fresh = await ctx.agents.create({
      sessionId: 'write-disabled', agentOptions: { provider: 'local', model: 'sample' },
    })
    fresh.agent.followup(user('离线调试'))
    await plain.entered.promise
    const view = await rpc('observe', { sessionId: 'write-disabled' })
    assert((await rpc('finish', { sessionId: 'write-disabled', ...view.value })).ok)
    plain.gate.resolve()
    await fresh.agent.whenIdle()
    assert.equal(plain.calls, 3)
    assert.equal(storage.record('write-disabled'), null)
    assert.deepEqual(storage.record('cleanup-next'), old)
    assert.deepEqual(errors, [])
    await disabled.dispose()
    console.log('PASS disabled memory neither reads records into conversation nor saves new ones')
  } finally {
    for (const run of cases.values()) run.gate?.resolve()
    await ctx.fiber.dispose()
    delete process.env.BETTER_TASK_CONTROL_MEMORY_FILE
    rmSync(memoryPath, { force: true })
  }
}

const watchdog = setTimeout(() => { console.error('Test stalled:', [...cases.keys()]); process.exit(1) }, 12000)
main().catch(error => { console.error(error); process.exitCode = 1 }).finally(() => clearTimeout(watchdog))
