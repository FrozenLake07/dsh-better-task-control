// Keep one clock per active agent and per tool invocation. Never probe or kill processes.
export const QUIET_MS = 120_000
const MINUTE = 60_000
const POLL_MS = 25_000
const WAIT_TOOLS = new Set(['ask_user_question', 'wait_agent'])

export class ActivityMonitor {
  constructor(now = Date.now, quietMs = QUIET_MS) {
    this.now = now
    this.quietMs = Number.isFinite(quietMs)
      ? Math.max(MINUTE, Math.min(60 * MINUTE, Math.trunc(quietMs))) : QUIET_MS
    this.activity = new WeakMap()
    this.listeners = new Map()
    this.serial = 0
    this.closed = false
  }

  notify(agent) {
    const listeners = this.listeners.get(agent)
    if (!listeners) return
    for (const wake of listeners) wake()
  }

  state(agent) {
    let value = this.activity.get(agent)
    if (!value) {
      value = { id: ++this.serial, time: this.now(), tools: new Set(), waits: 0, silent: false }
      this.activity.set(agent, value)
    }
    return value
  }

  progress(agent) {
    if (!agent) return
    const row = this.state(agent)
    row.time = this.now()
    // Token streams move only this agent's deadline. A long read needs to
    // wake on output only when an existing agent warning can disappear.
    if (row.silent) {
      row.silent = false
      this.notify(agent)
    }
  }

  phaseChanged(agent) {
    const row = this.state(agent)
    row.time = this.now()
    row.silent = false
    for (const tool of row.tools) tool.time = row.time
    this.notify(agent)
  }

  reset(agent) {
    this.activity.delete(agent)
    this.notify(agent)
  }

  async tool(exec, next) {
    const { agent, name } = exec
    if (!agent) return next()
    const row = this.state(agent)
    const waiting = WAIT_TOOLS.has(name) || (name === 'job_output' && exec.arguments?.wait === true)
    // Track invocations separately even when the host omits or reuses a token.
    const tool = { id: ++this.serial, time: this.now(), name: typeof name === 'string' ? name : null, waiting }
    row.tools.add(tool)
    this.progress(agent)
    try { return await next() }
    finally {
      row.tools.delete(tool)
      if (this.activity.get(agent) === row) {
        this.progress(agent)
        if (!waiting && this.now() - tool.time >= this.quietMs) this.notify(agent)
      }
    }
  }

  async interaction(agent, next) {
    if (!agent) return next()
    const row = this.state(agent)
    row.waits++
    this.progress(agent)
    try { return await next() }
    finally {
      row.waits--
      if (this.activity.get(agent) === row) this.progress(agent)
    }
  }

  snapshot(controls, agent) {
    const run = controls.current(agent)
    const tree = controls.trees.get(agent)
    const now = this.now()
    let warning = null
    let delay = POLL_MS
    const inspect = (member, current, scope) => {
      if (!current || current.phase === 'paused') return
      const row = this.state(member)
      row.silent = false
      let oldest = null
      let toolCount = 0
      if (row.tools.size) {
        // Waiting for another agent or a user answer is normal, but an
        // unrelated tool running in parallel can still be stalled.
        for (const tool of row.tools) {
          if (tool.waiting) continue
          const remaining = tool.time + this.quietMs - now
          if (remaining > 0) delay = Math.min(delay, remaining)
          else {
            toolCount++
            if (!oldest || tool.time < oldest.time) oldest = tool
          }
        }
      } else if (!row.waits) {
        const remaining = row.time + this.quietMs - now
        if (remaining > 0) delay = Math.min(delay, remaining)
        else {
          row.silent = true
          oldest = row
        }
      }
      // The dock has one warning slot. Prefer the longest silent interval
      // and do not single out a tool when several are overdue together.
      if (!oldest || (warning && warning.since <= oldest.time)) return
      const elapsed = now - oldest.time
      warning = {
        id: `${scope}-${oldest.id}-${oldest.time}`,
        scope, since: oldest.time, toolCount,
        tool: toolCount === 1 ? oldest.name : null,
        minutes: Math.floor(elapsed / MINUTE),
      }
    }
    inspect(agent, run, 'parent')
    if (tree) for (const child of tree.children) inspect(child, controls.current(child), 'child')
    if (warning) delay = Math.min(delay, MINUTE - (now - warning.since) % MINUTE)
    const usage = controls.usage?.(agent)
    const balance = controls.balance?.(agent)
    const value = {
      balance: balance?.report ?? null,
      usage: usage?.report ?? null, queueId: controls.queueId?.(agent) ?? null,
      turn: run?.turn ?? null, phase: run?.phase ?? null, token: run?.token ?? null,
      children: tree?.children.size ?? 0, linked: tree?.linked ?? false,
      parentLinked: tree?.membersPaused.has(agent) ?? false,
      treeKey: tree?.key ?? null, warning,
      hasMemo: !!controls.hasMemo?.(agent),
    }
    value.cursor = JSON.stringify([value.token, value.treeKey, value.hasMemo, value.queueId, usage?.version, balance?.version,
      warning?.id, warning?.minutes, warning?.toolCount])
    return { value, delay: Math.max(1, delay) }
  }

  // One long read subscribes to the current membership. Tree changes wake
  // the parent, so the next read subscribes to the updated set of children.
  async observe(controls, agent, cursor, signal) {
    const first = this.snapshot(controls, agent)
    if (cursor === first.value.cursor && !this.closed && !signal.aborted) {
      await new Promise(resolve => {
        const members = [agent, ...(controls.trees.get(agent)?.children ?? [])]
        const wake = () => {
          clearTimeout(timer)
          signal.removeEventListener('abort', wake)
          for (const member of members) {
            const entries = this.listeners.get(member)
            entries?.delete(wake)
            if (!entries?.size) this.listeners.delete(member)
          }
          resolve()
        }
        const timer = setTimeout(wake, first.delay)
        for (const member of members) {
          let entries = this.listeners.get(member)
          if (!entries) this.listeners.set(member, entries = new Set())
          entries.add(wake)
        }
        signal.addEventListener('abort', wake, { once: true })
      })
    }
    if (this.closed || signal.aborted || controls.agents.get(agent.id) !== agent) return null
    return this.snapshot(controls, agent).value
  }

  dispose() {
    this.closed = true
    for (const agent of this.listeners.keys()) this.notify(agent)
  }
}
