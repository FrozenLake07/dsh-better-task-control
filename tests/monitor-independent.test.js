import assert from 'node:assert/strict'
import test from 'node:test'
import { ActivityMonitor, QUIET_MS } from '../monitor.js'

const minute = 60_000

function fixture(quietMs) {
  let now = 100
  const monitor = new ActivityMonitor(() => now, quietMs)
  const parent = { id: 'parent', phase: 'running', token: 'root-run', turn: 1 }
  const child = { id: 'private-child-id', phase: 'running', token: 'private-child-token', turn: 1 }
  const tree = { key: 'team', children: new Set([child]), membersPaused: new Set(), linked: false }
  const controls = {
    agents: new Map([[parent.id, parent], [child.id, child]]),
    current: member => member.phase === 'idle' ? undefined : member,
    trees: new Map([[parent, tree]]),
  }
  const snapshot = () => monitor.snapshot(controls, parent)
  const observe = signal => monitor.observe(controls, parent, snapshot().value.cursor, signal ?? new AbortController().signal)
  const advance = (ms = QUIET_MS) => { now += ms }
  snapshot()
  return { monitor, parent, child, controls, tree, snapshot, observe, advance }
}

test('timeout is configurable within one to sixty minutes, invalid values default to two', () => {
  for (const [setting, expected] of [[-10, minute], [minute, minute], [3 * minute, 3 * minute],
    [80 * minute, 60 * minute], [NaN, QUIET_MS], [undefined, QUIET_MS]]) {
    const { advance, snapshot } = fixture(setting)
    advance(expected - 1)
    assert.equal(snapshot().delay, 1)
    assert.equal(snapshot().value.warning, null)
    advance(1)
    assert.equal(snapshot().value.warning.minutes, expected / minute)
  }
})

test('continuous child output and team notifications cannot reset the parent clock', () => {
  const { monitor, parent, child, advance, snapshot } = fixture()
  for (let i = 0; i < 12; i++) {
    advance(10_000)
    monitor.progress(child)
    monitor.notify(parent)
  }
  assert.equal(snapshot().value.warning.scope, 'parent')
  monitor.progress(parent)
  assert.equal(snapshot().value.warning, null)
})

test('child silence survives parent activity and child output wakes the parent read', async () => {
  const { monitor, parent, child, advance, snapshot, observe } = fixture()
  advance()
  monitor.progress(parent)
  const value = snapshot().value
  assert.equal(value.warning.scope, 'child')
  assert.doesNotMatch(JSON.stringify(value), /private-child/)
  const update = observe()
  monitor.progress(child)
  assert.equal(monitor.listeners.size, 0)
  assert.equal((await update).warning, null)
})

test('waiting, paused or idle parent still sees independent child tools, which clear on completion', async () => {
  const { monitor, parent, child, advance, snapshot, observe } = fixture()
  let update
  await monitor.tool({ agent: parent, name: 'wait_agent' }, () =>
    monitor.tool({ agent: child, name: 'pwsh', arguments: { cmd: 'private-command' }, token: 'private-token' }, async () => {
      advance()
      for (const phase of ['running', 'paused', 'idle']) {
        parent.phase = phase
        const value = snapshot().value
        assert.equal(value.warning.scope, 'child')
        assert.equal(value.warning.tool, 'pwsh')
        assert.doesNotMatch(JSON.stringify(value), /private-/)
      }
      update = observe()
    }))
  assert.equal(monitor.listeners.size, 0)
  assert.equal((await update).warning, null)
})

test('a parallel wait and short tool calls cannot hide a silent invocation', async () => {
  const { monitor, parent, child, advance, snapshot } = fixture()
  child.phase = 'paused'
  await monitor.tool({ agent: parent, name: 'slow' }, () =>
    monitor.tool({ agent: parent, name: 'wait_agent' }, async () => {
      advance(QUIET_MS - 10)
      await monitor.tool({ agent: parent, name: 'fast' }, async () => {
        assert.equal(snapshot().delay, 10)
        advance(10)
        assert.equal(snapshot().value.warning.tool, 'slow')
      })
      monitor.progress(parent)
      assert.equal(snapshot().value.warning.tool, 'slow')
      await monitor.tool({ agent: parent, name: 'another' }, async () => {
        advance()
        const warning = snapshot().value.warning
        assert.equal(warning.toolCount, 2)
        assert.equal(warning.tool, null)
      })
      assert.equal(snapshot().value.warning.tool, 'slow')
    }))
  assert.equal(snapshot().value.warning, null)
})

test('pause duration is excluded from tool time and simultaneous stalls have distinct ids', async () => {
  const { monitor, parent, child, advance, snapshot } = fixture()
  await monitor.tool({ agent: child, name: 'compile' }, async () => {
    child.phase = 'paused'
    monitor.phaseChanged(child)
    advance(6 * minute)
    assert.equal(snapshot().value.warning.scope, 'parent')
    child.phase = 'running'
    monitor.phaseChanged(child)
    monitor.progress(parent)
    assert.equal(snapshot().value.warning, null)
    advance()
    const first = snapshot().value.warning
    monitor.progress(parent)
    const second = snapshot().value.warning
    assert.equal(first.scope, 'parent')
    assert.equal(second.scope, 'child')
    assert.equal(first.since, second.since)
    assert.notEqual(first.id, second.id)
  })
})

test('pending reads release all member subscriptions on detach, cancellation and disposal', async () => {
  const { monitor, parent, child, tree, observe } = fixture()
  const client = new AbortController()
  const cancelled = observe(client.signal)
  const changed = observe()
  client.abort()
  assert.equal(await cancelled, null)
  assert.equal(monitor.listeners.get(child).size, 1)
  tree.children.delete(child)
  monitor.notify(parent)
  assert.equal((await changed).children, 0)
  assert.equal(monitor.listeners.size, 0)
  tree.children.add(child)
  const closed = observe()
  monitor.dispose()
  assert.equal(await closed, null)
  assert.equal(monitor.listeners.size, 0)
})

test('an old tool settling after reset cannot refresh the next turn', async () => {
  const { monitor, parent, child, advance, snapshot } = fixture()
  child.phase = 'idle'
  await monitor.tool({ agent: parent, name: 'old' }, async () => {
    monitor.reset(parent)
    monitor.progress(parent)
    advance()
  })
  assert.equal(snapshot().value.warning.scope, 'parent')
  assert.equal(snapshot().value.warning.tool, null)
})

test('memo changes refresh the cursor without revealing memo text', async () => {
  const { monitor, controls, parent, snapshot, observe } = fixture()
  const before = snapshot().value
  assert.equal(before.hasMemo, false)
  const change = observe()
  controls.hasMemo = member => member === parent
  monitor.notify(parent)
  const after = await change
  assert.equal(after.hasMemo, true)
  assert.notEqual(after.cursor, before.cursor)
})
