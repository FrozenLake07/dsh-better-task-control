import test from 'node:test'
import assert from 'node:assert/strict'
import { CLEANUP_SOURCE, PARKED, TaskControls } from '../controls.js'
import { checkpoints, cleanupStatus, continueTask } from '../checkpoint.js'

function setup() {
  const all = new Map()
  const controls = new TaskControls({
    get: id => all.get(id),
    turnBoundaryOf: session => ({ lastTurn: 1, openTurnStartSeq: session.start }),
  })
  function add(id, parent) {
    const agent = {
      id, status: 'running', session: { start: 0, header: { origin: parent ? 'subagent' : 'user' } },
      inserted: [], stopped: [],
      inbox: {
        nextStep: [], nextTurn: [],
        splice(target, i, n, items) {
          return (target === 'next-step' ? this.nextStep : this.nextTurn).splice(i, n, ...items)
        },
        remove(id) {
          for (const queue of [this.nextStep, this.nextTurn]) {
            const i = queue.findIndex(m => m.id === id)
            if (i >= 0) { queue.splice(i, 1); return true }
          }
          return false
        },
      },
      inject(message) { this.inserted.push(message); this.inbox.nextStep.push(message) },
      cancel(reason, options) { this.stopped.push({ reason, options }) },
    }
    all.set(id, agent)
    if (parent) controls.attach(agent, { rootOf: () => parent })
    return agent
  }
  const root = add('main')
  return { add, controls, root }
}

const original = { id: 'request', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'task' }] }
const automatic = autoExit => ({ id: 'exit', source: { kind: CLEANUP_SOURCE, mode: 'graceful', start: 0, turn: 1, autoExit } })
const answer = text => ({ message: { content: [{ type: 'text', text }] } })
const tool = { message: { content: [{ type: 'tool-call' }] } }
const returned = message => ({ type: 'user/message', data: message, surfaceOp: 'append' })

test('automatic exit is limited to the current running parent and interrupts only its live local team', () => {
  const { root, controls, add } = setup()
  const first = add('first', root)
  const other = add('other')
  const sibling = add('other-child', other)
  assert.equal(controls.finishForBalance(first).ok, false)
  assert.equal(controls.finishForBalance({ ...root }).ok, false)
  const run = controls.current(root)
  controls.transition(root, run, 'paused')
  assert.equal(controls.finishForBalance(root).ok, false)
  assert.equal(root.inserted.length, 0)
  controls.transition(root, run, 'running')
  root.inbox.nextStep.push(original)
  assert.equal(controls.finishForBalance(root).value.phase, 'finishing')
  assert.equal(controls.finishForBalance(root).ok, false)
  assert.equal(root.inserted.length, 1)
  assert.equal(root.inserted[0].source.autoExit, 'low')
  assert.deepEqual(root.inbox.nextTurn, [original])
  assert.equal(first.stopped.length, 1)
  assert.equal(first.stopped[0].reason.kind, 'parent')
  const late = add('late', root)
  assert.equal(late.stopped.length, 1)
  assert.equal(late.stopped[0].options.keepInbox, true)
  late.inbox.nextTurn.push({ id: 'boot', source: { kind: 'agent-message' } }, original)
  const steer = { ...original, id: 'steer' }
  late.inbox.nextStep.push({ id: 'notice', source: { kind: 'subagent-settled' } }, steer)
  controls.detach(late)
  assert.deepEqual(late.inbox.nextTurn, [original])
  assert.deepEqual(late.inbox.nextStep, [steer])
  assert.deepEqual(root.inbox.nextTurn, [original])
  assert.equal(sibling.stopped.length + other.stopped.length, 0)
  controls.release(root, { kind: 'completed' })
  root.session.start++
  assert.equal(add('next-turn', root).stopped.length, 0)
})

test('low funds on the first step block tools even after admission and prevent a rejection loop', () => {
  const { root, controls } = setup()
  controls.finishForBalance(root)
  const [before, marker] = controls.prepareMessages(root, 1, [original], 1)
  assert.equal(before, original)
  assert.match(marker.content[0].text, /余额.*自动收尾.*绝不启动原任务/)
  assert.doesNotMatch(marker.content[0].text, /用户选择|[0-9]/)
  controls.observeEvent(root, returned(marker))
  assert.equal(controls.blocksTool(root), true)
  controls.observeEvent(root, { type: 'assistant/message', data: tool })
  assert.equal(controls.finishCleanupAtStepEnd(root), true)
  assert.equal(root.stopped.length, 1)
  assert.equal(root.stopped[0].options.keepInbox, true)
  assert.equal(controls.takeCleanupMemo(root, { kind: 'completed' }), null)
})

test('budget wrap-up after work started permits cleanup tools while blocking undispatched original work', () => {
  const { root, controls } = setup()
  assert.equal(controls.finishForBalance(root, 'en', false, 'budget').value.phase, 'finishing')
  assert.equal(controls.blocksTool(root), true)
  const [marker] = controls.prepareMessages(root, 1, [], 2)
  assert.match(marker.content[0].text, /spending limit/)
  assert.doesNotMatch(marker.content[0].text, /user chose|[0-9]/i)
  controls.observeEvent(root, returned(marker))
  assert.equal(controls.blocksTool(root), false)
  assert.equal(controls.finishForBalance(root).ok, false)
  assert.equal(root.inserted.length, 1)
})

test('empty wallet records intent before stopping without leaving a model-facing marker', () => {
  const { root, controls } = setup()
  const result = controls.finishForBalance(root, 'zh', true)
  assert.equal(result.value.phase, 'stopping')
  assert.equal(root.inserted[0].source.autoExit, 'empty')
  assert.deepEqual(root.inserted[0].content, [])
  assert.deepEqual(root.inbox.nextStep, [])
  assert.equal(root.stopped[0].options.keepInbox, true)
  assert.equal(controls.finishForBalance(root).ok, false)
  assert.equal(root.stopped.length, 1)
  root.status = 'idle'
  root.inbox.nextTurn.push(original)
  assert.equal(controls.queueId(root), original.id)
  assert.equal(controls.finishForBalance(root).ok, false)
})

function replay() {
  let seq = 0
  const definitions = [checkpoints, cleanupStatus]
  let states = definitions.map(def => def.init({ createdAt: 100 }, 0))
  function emit(type, data) {
    const event = { seq: seq++, type, data, surfaceOp: 'append' }
    states = definitions.map((def, i) => def.stateSchema.parse(
      JSON.parse(JSON.stringify(def.apply(states[i], event)))))
  }
  const view = i => definitions[i].wire.viewSchema.parse(definitions[i].wire.view(states[i]))
  emit('turn/start', { turn: 1 })
  return {
    emit, point: () => view(0), report: () => view(1),
    marker: cause => emit('agent/inbox/spliced', { target: 'next-step', inserted: [automatic(cause)] }),
    end: reason => emit('turn/end', { turn: 1, reason }),
  }
}

test('an automatic marker reports immediately and excludes requests and tool results before admission', () => {
  const { emit, marker, report, point, end } = replay()
  emit('user/message', original)
  marker('budget')
  emit('tool/result', { message: { isError: false, content: ['private'] } })
  emit('assistant/message', answer('ordinary text'))
  assert.deepEqual(report(), { end: 0, result: 'finishing', autoExit: 'budget', succeeded: 0, failed: 0 })
  emit('user/message', automatic('budget'))
  emit('tool/result', { message: { isError: false } })
  emit('tool/result', { message: { isError: true } })
  emit('assistant/message', answer('brief summary'))
  end({ kind: 'aborted', reason: { kind: 'hook', reason: PARKED } })
  assert.deepEqual(report(), { end: 9, result: 'completed', autoExit: 'budget', succeeded: 1, failed: 1 })
  assert.equal(point(), null)
  emit('turn/start', { turn: 2 })
  assert.equal(report(), null)
})

test('early empty-wallet stops do not fabricate a checkpoint for an unadmitted user request', () => {
  const { marker, end, report, point } = replay()
  marker('empty')
  end({ kind: 'aborted', reason: { kind: 'hook' } })
  assert.equal(report().result, 'incomplete')
  assert.equal(report().autoExit, 'empty')
  assert.equal(point(), null)
})

test('unadmitted cleanup, missing text, truncated or interrupted reports never claim completion', () => {
  for (const [content, reason] of [
    [undefined, { kind: 'completed' }],
    [answer('  '), { kind: 'completed' }],
    [tool, { kind: 'completed' }],
    [{ ...answer('partial'), interrupted: true }, { kind: 'completed' }],
    [answer('partial'), { kind: 'max-tokens' }],
    [{ ...answer('partial'), stream: [{ type: 'chunk', chunk: { type: 'finish', reason: { kind: 'max-tokens' } } }] }, { kind: 'completed' }],
    [answer('finished'), { kind: 'aborted', reason: { kind: 'user' } }],
    [answer('finished'), { kind: 'error', error: { code: 'AUTH' } }],
  ]) {
    const { emit, marker, end, report, point } = replay()
    emit('user/message', original)
    marker('low')
    emit('assistant/message', answer('ordinary response'))
    if (content) {
      emit('user/message', automatic('low'))
      emit('assistant/message', content)
    }
    end(reason)
    assert.equal(report().result, 'incomplete')
    assert.equal(point().cleanup, true)
    assert.equal(point().autoExit, 'low')
  }
})

test('quota errors allow only explicit wrap-up recovery and retain their cause on completion', async () => {
  for (const code of ['QUOTA', 'ACCOUNT_QUOTA', 'QUOTA_EXCEEDED', 'ACCOUNT_QUOTA_EXCEEDED']) {
    const { emit, end, report, point } = replay()
    emit('user/message', original)
    end({ kind: 'error', error: { code } })
    const saved = point()
    assert.equal(saved.cleanup, true)
    assert.equal(saved.autoExit, 'empty')
    assert.equal(report().result, 'incomplete')
    let message
    const { root, controls } = setup()
    root.status = 'idle'
    root.runMaintenance = fn => fn()
    root.followup = value => { message = value }
    const result = await continueTask({ agents: controls.agents }, { stateOf: () => ({ point: saved, attempt: null }) },
      { sessionId: root.id, ...saved }, new AbortController().signal)
    assert.equal(result.ok, true)
    assert.equal(message.source.autoExit, 'empty')
    assert.equal(message.source.betterTaskControl, 'resume-cleanup')
    assert.doesNotMatch(message.content[0].text, /完成原任务/)
    root.status = 'running'
    controls.prepareMessages(root, 1, [message], 1)
    controls.observeEvent(root, returned(message))
    assert.equal(controls.blocksTool(root), false)
    emit('turn/start', { turn: 2 })
    emit('user/message', message)
    assert.equal(report().result, 'finishing')
    emit('assistant/message', answer('reviewed remaining work'))
    emit('turn/end', { turn: 2, reason: { kind: 'completed' } })
    assert.equal(report().autoExit, 'empty')
    assert.equal(report().result, 'completed')
    assert.equal(point(), null)
  }
})
