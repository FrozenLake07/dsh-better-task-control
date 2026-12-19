import { randomUUID } from 'node:crypto'
import { TaskControls, failure, CLEANUP_SOURCE, removePending, resumesCleanup } from './controls.js'
import { ActivityMonitor } from './monitor.js'
import { checkpoints, cleanupStatus, continueTask, quotaFailure } from './checkpoint.js'
import { CleanupMemory, MEMORY_SOURCE, memoryInstruction } from './memory.js'
import { pricePolicy, usageProjection, UsageTracker } from './usage.js'
import { BalanceGuard } from './balance.js'
import { TaskSettings } from './settings.js'

export const inject = ['agents', 'connection', 'webServer', 'sessionProjections']

export async function apply(ctx, config = {}) {
  const checkpoint = await ctx.sessionProjections.register(checkpoints)
  await ctx.sessionProjections.register(cleanupStatus)
  const policy = pricePolicy(config.usage ?? {})
  const totals = await ctx.sessionProjections.register(usageProjection(policy))
  const warn = message => (ctx.logger ?? console).warn('better-task-control: ' + message)
  const settings = new TaskSettings(config, policy, warn)
  const monitor = new ActivityMonitor(Date.now, settings.value.quietMinutes * 60_000)
  const memory = new CleanupMemory(undefined, warn, config.memory ?? {})
  let memoryEnabled = settings.value.memoryEnabled
  const available = new WeakMap()
  const recall = new WeakSet()
  const controls = new TaskControls(ctx.agents, (agent, phaseChanged) => {
    if (phaseChanged) monitor.phaseChanged(agent)
    else monitor.notify(agent)
  })
  controls.hasMemo = agent => memoryEnabled && available.has(agent)
  const usage = new UsageTracker(totals, policy, controls, monitor)
  const balance = new BalanceGuard(ctx, controls, monitor, settings, config.balance ?? {})
  controls.usage = agent => usage.snapshot(agent)
  controls.balance = agent => balance.snapshot(agent)
  settings.change = () => {
    balance.reconfigure()
    monitor.quietMs = settings.value.quietMinutes * 60_000
    const changed = memoryEnabled !== settings.value.memoryEnabled
    memoryEnabled = settings.value.memoryEnabled
    for (const agent of ctx.agents.list()) {
      if (changed) {
        available.delete(agent)
        recall.delete(agent)
        if (memoryEnabled && agent.session.header.origin !== 'subagent') loadMemo(agent)
      }
      monitor.notify(agent)
    }
  }
  ctx.on('deepseek-account/signed-out', () => {
    balance.reset()
    for (const agent of ctx.agents.list()) monitor.notify(agent)
  })
  ctx.effect(() => () => { balance.dispose(); monitor.dispose(); controls.dispose() })

  function workspaceOf(agent) {
    return ctx.get('workingDirectory')?.get?.(agent.session) ?? agent.session.header.cwd ?? process.cwd()
  }
  function hasMemoryInSession(session, memoryId) {
    for (const seq of session.surface.nodes) {
      const event = session.eventAt(seq)
      if (event?.type === 'user/message'
        && event.data.source?.kind === MEMORY_SOURCE
        && event.data.source.memoryId === memoryId) return true
    }
    return false
  }
  function purge(agent) {
    try {
      removePending(agent, CLEANUP_SOURCE)
      removePending(agent, MEMORY_SOURCE)
    } catch (error) { warn('Could not clear stale plugin messages: ' + error.message) }
  }
  function onLoad(agent) {
    if (agent.session.header.origin === 'subagent') return
    purge(agent)
    if (memoryEnabled) loadMemo(agent)
  }
  function loadMemo(agent) {
    const record = memory.record(agent.id, { includeExpired: true })
    if (record) {
      available.set(agent, record.id)
      if (!record.expired) recall.add(agent)
    }
  }
  // Admit a memo with an actual human request. Nothing is ever placed in
  // either queue on mount, including when a session is already running.
  function withMemory(agent, messages) {
    if (!memoryEnabled || !recall.has(agent) || !available.has(agent) || !messages.some(m => m.source.kind === 'user' && !resumesCleanup(m))) return messages
    try {
      const record = memory.record(agent.id, { includeExpired: true })
      if (!record) { available.delete(agent); return messages }
      if (record.expired) { recall.delete(agent); return messages }
      if (hasMemoryInSession(agent.session, record.id)) {
        recall.delete(agent)
        return messages
      }
      return [{
        id: randomUUID(),
        role: 'user',
        content: [{ type: 'text', text: memoryInstruction(record) }],
        source: { kind: MEMORY_SOURCE, memoryId: record.id },
      }, ...messages]
    } catch (error) {
      warn('Could not attach cleanup memo: ' + error.message)
      return messages
    }
  }
  for (const agent of ctx.agents.list()) onLoad(agent)
  ctx.on('agent/created', ({ agent }) => onLoad(agent))
  ctx.inject(['subagents'], scope => {
    const attach = agent => controls.attach(agent, scope.subagents)
    for (const agent of ctx.agents.list()) attach(agent)
    scope.on('subagent/start', info => { if (info.local) attach(ctx.agents.get(info.id)) })
    scope.on('agent/status', ({ agent, status }) => { if (status === 'running') attach(agent) })
    scope.effect(() => () => { for (const root of controls.trees.keys()) controls.dropTree(root) })
  })

  // Connection admits the authenticated peer before this callback. This is a
  // human control, not an agent tool that can authorize its own continuation.
  ctx.connection.rpc.handle('/local-task-controls', async (action, input, signal, peer) => {
    if (peer.principal.kind !== 'owner' || signal.aborted) return failure('forbidden')
    if (monitor.closed) return failure('inactive')
    if (action === 'settings' || action === 'saveSettings') {
      const value = settings.request(action, input)
      return typeof value === 'string' ? failure(value) : { ok: true, value }
    }
    if (!input || typeof input.sessionId !== 'string' || !input.sessionId) return failure('invalid')
    const agent = ctx.agents.get(input.sessionId)
    if (action === 'continue') {
      if (controls.trees.has(agent)) return failure('busy')
      return continueTask(ctx, checkpoint, input, signal)
    }
    if (agent?.session.header.origin === 'subagent') return failure('inactive')
    // Reading an idle conversation's memo must never start or resolve an agent.
    if (!agent && action === 'observe') {
      const hasMemo = memoryEnabled && !!memory.record(input.sessionId, { includeExpired: true })
      return { ok: true, value: { cold: true, cursor: 'cold-' + Number(hasMemo), hasMemo,
        turn: null, phase: null, children: 0, usage: null, queueId: null } }
    }
    if (action === 'memo' || action === 'forget') {
      if (!memoryEnabled) return failure('inactive')
      const record = memory.record(input.sessionId, { includeExpired: true })
      if (!record) return failure('inactive')
      if (action === 'forget') {
        if ((input.memoryId ?? (agent && available.get(agent))) !== record.id) return failure('stale')
        if (!memory.forget(input.sessionId, record.id)) return failure('failed')
        if (agent) {
          available.delete(agent)
          recall.delete(agent)
          monitor.notify(agent)
        }
        return { ok: true, value: { removed: true } }
      }
      const stats = record.evidence
      const evidence = !stats ? '' : input.language === 'en'
        ? `Cleanup tools reported ${stats.succeeded} successes and ${stats.failed} errors.`
        : `收尾工具报告成功 ${stats.succeeded} 次，失败 ${stats.failed} 次。`
      return { ok: true, value: { summary: record.summary, evidence, memoryId: record.id, expired: !!record.expired } }
    }
    if (!agent) return failure('inactive')
    if (action === 'releaseQueue') return controls.releaseQueue(agent, input)
    if (action === 'stopChildren') return controls.stopChildren(agent, input)
    if (action === 'observe') {
      const value = await monitor.observe(controls, agent, input.cursor, signal)
      return value ? { ok: true, value } : failure('inactive')
    }
    if (action === 'link' || action === 'unlink') return controls.link(action, agent, input)
    return controls.handle(action, input)
  })

  ctx.on('agent/assistant-stream', ({ agent, frame }) => {
    monitor.progress(agent)
    usage.stream(agent, frame)
  })
  ctx.on('agent/inbox/inserted', ({ agent, message }) => {
    if (message.source.kind === CLEANUP_SOURCE && agent.inbox.nextTurn.some(m => m.id === message.id)) {
      removePending(agent, CLEANUP_SOURCE, message.id)
      return
    }
    if (controls.resumeForInput(agent, message)) monitor.progress(agent)
  })
  const interaction = (event, next) => monitor.interaction(event.agent, next)
  ctx.on('approval/request', interaction, { prepend: true })
  ctx.on('user-questions/request', interaction, { prepend: true })

  ctx.on('llm/stream', (options, next) => {
    if (!options.sessionId || options.purpose || !options.signal) return next()
    const agent = ctx.agents.get(options.sessionId)
    if (!agent || agent.status !== 'running') return next()
    return controls.stream(agent, options.signal, next())
  })

  async function admitStep({ agent, signal }) {
    if (controls.paused(agent)) await controls.wait(agent, signal)
    if (!signal.aborted && controls.stopping(agent)) controls.interrupt(agent)
    signal.throwIfAborted()
  }
  ctx.on('agent/pre-step', async (step, next) => {
    await admitStep(step)
    if (!step.messages?.some(resumesCleanup)) {
      await balance.beforeStep(step)
      usage.beforeStep(step.agent)
    }
    await admitStep(step)
    const decision = await next()
    if (decision.kind !== 'enter' || step.signal.aborted) return decision
    let messages = controls.prepareMessages(step.agent, step.turn, decision.messages, step.step)
      .filter(m => m.source.kind !== MEMORY_SOURCE)
    if (step.step === 1 && !monitor.closed) messages = withMemory(step.agent, messages)
    return { ...decision, messages }
  })
  ctx.on('agent/turn-stopping', async step => {
    await admitStep(step)
    controls.finishCleanupAtStepEnd(step.agent)
  })

  // Check both before policy evaluation and after approvals / concurrency
  // barriers. A tool already in its body is left alone during a graceful stop.
  ctx.on('tools/pre-execute', async ({ agent, signal }, next) => {
    if (controls.paused(agent)) await controls.wait(agent, signal)
    if (!signal.aborted) usage.beforeStep(agent, true)
    if (signal.aborted || controls.blocksTool(agent)) return { kind: 'cancel' }
    return next()
  })
  ctx.on('tools/execute', async (exec, next) => {
    const { agent, signal } = exec
    if (controls.paused(agent)) await controls.wait(agent, signal)
    if (!signal.aborted) usage.beforeStep(agent, true)
    if (signal.aborted || controls.blocksTool(agent)) {
      const message = 'tool call aborted before dispatch'
      return {
        isError: true, content: [{ type: 'text', text: `Error: ${message}` }],
        error: { message, info: { name: 'AbortError', code: 'ABORTED_BEFORE_DISPATCH' } },
      }
    }
    return monitor.tool(exec, next)
  })

  const milestones = new Set(['turn/start', 'step/start', 'user/message', 'assistant/message', 'assistant/attempt',
    'tool/call', 'tool/result', 'step/end', 'turn/end', 'agent/inbox/spliced'])
  ctx.on('session/event', (session, event) => {
    if (!milestones.has(event.type)) return
    const agent = ctx.agents.get(session.id)
    if (agent?.session !== session) return
    if (event.type === 'agent/inbox/spliced') {
      if (agent.status === 'idle') monitor.notify(agent)
      return
    }
    usage.observe(agent, event)
    monitor.progress(agent)
    if (event.type === 'user/message' && event.data.source?.kind === MEMORY_SOURCE) recall.delete(agent)
    if (event.type === 'turn/start') {
      balance.clear(agent)
      controls.turnStarted(agent)
      monitor.notify(agent)
    }
    if (event.type === 'turn/end') {
      balance.settle(agent, event.data.reason)
      if (quotaFailure(event.data.reason)) controls.stopForQuota(agent)
      const memo = controls.takeCleanupMemo(agent, event.data.reason)
      if (memoryEnabled && memo) {
        try {
          const saved = memory.remember(agent.id, { workspace: workspaceOf(agent), ...memo })
          if (saved) {
            available.set(agent, saved.id)
            recall.delete(agent)
          }
          else warn('No valid cleanup memo saved. Previous record retained.')
        } catch (error) {
          warn('Could not save cleanup memo: ' + error.message)
        }
      }
      controls.release(agent, event.data.reason)
    }
    else {
      controls.observeEvent(agent, event)
      // Keep pre-existing queued follow-ups parked once cleanup has finished.
      if (event.type === 'step/end') controls.finishCleanupAtStepEnd(agent)
    }
  })
  ctx.on('agent/status', ({ agent, status }) => {
    if (status === 'idle') { balance.stop(agent); usage.clearStream(agent); controls.release(agent); controls.detach(agent); purge(agent) }
    monitor.reset(agent)
  })
  ctx.on('agent/disposed', ({ agent }) => {
    balance.clear(agent)
    usage.clearStream(agent)
    controls.dropTree(agent)
    controls.detach(agent)
    controls.release(agent)
    monitor.reset(agent)
  })
}
