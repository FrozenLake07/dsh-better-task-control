// Run with the installed DSH runtime (ELECTRON_RUN_AS_NODE=1 on Desktop).
// Real AgentLoop, Cordis, session projections and tool pipeline. No network,
// credentials, profile, on-disk sessions, subprocesses or billable model calls.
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
function scenario(id, tool = false) {
  const item = { tool, calls: 0, outputs: 0, toolCalls: 0,
    entered: Promise.withResolvers(), proceed: Promise.withResolvers(),
    working: Promise.withResolvers(), finish: Promise.withResolvers(), events: [] }
  cases.set(id, item)
  return item
}
class Offline extends LlmAdapter {
  async *stream({ sessionId, signal, messages }) {
    const run = cases.get(sessionId)
    run.received = messages
    const first = ++run.calls === 1
    assert(run.calls <= 2)
    const tool = run.tool && first
    if (first) {
      run.streamSignal = signal
      run.entered.resolve()
      await run.proceed.promise
    }
    const block = tool ? { type: 'tool-call', id: 'example', name: 'sample', arguments: '{}' }
      : { type: 'text', text: 'one answer' }
    yield { type: 'block-start', index: 0, blockType: block.type }
    if (first && run.partial) {
      yield { type: 'text-delta', index: 0, text: 'partial output' }
      run.working.resolve()
      await run.finish.promise
      if (run.partial === 'failure') {
        yield { type: 'finish', reason: { kind: 'error', failure: { code: 'TRANSPORT', message: 'offline test' } } }
        return
      }
    }
    yield tool ? { type: 'tool-call-delta', index: 0, id: block.id, name: block.name, argumentsDelta: '{}' }
      : { type: 'text-delta', index: 0, text: block.text }
    yield { type: 'block-end', index: 0, block }
    yield { type: 'finish', reason: { kind: tool ? 'tool-calls' : 'stop' } }
  }
}

async function test() {
  const memoryPath = join(process.cwd(), 'tests', `.memory-loop-${process.pid}.json`)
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
  const own = { principal: { kind: 'owner' } }
  const client = new AbortController()
  const errors = []
  ctx.on('agent/error', ({ agent, error }) => {
    if (cases.get(agent.id)?.partial === 'failure' && error.code === 'TRANSPORT') return
    errors.push(error); console.error(error)
  })
  const request = (item, op, token, peer = own) => handler(op, { sessionId: item.agent.id, turn: 1, token }, client.signal, peer)
  async function act(item, op) {
    const result = await request(item, op, item.token)
    assert(result.ok, JSON.stringify(result))
    item.token = result.value.token
    return result.value.phase
  }
  async function start(name, tool = false) {
    const handle = await ctx.agents.create({ sessionId: name, agentOptions: { provider: 'local', model: 'sample' } })
    const item = scenario(name, tool)
    item.agent = handle.agent
    item.agent.followup(createUserMessage({ content: [{ type: 'text', text: 'test' }], source: { kind: 'user' } }))
    await item.entered.promise
    assert.equal(await act(item, 'state'), 'running')
    return item
  }
  const end = async item => {
    await item.agent.whenIdle()
    assert.equal(item.agent.status, 'idle')
    assert.equal((await request(item, 'state')).error.code, 'inactive')
    assert.equal(item.events.filter(e => e.type === 'turn/end').length, 1)
    assert.deepEqual(errors, [])
  }
  const readPoint = item => ctx.sessionProjections.getProjections(item.agent.session, ['localTaskCheckpoint']).values.localTaskCheckpoint
  const rpc = (item, action, payload = {}, signal = client.signal) => handler(action, { sessionId: item.agent.id, ...payload }, signal, own)
  const view = async item => (await rpc(item, 'observe')).value
  async function spawn(parent, id) {
    const item = scenario(id)
    item.activation = await ctx.subagents.startActivation({ provider: 'spawn', parent: parent.agent,
      childId: id, name: id, maxDepth: 3, label: id, delivery: 'caller',
      prompt: [{ type: 'text', text: 'test' }], signal: client.signal })
    item.agent = ctx.agents.get(id)
    return item
  }
  try {
    for (const plugin of [Memory, 'session-store', 'session-projection', 'agent', 'llm', 'system-prompt',
      'tools', 'tool-registry-native', 'agent-loop', 'subagent', 'subagent-spawn-in-process']) {
      const entry = typeof plugin === 'string' ? dsh(plugin) : plugin
      await ctx.plugin(entry.default ?? entry).await()
    }
    const fiber = ctx.plugin(require('../index.js'))
    await fiber.await()
    assert.equal(typeof handler, 'function')
    ctx.llm.registerAdapter(['local'], new Offline())
    ctx.on('session/event', (s, e) => cases.get(s.id)?.events.push(e))
    ctx.on('agent/assistant-stream', ({ agent, frame }) => {
      if (frame.type === 'chunk') cases.get(agent.id).outputs++
    })
    ctx.tools.register({ name: 'sample', description: 'offline test', parameters: { type: 'object', properties: {} },
      output: { schema: { type: 'string' }, render: (_, text) => [{ type: 'text', text }] },
      async execute(_, { agent, signal }) {
        const item = cases.get(agent.id)
        item.toolCalls++
        item.toolSignal = signal
        item.working.resolve()
        await item.finish.promise
        return 'completed'
      } })

    const a = await start('stream')
    const b = await start('independent')
    const stale = a.token
    assert.equal((await request(a, 'force', a.token, { principal: { kind: 'guest' } })).error.code, 'forbidden')
    assert.equal(await act(a, 'pause'), 'paused')
    assert.equal((await request(a, 'force', stale)).error.code, 'stale')
    assert.equal((await request(a, 'resume', b.token)).error.code, 'stale')
    a.proceed.resolve()
    b.proceed.resolve()
    await end(b)
    await tick()
    assert.equal(a.agent.status, 'running')
    assert.equal(a.outputs, 0)
    assert.equal(a.streamSignal.aborted, false)
    assert.equal(await act(a, 'state'), 'paused')
    assert.equal(await act(a, 'resume'), 'running')
    await end(a)
    assert.equal(a.calls, 1)
    assert(a.outputs > 0 && b.outputs > 0)
    assert.equal(a.events.find(e => e.type === 'assistant/message').data.message.content[0].text, 'one answer')
    assert.equal(readPoint(a), null)
    console.log('PASS pause/resume on the same stream; owner, token and session isolation')

    const c = await start('graceful', true)
    c.proceed.resolve()
    await c.working.promise
    c.agent.followup(createUserMessage({ content: [{ type: 'text', text: 'queued' }], source: { kind: 'user' } }))
    assert.equal(await act(c, 'finish'), 'finishing')
    assert.equal(c.toolSignal.aborted, false)
    c.finish.resolve()
    await end(c)
    const result = c.events.find(e => e.type === 'tool/result').data.message
    assert.equal(result.isError, false)
    assert.equal(result.content[0].text, 'completed')
    assert.equal(c.agent.inbox.nextTurn.length, 1)
    assert.equal(c.calls, 2)
    assert.equal(c.events.filter(e => e.type === 'turn/end')[0].data.reason.kind, 'aborted')
    assert.equal(c.events.filter(e => e.type === 'turn/end')[0].data.reason.reason.kind, 'hook')
    assert.equal(readPoint(c), null)
    console.log('PASS graceful finish lets AI wrap up, preserves queue and avoids aborted checkpoint')

    const d = await start('forced', true)
    d.proceed.resolve()
    await d.working.promise
    await act(d, 'finish')
    assert.equal(await act(d, 'force'), 'stopping')
    assert.equal(d.toolSignal.aborted, true)
    d.finish.resolve()
    await end(d)
    assert.equal(d.calls, 1)
    console.log('PASS immediate interruption can override graceful finish')
    const saved = readPoint(d)
    assert.equal(saved.kind, 'aborted')
    assert.equal(saved.cleanup, true)
    assert.equal((await rpc(d, 'continue', { ...saved, end: saved.end + 1 })).error.code, 'stale')
    assert((await rpc(d, 'continue', saved)).ok)
    await d.agent.whenIdle()
    assert.equal(d.toolCalls, 1)
    assert.equal(d.calls, 2)
    assert.equal(readPoint(d), null)
    assert.equal((await rpc(d, 'continue', saved)).error.code, 'stale')
    assert.equal(JSON.stringify(d.received).includes('直接进入收尾阶段'), false)
    assert.equal(d.received.at(-1).source.betterTaskControl, 'resume-cleanup')
    assert.match(d.received.at(-1).content[0].text, /仅继续上次中断的收尾/)
    console.log('PASS a checkpoint starts exactly one follow-up; stale clicks and queued work are protected')

    const e = await start('paused-finish', true)
    await act(e, 'pause')
    e.proceed.resolve()
    await tick()
    assert.equal(await act(e, 'finish'), 'finishing')
    e.finish.resolve()
    await end(e)
    assert.equal(e.toolCalls, 0)
    assert.equal(e.events.find(ev => ev.type === 'tool/result').data.message.isError, true)
    assert.equal(e.calls, 2)
    assert.match(JSON.stringify(e.received), /直接进入收尾阶段/)
    console.log('PASS graceful finish from pause cancels undispatched work before cleanup')

    const f = await start('boundary', true)
    f.proceed.resolve()
    await f.working.promise
    await act(f, 'pause')
    f.finish.resolve()
    await tick()
    assert.equal(f.calls, 1)
    assert.equal(f.agent.status, 'running')
    await act(f, 'resume')
    await end(f)
    assert.equal(f.calls, 2)
    assert.equal(f.toolCalls, 1)
    console.log('PASS pause at step boundary without repeating completed tools')

    for (const mode of ['force', 'external']) {
      const p = await start(mode)
      await act(p, 'pause')
      p.proceed.resolve()
      await tick()
      if (mode === 'external') p.agent.cancel({ kind: 'user' }, { keepInbox: true })
      else await act(p, mode)
      await end(p)
      assert(p.streamSignal.aborted)
      assert.equal(p.outputs, 0)
      console.log(`PASS ${mode} stop wakes a paused iterator`)
    }

    for (const mode of ['user', 'failure']) {
      const m = await start('partial-' + mode)
      m.partial = mode
      m.proceed.resolve()
      await m.working.promise
      if (mode === 'user') await act(m, 'force')
      m.finish.resolve()
      await end(m)
      const point = readPoint(m)
      assert.equal(point.kind, mode === 'user' ? 'aborted' : 'error')
      assert.equal(JSON.stringify(point).includes('partial output'), false)
      assert.equal((await rpc(m, 'continue', point)).ok, true)
      await m.agent.whenIdle()
      assert.equal(m.calls, 2)
      assert.equal(JSON.stringify(m.received).split('partial output').length - 1, 1)
      assert.equal(readPoint(m), null)
      console.log(`PASS ${mode} interruption continues from the text already generated`)
    }

    const root = await start('lead')
    const other = await start('unrelated')
    const initial = await view(root)
    assert.equal(initial.children, 0)
    const update = rpc(root, 'observe', { cursor: initial.cursor })
    const child = await spawn(root, 'branch')
    await child.entered.promise
    assert.equal((await update).value.children, 1)
    const grandchild = await spawn(child, 'leaf')
    await grandchild.entered.promise
    const current = await view(root)
    assert.equal(current.children, 2)
    assert.equal((await rpc(child, 'observe')).error.code, 'inactive')
    assert.equal((await rpc(other, 'link', current)).error.code, 'stale')
    assert((await rpc(root, 'link', current)).ok)
    assert.equal((await view(root)).phase, 'paused')
    const late = await spawn(root, 'late')
    const all = [root, child, grandchild, late]
    for (const item of [...all, other]) item.proceed.resolve()
    await end(other)
    await tick()
    assert.equal(late.calls, 0)
    assert.equal((await view(root)).children, 3)
    assert(all.every(i => i.outputs === 0 && i.agent.status === 'running'))
    assert.equal((await rpc(root, 'unlink', current)).error.code, 'stale')
    assert((await rpc(root, 'unlink', await view(root))).ok)
    await Promise.all([child, grandchild, late].map(i => i.activation.result))
    await end(root)
    assert(all.every(i => i.calls === 1 && i.outputs > 0))
    assert.equal((await view(root)).children, 0)
    console.log('PASS real subagent tree pause, live join, resume, membership notifications and session isolation')

    const parent = await start('individual')
    const worker = await spawn(parent, 'worker')
    await worker.entered.promise
    await act(parent, 'pause')
    assert((await rpc(parent, 'link', await view(parent))).ok)
    assert((await rpc(parent, 'unlink', await view(parent))).ok)
    assert.equal((await view(parent)).phase, 'paused')
    worker.proceed.resolve()
    await worker.activation.result
    assert.equal((await view(parent)).children, 0)
    await act(parent, 'resume')
    parent.proceed.resolve()
    await end(parent)
    console.log('PASS unlink respects an independent parent pause and hides when the last child exits')

    const solo = await start('resume-parent')
    const peer = await spawn(solo, 'hold-child')
    await peer.entered.promise
    assert((await rpc(solo, 'link', await view(solo))).ok)
    const linked = await view(solo)
    assert(linked.parentLinked)
    peer.proceed.resolve()
    solo.proceed.resolve()
    assert((await rpc(solo, 'resume', linked)).ok)
    await end(solo)
    const parked = await view(solo)
    assert(parked.linked && !parked.parentLinked && parked.children === 1 && parked.turn === null)
    assert.equal(peer.outputs, 0)
    assert((await rpc(solo, 'unlink', parked)).ok)
    await peer.activation.result
    assert(peer.outputs > 0)
    assert.equal((await view(solo)).children, 0)
    console.log('PASS main Resume only releases the parent; the separate control still works with an idle parent')

    for (const mode of ['finish', 'force', 'native', 'failure']) {
      const main = await start('linked-' + mode)
      const branch = await spawn(main, 'branch-' + mode)
      await branch.entered.promise
      const leaf = await spawn(branch, 'leaf-' + mode)
      await leaf.entered.promise
      const before = await view(main)
      assert.equal(before.children, 2)
      assert((await rpc(main, 'link', before)).ok)
      const linked = await view(main)
      assert.equal(linked.phase, 'paused')
      branch.proceed.resolve()
      leaf.proceed.resolve()
      await tick()
      assert.equal(branch.outputs + leaf.outputs, 0)
      if (mode === 'native') {
        main.agent.cancel({ kind: 'user' }, { keepInbox: true })
      } else if (mode === 'failure') {
        main.partial = 'failure'
        assert((await rpc(main, 'resume', linked)).ok)
        main.proceed.resolve()
        await main.working.promise
        assert.equal((await view(main)).linked, true)
        main.finish.resolve()
      } else {
        assert((await rpc(main, mode, linked)).ok)
        assert.equal(branch.streamSignal.aborted, true)
        assert.equal(leaf.streamSignal.aborted, true)
      }
      main.proceed.resolve()
      await end(main)
      await Promise.all([branch.activation.result, leaf.activation.result])
      for (const child of [branch, leaf]) {
        assert.equal(child.streamSignal.aborted, true)
        assert.equal(child.outputs, 0)
        assert.equal(child.events.find(e => e.type === 'turn/end').data.reason.kind, 'aborted')
      }
      const reason = main.events.find(e => e.type === 'turn/end').data.reason.kind
      assert.equal(reason, mode === 'finish' ? 'completed' : mode === 'failure' ? 'error' : 'aborted')
      assert.equal(main.calls, mode === 'finish' ? 2 : 1)
      assert.equal((await view(main)).children, 0)
      console.log('PASS linked descendants are interrupted on parent ' + mode)
    }

    {
      const left = await start('manual-stop')
      const right = await start('manual-other')
      const first = await spawn(left, 'manual-first')
      const untouched = await spawn(right, 'manual-untouched')
      await Promise.all([first.entered.promise, untouched.entered.promise])
      const before = await view(left)
      const second = await spawn(left, 'manual-second')
      await second.entered.promise
      const active = await view(left)
      assert.equal((await rpc(left, 'stopChildren', before)).error.code, 'stale')
      assert.equal((await rpc(left, 'stopChildren', { ...active, token: null })).error.code, 'stale')
      assert.equal((await rpc(right, 'stopChildren', active)).error.code, 'stale')
      assert.equal((await rpc(first, 'stopChildren', active)).error.code, 'inactive')
      assert.equal(first.streamSignal.aborted, false)
      assert.equal(second.streamSignal.aborted, false)
      assert.equal((await rpc(left, 'stopChildren', active)).value.stopped, 2)
      assert.equal((await rpc(left, 'stopChildren', active)).error.code, 'stale')
      assert.equal(left.streamSignal.aborted, false)
      assert.equal(untouched.streamSignal.aborted, false)
      for (const item of [first, second, untouched, left, right]) item.proceed.resolve()
      await Promise.all([first.activation.result, second.activation.result, untouched.activation.result,
        end(left), end(right)])
      assert.equal(first.streamSignal.aborted, true)
      assert.equal(second.streamSignal.aborted, true)
      assert.equal(untouched.streamSignal.aborted, false)
      assert(untouched.outputs > 0)
      console.log('PASS child stop checks the exact tree and parent token without affecting another conversation')
    }

    {
      const solo = await start('parent-ended')
      const held = await spawn(solo, 'held-after-end')
      await held.entered.promise
      assert((await rpc(solo, 'link', await view(solo))).ok)
      held.proceed.resolve()
      assert((await rpc(solo, 'resume', await view(solo))).ok)
      solo.proceed.resolve()
      await end(solo)
      const parked = await view(solo)
      assert.equal(parked.token, null)
      assert.equal(parked.linked, true)
      assert.equal(held.streamSignal.aborted, false)
      assert.equal((await rpc(solo, 'stopChildren', parked)).value.stopped, 1)
      await held.activation.result
      assert.equal(held.streamSignal.aborted, true)
      assert.equal(held.outputs, 0)
      assert.equal((await view(solo)).children, 0)
      console.log('PASS held children can be stopped manually after normal parent-only completion')
    }

    const g = await start('teardown')
    await act(g, 'pause')
    g.proceed.resolve()
    await tick()
    await fiber.dispose()
    await end(g)
    assert(g.streamSignal.aborted)
    console.log('PASS plugin unload releases paused turns safely')
  } finally {
    for (const item of cases.values()) { item.proceed.resolve(); item.finish.resolve() }
    await ctx.fiber.dispose()
    delete process.env.BETTER_TASK_CONTROL_MEMORY_FILE
    rmSync(memoryPath, { force: true })
  }
}

const watchdog = setTimeout(() => { console.error('Test stalled:', [...cases.keys()]); process.exit(1) }, 10000)
test().catch(e => { console.error(e); process.exitCode = 1 }).finally(() => clearTimeout(watchdog))
