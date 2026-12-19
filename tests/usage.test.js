import test from 'node:test'
import assert from 'node:assert/strict'
import { pricePolicy, usageProjection, UsageTracker, summarize } from '../usage.js'

const peak = '2026-12-21T01:00:00Z'
const off = '2026-12-20T01:00:00Z'
const defaultRoute = { provider: 'deepseek-official', model: 'deepseek-flash' }
const million = { inputTokens: 1e6, cacheReadTokens: 1e6, cacheWriteTokens: 1e6, outputTokens: 1e6,
  reasoningTokens: 500000, totalTokens: 4e6 }
const text = value => ({ type: 'text', text: value })
const chunk = usage => ({ type: 'chunk', chunk: { type: 'usage', usage } })
const answer = (usage, source = defaultRoute) => ({
  message: { source, content: [text('private-output')] }, usage,
})
function fixture(config = {}, time = peak, route = defaultRoute, cut = 0) {
  const projection = usageProjection(pricePolicy(config))
  const session = { header: { origin: 'user' }, state: projection.init(null, cut) }
  let seq = 0
  function feed(type, data = {}, at = time) {
    const event = { type, data: { turn: 1, ...data }, time: Date.parse(at), seq: ++seq }
    session.state = projection.apply(session.state, event)
    return event
  }
  feed('request/header', { header: { config: route, tools: [] } })
  feed('turn/start')
  feed('step/start')
  feed('user/message', { content: [text('private-input')] })
  return { session, projection, feed,
    report: () => projection.wire.viewSchema.parse(projection.wire.view(session.state)) }
}
function charge(time, config = {}, route = defaultRoute, usage = million) {
  const f = fixture(config, time, route)
  f.feed('assistant/message', answer(usage, route))
  return f.report()
}

test('Flash tariffs count disjoint cache buckets and do not charge reasoning a second time', () => {
  const bill = charge(peak)
  assert.equal(bill.cost, 12.04)
  assert.equal(bill.total, 4e6)
  assert.equal(bill.reasoning, 500000)
  assert.equal(bill.partial, false)
  assert.equal(charge(off).cost, 6.02)
  assert.equal(charge(off, { currency: 'USD' }).cost, .903)
  for (const model of ['deepseek-v4-flash', 'deepseek-v4-flash-vision-exp']) {
    assert.equal(charge(peak, {}, { provider: 'deepseek-account', model }).cost, 12.04)
  }
  const pro = { provider: 'deepseek-official', model: 'deepseek-v4-pro' }
  const proUsage = { ...million, cacheWriteTokens: 0, totalTokens: 3e6 }
  assert.equal(charge(off, {}, pro, proUsage).cost, 18.15)
  assert.equal(charge(off, { currency: 'USD' }, pro, proUsage).cost, 2.662)
})

test('Peak windows use China time and the start of each step, including holiday exclusions', () => {
  for (const [value, price] of [['00:59:59', 6.02], ['01:00:00', 12.04], ['03:59:59', 12.04],
    ['04:00:00', 6.02], ['06:00:00', 12.04], ['09:59:59', 12.04], ['10:00:00', 6.02]]) {
    assert.equal(charge('2026-12-21T' + value + 'Z').cost, price)
  }
  assert.equal(charge('2027-02-08T02:00:00Z').cost, 6.02)
  assert.equal(charge('2026-10-01T02:00:00Z').cost, 6.02)
  assert.equal(charge(peak, { offPeakDates: ['2026-12-21'] }).cost, 6.02)
  const f = fixture()
  f.feed('assistant/message', answer(million), '2026-12-21T04:01:00Z')
  assert.equal(f.report().cost, 12.04)
})

test('Routes use exact configured provider/model prices or show unknown, including a genuinely free model', () => {
  const third = { ...defaultRoute, provider: 'my-provider' }
  const config = { rates: [{ ...third, input: 2, cacheRead: .01, output: 7 }] }
  assert.equal(charge(peak, config, third).cost, 11.01)
  assert.equal(charge(peak, config).cost, 12.04)
  assert.equal(charge(off, { rates: [{ ...third, input: 0, output: 0 }] }, third).cost, 0)
  for (const v of [-1, '2', Infinity, NaN, null]) {
    const bill = charge(peak, { rates: [{ ...third, input: v, output: 7 }], budget: v }, third)
    assert.equal(bill.unpriced, 1)
    assert.equal(bill.limit, null)
    assert.equal(bill.cost, null)
    assert.equal(bill.partial, true)
    assert.equal(bill.overBudget, false)
  }
})

test('Each retry counts once, even with repeated stream counters, at its own price', () => {
  const f = fixture()
  f.feed('assistant/attempt', { stream: [chunk({ inputTokens: 20, outputTokens: 3 }), chunk(million)] })
  f.feed('llm/retry-started', {}, '2026-12-21T04:00:00Z')
  f.feed('assistant/message', { ...answer(million), stream: [chunk(million), chunk(million)] })
  assert.equal(f.report().calls, 2)
  assert.equal(f.report().cost, 18.06)
  assert.equal(f.report().rows.length, 1)
  assert.equal(f.report().total, 8e6)
  const old = f.report()
  f.feed('assistant/message', answer(million, { model: 'no-price', provider: 'other' }))
  assert.equal(f.report().unpriced, 1)
  assert.equal(f.report().partial, true)
  assert.equal(f.report().cost, old.cost)
  assert.equal(f.report().total, 12e6)
  assert.equal(old.rows.length, 1)
})

test('Unknown failed calls and unreconciled totals never masquerade as exact charges', () => {
  const f = fixture()
  f.feed('assistant/attempt', { stream: [] })
  assert.equal(f.report().missing, 1)
  assert.equal(f.report().cost, null)
  const other = fixture()
  other.feed('assistant/message', answer({ inputTokens: 2, outputTokens: 2, totalTokens: 20 }))
  assert.equal(other.report().total, 20)
  assert.equal(other.report().partial, true)
  assert.equal(other.report().cost, .00002)
  assert.equal(charge(peak, {}, defaultRoute, { inputTokens: 2, outputTokens: 2 }).partial, true)
})

test('Heuristic handles missing, empty, invalid and opaque samples without storing text', () => {
  for (const usage of [undefined, { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
    { ...million, reasoningTokens: 2e6 }, { ...million, inputTokens: -1 },
    { ...million, inputTokens: Number.MAX_SAFE_INTEGER }, { ...million, totalTokens: 1 }]) {
    const f = fixture()
    f.feed('assistant/message', { usage, message: { source: defaultRoute,
      content: [text('你好abcd'), { type: 'reasoning', text: '内部' }, { type: 'image' }] } })
    const bill = f.report()
    assert.equal(bill.estimated, 1)
    assert.equal(bill.partial, true)
    assert.equal(bill.output, 5)
    assert.equal(bill.reasoning, 2)
    assert.equal(bill.input, 8)
    const serialized = JSON.stringify(f.session.state)
    assert.doesNotMatch(serialized, /private|内部|你好/)
    assert.deepEqual(f.projection.stateSchema.parse(JSON.parse(serialized)), f.session.state)
    assert.throws(() => f.projection.stateSchema.parse({ ...f.session.state, context: -1 }))
  }
})

test('Fork ignores ancestor charges, resets per turn, and raw rows can be repriced after replay', () => {
  const f = fixture({}, peak, defaultRoute, 6)
  f.feed('assistant/message', answer(million))
  assert.equal(f.report(), null)
  f.feed('turn/start', { turn: 2 })
  f.feed('assistant/message', { turn: 2, ...answer(million) })
  assert.equal(f.report().turn, 2)
  assert.equal(f.report().total, 4e6)
  const bill = summarize(pricePolicy({ currency: 'USD' }), 2, f.session.state.rows)
  assert.equal(bill.cost, 1.806)
  f.feed('turn/start', { turn: 3 })
  assert.equal(f.report(), null)
})

test('Numeric live previews are discarded on settlement or cancellation and cannot trigger a pause', () => {
  const f = fixture()
  const agent = { session: f.session }
  const controls = { owners: new Map(), ending: () => false, current: () => assert.fail('No pause on transient preview') }
  const tracker = new UsageTracker({ stateOf: s => s.state },
    pricePolicy({ budget: 1e-8, pauseOnBudget: true }), controls, { notify() {} })
  tracker.observe(agent, { type: 'turn/start' })
  tracker.stream(agent, { type: 'start' })
  tracker.stream(agent, { type: 'chunk', chunk: { type: 'reasoning-delta', text: '一二三' } })
  const live = tracker.snapshot(agent).report
  assert.equal(live.streaming, true)
  assert.equal(live.reasoning, 3)
  assert.equal(live.estimated, 1)
  assert.equal(live.overBudget, true)
  tracker.beforeStep(agent)
  tracker.stream(agent, { type: 'end' })
  assert.equal(tracker.snapshot(agent).report, null)
  tracker.stream(agent, { type: 'start' })
  tracker.stream(agent, { type: 'chunk', chunk: { type: 'text-delta', text: 'private-output' } })
  tracker.observe(agent, f.feed('assistant/message', answer(million)))
  const bill = tracker.snapshot(agent).report
  assert.equal(bill.streaming, false)
  assert.equal(bill.estimated, 0)
  assert.equal(bill.total, 4e6)
  assert.equal(bill.calls, 1)
  assert.equal(bill.replayed, false)
  assert.equal(new UsageTracker({ stateOf: s => s.state }, pricePolicy(), controls, {}).snapshot(agent).report.replayed, true)
})

test('Child charges stay with the starting parent turn, including a late result after parent restart', () => {
  const parent = fixture(), child = fixture()
  const root = { session: parent.session }, local = { id: 'child', session: child.session }
  local.session.header.origin = 'subagent'
  const controls = { owners: new Map([[local, root]]) }
  const tracker = new UsageTracker({ stateOf: s => s.state }, pricePolicy(), controls, { notify() {} })
  tracker.observe(root, { type: 'turn/start' })
  tracker.observe(local, { type: 'turn/start' })
  tracker.observe(local, child.feed('assistant/message', answer(million)))
  tracker.observe(root, parent.feed('assistant/message', answer(million)))
  assert.equal(tracker.snapshot(root).report.rows.length, 2)
  assert.equal(tracker.snapshot(root).report.total, 8e6)
  tracker.observe(root, parent.feed('turn/start', { turn: 2 }))
  tracker.observe(local, child.feed('assistant/message', answer(million)))
  assert.equal(tracker.snapshot(root).report, null)
  tracker.observe(root, parent.feed('assistant/message', { turn: 2, ...answer(million) }))
  assert.equal(tracker.snapshot(root).report.total, 4e6)
})
