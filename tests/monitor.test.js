import assert from 'node:assert/strict'
import test from 'node:test'
import { ActivityMonitor, QUIET_MS } from '../monitor.js'
import { checkpoints, cleanupStatus, continueTask } from '../checkpoint.js'
import { CLEANUP_SOURCE, LIMITED } from '../controls.js'

function fixture() {
  const clock = { time: 1000 }
  const monitor = new ActivityMonitor(() => clock.time)
  const agent = { id: 'a' }
  const run = { phase: 'running', token: 'a1', turn: 1 }
  const controls = { current: () => run, trees: new Map(), agents: { get: () => agent } }
  const snap = () => monitor.snapshot(controls, agent).value
  const advance = (ms = QUIET_MS) => { clock.time += ms }
  snap()
  return { monitor, agent, run, controls, snap, advance }
}

test('no warning before two minutes; new output clears a warning and wakes the view', async () => {
  const { monitor, agent, controls, snap, advance } = fixture()
  advance(QUIET_MS - 1)
  assert.equal(snap().warning, null)
  advance(1)
  const stalled = snap()
  assert.equal(stalled.warning.minutes, 2)
  assert.equal(stalled.warning.tool, null)
  const change = monitor.observe(controls, agent, stalled.cursor, new AbortController().signal)
  monitor.progress(agent)
  assert.equal((await change).warning, null)
  assert.equal(monitor.listeners.size, 0)
  advance(QUIET_MS - 5)
  assert.equal(snap().warning, null)
})

test('pauses, approvals, questions, wait_agent and explicit job waits are not stalls', async () => {
  const { monitor, agent, run, snap, advance } = fixture()
  run.phase = 'paused'
  advance(10 * QUIET_MS)
  assert.equal(snap().warning, null)
  run.phase = 'running'
  monitor.progress(agent)
  async function waiting() {
    advance(3 * QUIET_MS)
    assert.equal(snap().warning, null)
  }
  await monitor.interaction(agent, waiting)
  for (const name of ['ask_user_question', 'wait_agent', 'job_output']) {
    await monitor.tool({ name, token: Symbol(), arguments: { wait: true }, agent }, waiting)
    assert.equal(snap().warning, null)
  }
  advance()
  assert(snap().warning)
})

test('silent tool reports its name only, never kills, and clears on settlement', async () => {
  const { monitor, agent, snap, advance } = fixture()
  const signal = new AbortController().signal
  const value = await monitor.tool({ agent, name: 'pwsh', arguments: { private: 'secret' }, token: Symbol(), signal }, async () => {
    advance(3 * QUIET_MS)
    assert.equal(snap().warning.tool, 'pwsh')
    assert(!JSON.stringify(snap()).includes('secret'))
    assert.equal(signal.aborted, false)
    return 42
  })
  assert.equal(value, 42)
  assert.equal(snap().warning, null)
})

test('disconnection and disposal remove pending reads without cancelling work', async () => {
  const { monitor, agent, controls, snap } = fixture()
  const client = new AbortController()
  const first = monitor.observe(controls, agent, snap().cursor, client.signal)
  const second = monitor.observe(controls, agent, snap().cursor, new AbortController().signal)
  client.abort()
  assert.equal(await first, null)
  assert.equal(monitor.listeners.get(agent).size, 1)
  monitor.dispose()
  assert.equal(await second, null)
  assert.equal(monitor.listeners.size, 0)
})

test('concurrent tools do not single out an arbitrary culprit', async () => {
  const { monitor, agent, snap, advance } = fixture()
  await monitor.tool({ agent, name: 'first', token: Symbol() }, () =>
    monitor.tool({ agent, name: 'second', token: Symbol() }, async () => {
      advance()
      assert.equal(snap().warning.tool, null)
    }))
  assert.equal(snap().warning, null)
})

function replay(kind, cut = 0) {
  const events = [
    ['turn/start', { turn: 1 }],
    ['user/message', { source: { kind: 'user' } }],
    ['assistant/attempt', { stream: [] }],
    ['turn/end', { turn: 1, reason: { kind, error: { code: 'AUTH' } } }],
  ]
  return events.reduce((s, [type, data], seq) => checkpoints.apply(s, { type, data, seq, surfaceOp: 'append' }),
    checkpoints.init({ createdAt: 123 }, cut))
}

test('projection replays interrupted and length-limited work, not forks, completed tasks or policy failures', () => {
  for (const kind of ['interrupted', 'max-tokens']) {
    const state = checkpoints.stateSchema.parse(JSON.parse(JSON.stringify(replay(kind))))
    assert.deepEqual(checkpoints.wire.view(state), { created: 123, end: 3, turn: 1, kind })
    assert.equal(checkpoints.wire.view(replay(kind, 4)), null)
  }
  for (const kind of ['forked', 'completed', 'error', 'blocked']) assert.equal(checkpoints.wire.view(replay(kind)), null)
  assert.throws(() => checkpoints.stateSchema.parse({ cut: -1 }))
})

test('explicit cold recovery uses the resolver and never copies hidden model or tool data', async () => {
  const saved = replay('interrupted')
  let active, message
  const agent = {
    id: 'a', status: 'idle', inbox: { nextTurn: [], nextStep: [] },
    session: { header: {}, eventAt: () => ({ type: 'assistant/attempt', data: { stream: [
      { type: 'reasoning-chunks', texts: ['hidden'] }, { type: 'tool-call-chunks', args: ['secret'] },
      { type: 'text-chunks', texts: ['visible'] },
    ] } }) },
    runMaintenance: fn => fn(), followup: m => { message = m },
  }
  const ctx = { agents: { get: () => active }, get: key => {
    assert.equal(key, 'sessionController')
    return { resolveAgent: async () => ({ agent: active = agent }) }
  } }
  const result = await continueTask(ctx, { stateOf: () => saved }, { ...saved.point, sessionId: 'a' }, new AbortController().signal)
  assert(result.ok)
  assert.match(message.content[0].text, /visible/)
  assert.doesNotMatch(message.content[0].text, /hidden|secret/)
})

test('queued cleanup truncation retains a cleanup-only point after projection serialization', () => {
  const events = [
    ['turn/start', { turn: 2 }],
    ['user/message', { source: { kind: 'user' } }],
    ['user/message', { source: { kind: CLEANUP_SOURCE } }],
    ['assistant/message', { message: { content: [{ type: 'text', text: 'partial' }] } }],
    ['turn/end', { turn: 2, reason: { kind: 'aborted', reason: { kind: 'hook', reason: LIMITED } } }],
  ]
  const state = events.reduce((s, [type, data], seq) =>
    checkpoints.apply(s, { type, data, seq, surfaceOp: 'append' }), checkpoints.init({ createdAt: 13 }, 0))
  const cached = checkpoints.stateSchema.parse(JSON.parse(JSON.stringify(state)))
  assert.deepEqual(checkpoints.wire.viewSchema.parse(cached.point),
    { end: 4, created: 13, turn: 2, kind: 'max-tokens', cleanup: true })
  assert.equal(checkpoints.apply(cached, { type: 'turn/start', seq: 5, data: { turn: 3 } }).cleanup, false)
})

test('cleanup intent survives marker removal and pre-admission abort, including legacy event replay', () => {
  const marker = { kind: CLEANUP_SOURCE, mode: 'graceful' }
  for (const source of [marker, { ...marker, turn: 2, start: 10 }]) {
    let state = checkpoints.init({ createdAt: 21 }, 10)
    let seq = 10
    function emit(type, data) {
      state = checkpoints.apply(state, { type, seq: seq++, data, surfaceOp: 'append' })
      state = checkpoints.stateSchema.parse(JSON.parse(JSON.stringify(state)))
    }
    emit('turn/start', { turn: 2 })
    emit('user/message', { source: { kind: 'user' } })
    emit('agent/inbox/spliced', { target: 'next-step', inserted: [{ source, content: ['private'] }] })
    emit('assistant/message', { message: { content: [{ type: 'text', text: 'ordinary response' }] } })
    emit('agent/inbox/spliced', { target: 'next-step', inserted: [], removedCount: 1, outcome: 'canceled' })
    emit('turn/end', { turn: 2, reason: { kind: 'aborted', reason: { kind: 'user' } } })
    assert.deepEqual(checkpoints.wire.view(state), { turn: 2, end: 15, kind: 'aborted', created: 21, cleanup: true })
    assert.doesNotMatch(JSON.stringify(state), /private|ordinary response/)
    emit('turn/start', { turn: 3 })
    emit('user/message', { source: { kind: 'user' } })
    emit('turn/end', { turn: 3, reason: { kind: 'interrupted' } })
    assert.deepEqual(state.point, { turn: 3, end: 18, kind: 'interrupted', created: 21 })
  }
})

test('stale, returned and queue wake markers never turn a normal checkpoint into cleanup', () => {
  let state = checkpoints.init({ createdAt: 10 }, 0)
  const marker = { kind: CLEANUP_SOURCE, mode: 'graceful', turn: 1, start: 0 }
  const events = [
    ['turn/start', { turn: 1 }],
    ['user/message', { source: { kind: 'user' } }],
    ['agent/inbox/spliced', { target: 'next-step', inserted: [{ source: { ...marker, turn: 2 } }] }],
    ['agent/inbox/spliced', { target: 'next-step', inserted: [{ source: { ...marker, start: 123 } }] }],
    ['agent/inbox/spliced', { target: 'next-step', inserted: [{ source: { kind: CLEANUP_SOURCE, mode: 'wake' } }] }],
    ['agent/inbox/spliced', { target: 'next-turn', inserted: [{ source: marker }] }],
    ['turn/end', { turn: 1, reason: { kind: 'error', error: { code: 'TRANSPORT' } } }],
  ]
  for (const [seq, [type, data]] of events.entries()) {
    state = checkpoints.apply(state, { type, data, seq, surfaceOp: 'append' })
  }
  assert.deepEqual(state.point, { turn: 1, created: 10, end: 6, kind: 'error' })
})

test('a v2 projection state and an already delivered cleanup still preserve answer semantics', () => {
  const oldState = { cut: 0, created: 12, turn: 5, admitted: true, answered: true,
    cleanup: true, attempt: null, point: null }
  const parsed = checkpoints.stateSchema.parse(oldState)
  assert.equal(parsed.started, true)
  const end = { type: 'turn/end', seq: 8, data: { turn: 5, reason: { kind: 'aborted', reason: { kind: 'user' } } } }
  assert.equal(checkpoints.apply(parsed, end).point, null)
  const recoverable = checkpoints.apply({ ...parsed, answered: false }, end)
  assert.deepEqual(recoverable.point, { created: 12, turn: 5, end: 8, kind: 'aborted', cleanup: true })
})

test('cleanup report excludes the original task and later steering, hides payloads and resets on the next turn', () => {
  let state = cleanupStatus.init({}, 0), seq = 0
  function emit(type, data) {
    state = cleanupStatus.apply(state, { type, data, seq: seq++, surfaceOp: 'append' })
    state = cleanupStatus.stateSchema.parse(JSON.parse(JSON.stringify(state)))
    return cleanupStatus.wire.viewSchema.parse(cleanupStatus.wire.view(state))
  }
  emit('turn/start', { turn: 1 })
  emit('tool/result', { message: { isError: true } })
  emit('user/message', { source: { kind: CLEANUP_SOURCE } })
  emit('tool/result', { message: { isError: false, content: ['private'] } })
  assert.equal(emit('tool/result', { message: { isError: true } }), null)
  emit('assistant/message', { message: { content: [{ type: 'text', text: 'finished' }] } })
  emit('tool/result', { message: { isError: true } })
  assert.deepEqual(emit('turn/end', { reason: { kind: 'completed' } }), { end: 7, succeeded: 1, failed: 1 })
  assert.equal(emit('turn/start', { turn: 2 }), null)
})
