// Run with the installed DSH runtime (ELECTRON_RUN_AS_NODE=1 on Desktop).
// Exercises sending a steering message or a queued follow-up while paused,
// using the real AgentLoop, tool/session services, and an offline model.
const assert = require('node:assert/strict')
const { rmSync } = require('node:fs')
const { join } = require('node:path')
const { createRequire } = require('node:module')
const { setImmediate: tick } = require('node:timers/promises')
const load = createRequire(join(process.env.DSH_INSTALL_DIR, 'package.json'))
const dsh = name => load(`@deepseek-ai/dsh-${name}`)
const { Context } = load('@deepseek-ai/cordis')
const { SessionDataService, ArraySessionData } = dsh('session-data')
const { checkSessionLog } = dsh('session')
const { LlmAdapter, createUserMessage } = dsh('llm')

class Memory extends SessionDataService {
  async createData(header) {
    return new ArraySessionData(checkSessionLog(header.id, header, [], 0, 'snapshot'), this)
  }
}

const cases = new Map()
const deferred = () => Promise.withResolvers()
function makeCase(id) {
  const item = {
    id, calls: 0, outputs: 0, entered: [], gates: [], received: [], events: [],
  }
  for (let i = 0; i < 6; i++) {
    item.entered.push(deferred())
    item.gates.push(deferred())
  }
  cases.set(id, item)
  return item
}
const user = text => createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } })
function textOf(message) {
  return message.content.filter(block => block.type === 'text').map(block => block.text).join('')
}

class Offline extends LlmAdapter {
  async *stream({ sessionId, signal, messages }) {
    const item = cases.get(sessionId)
    const index = item.calls++
    item.received.push(messages)
    item.entered[index].resolve()
    await item.gates[index].promise
    signal.throwIfAborted()
    const text = `answer ${index + 1}`
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'text-delta', index: 0, text }
    yield { type: 'block-end', index: 0, block: { type: 'text', text } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

async function boot() {
  const memoryPath = join(process.cwd(), 'tests', `.memory-paused-${process.pid}.json`)
  rmSync(memoryPath, { force: true })
  process.env.BETTER_TASK_CONTROL_MEMORY_FILE = memoryPath
  const ctx = new Context()
  let handler
  ctx.provide('webServer', {})
  ctx.provide('workingDirectory', { ensure: async () => process.cwd(), set: async () => {} })
  ctx.provide('connection', { rpc: { handle(channel, fn) {
    assert.equal(channel, '/local-task-controls')
    handler = fn
  } } })
  const errors = []
  ctx.on('agent/error', ({ error }) => errors.push(error))
  for (const plugin of [Memory, 'session-store', 'session-projection', 'agent', 'llm', 'system-prompt',
    'tools', 'tool-registry-native', 'agent-loop', 'subagent', 'subagent-spawn-in-process']) {
    const entry = typeof plugin === 'string' ? dsh(plugin) : plugin
    await ctx.plugin(entry.default ?? entry).await()
  }
  const fiber = ctx.plugin(require('../index.js'))
  await fiber.await()
  assert.equal(typeof handler, 'function')
  ctx.llm.registerAdapter(['local'], new Offline())
  ctx.on('session/event', (session, event) => cases.get(session.id)?.events.push(event))
  ctx.on('agent/assistant-stream', ({ agent, frame }) => {
    if (frame?.type === 'chunk') cases.get(agent.id).outputs++
  })
  return { ctx, handler, fiber, errors, memoryPath }
}

async function scenario() {
  const { ctx, handler, errors, memoryPath } = await boot()
  const owner = { principal: { kind: 'owner' } }
  const abort = new AbortController()
  const rpc = (item, action, payload = {}) => handler(action, {
    sessionId: item.id, turn: 1, token: item.token, ...payload,
  }, abort.signal, owner)
  async function create(id) {
    const item = makeCase(id)
    const handle = await ctx.agents.create({ sessionId: id, agentOptions: { provider: 'local', model: 'sample' } })
    item.agent = handle.agent
    return item
  }
  async function pause(item) {
    const running = await rpc(item, 'state')
    assert(running.ok, JSON.stringify(running))
    assert.equal(running.value.phase, 'running')
    item.token = running.value.token
    const paused = await rpc(item, 'pause')
    assert(paused.ok, JSON.stringify(paused))
    assert.equal(paused.value.phase, 'paused')
    item.token = paused.value.token
    return paused.value.token
  }
  async function finish(item) {
    await item.agent.whenIdle()
    assert.equal(item.agent.status, 'idle')
    assert.deepEqual(errors, [])
  }
  async function runTests() {
    // Direct (next-step) input arrives while paused in a model stream.
    const direct = await create('direct-paused')
    direct.agent.followup(user('original request'))
    await direct.entered[0].promise
    const oldToken = await pause(direct)
    direct.gates[0].resolve()
    await tick()
    assert.equal(direct.outputs, 0)
    assert.equal(direct.calls, 1)
    const paused = (await rpc(direct, 'observe')).value
    assert.equal(paused.phase, 'paused')
    const pending = rpc(direct, 'observe', { cursor: paused.cursor })
    direct.agent.steer(user('new direct message'))
    const running = await rpc(direct, 'state')
    assert.equal(running.value.phase, 'running')
    assert.notEqual(running.value.token, oldToken)
    direct.token = running.value.token
    const observed = await pending
    assert.equal(observed.ok, true)
    assert.equal(observed.value.phase, 'running')
    const stale = await rpc(direct, 'resume', { token: oldToken })
    assert.equal(stale.error.code, 'stale')
    await direct.entered[1].promise
    direct.gates[1].resolve()
    await finish(direct)
    assert.equal(direct.calls, 2)
    assert(direct.outputs > 0)
    assert(direct.received[1].some(m => m.role === 'user' && textOf(m) === 'new direct message'))
    assert.equal(direct.events.filter(e => e.type === 'turn/end').length, 1)
    console.log('PASS direct input while paused resumes the same turn and notifies the control')

    // A queued follow-up remains parked until the user explicitly resumes.
    const queued = await create('queued-paused')
    queued.agent.followup(user('original queued test'))
    await queued.entered[0].promise
    await pause(queued)
    queued.gates[0].resolve()
    await tick()
    assert.equal(queued.outputs, 0)
    queued.agent.followup(user('waiting follow-up'))
    await tick()
    assert.equal(queued.calls, 1)
    assert.equal(queued.outputs, 0)
    assert.equal(queued.agent.inbox.nextTurn.length, 1)
    const stillPaused = await rpc(queued, 'state')
    assert.equal(stillPaused.value.phase, 'paused')
    queued.token = stillPaused.value.token
    const resumed = await rpc(queued, 'resume')
    assert.equal(resumed.value.phase, 'running')
    await queued.entered[1].promise
    queued.gates[1].resolve()
    await finish(queued)
    assert.equal(queued.calls, 2)
    assert(queued.received[1].some(m => m.role === 'user' && textOf(m) === 'waiting follow-up'))
    assert.equal(queued.events.filter(e => e.type === 'turn/end').length, 2)
    console.log('PASS queued follow-up does not auto-resume; explicit Continue preserves it')

    // Non-user input added to next-step never releases a pause gate.
    const internal = await create('internal-paused')
    internal.agent.followup(user('original internal test'))
    await internal.entered[0].promise
    await pause(internal)
    internal.gates[0].resolve()
    await tick()
    internal.agent.steer(createUserMessage({
      content: [{ type: 'text', text: 'internal context' }],
      source: { kind: 'agent-message', form: 'relay', senderSessionId: 'other' },
    }))
    await tick()
    assert.equal(internal.outputs, 0)
    assert.equal((await rpc(internal, 'state')).value.phase, 'paused')
    const internalResume = await rpc(internal, 'resume')
    assert.equal(internalResume.value.phase, 'running')
    await internal.entered[1].promise
    internal.gates[1].resolve()
    await finish(internal)
    assert.equal(internal.calls, 2)
    console.log('PASS internal next-step input does not release the pause')

    // Sending to a linked parent resumes the linked tree and clears linked state.
    const root = await create('linked-root')
    root.agent.followup(user('root original request'))
    await root.entered[0].promise
    const initial = (await rpc(root, 'observe')).value
    const linkedUpdate = rpc(root, 'observe', { cursor: initial.cursor })
    const child = makeCase('linked-child')
    child.activation = await ctx.subagents.startActivation({
      provider: 'spawn', parent: root.agent, childId: child.id, name: 'child',
      maxDepth: 3, label: 'child', delivery: 'caller', signal: abort.signal,
      prompt: [{ type: 'text', text: 'child original request' }],
    })
    child.agent = ctx.agents.get(child.id)
    await child.entered[0].promise
    const withChild = await linkedUpdate
    assert.equal(withChild.ok, true)
    assert.equal(withChild.value.children, 1)
    assert.equal(withChild.value.phase, 'running')
    root.token = withChild.value.token
    const linked = await rpc(root, 'link', { token: root.token, treeKey: withChild.value.treeKey })
    assert.equal(linked.ok, true)
    const pausedTree = (await rpc(root, 'observe')).value
    assert.equal(pausedTree.linked, true)
    assert.equal(pausedTree.parentLinked, true)
    assert.equal(pausedTree.phase, 'paused')
    const oldTreeToken = pausedTree.token
    root.agent.steer(user('resume linked work'))
    const afterSteer = (await rpc(root, 'observe')).value
    assert.equal(afterSteer.phase, 'running')
    assert.equal(afterSteer.linked, false)
    assert.notEqual(afterSteer.token, oldTreeToken)
    const staleTree = await rpc(root, 'unlink', { token: oldTreeToken, treeKey: pausedTree.treeKey })
    assert.equal(staleTree.error.code, 'stale')
    child.gates[0].resolve()
    root.gates[0].resolve()
    await root.entered[1].promise
    root.gates[1].resolve()
    await child.activation.result
    await finish(root)
    assert.equal(root.calls, 2)
    assert.equal(child.calls, 1)
    assert(child.outputs > 0)
    assert(root.received[1].some(m => m.role === 'user' && textOf(m) === 'resume linked work'))
    console.log('PASS direct input resumes a linked parent tree and rotates the old token')
  }
  try {
    await runTests()
  } finally {
    for (const item of cases.values()) {
      for (const gate of item.gates) gate.resolve()
    }
    await ctx.fiber.dispose()
    delete process.env.BETTER_TASK_CONTROL_MEMORY_FILE
    rmSync(memoryPath, { force: true })
  }
}

const watchdog = setTimeout(() => { console.error('Test stalled:', [...cases.keys()]); process.exit(1) }, 12000)
scenario().catch(error => { console.error(error); process.exitCode = 1 }).finally(() => clearTimeout(watchdog))
