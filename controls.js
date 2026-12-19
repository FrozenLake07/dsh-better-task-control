import { randomUUID } from 'node:crypto'

const actions = {
  running:   { pause: 'paused', finish: 'finishing', force: 'stopping' },
  paused:    { resume: 'running', finish: 'finishing', force: 'stopping' },
  finishing: { force: 'stopping' },
  stopping:  {},
}

export const failure = code => ({ ok: false, error: { code, message: code, details: {} } })

export const CLEANUP_SOURCE = 'better-task-control-cleanup'
export const PARKED = 'better-task-control: graceful finish'
export const LIMITED = 'better-task-control: incomplete cleanup'
const EXHAUSTED = 'better-task-control: balance exhausted'
const FIRST_STEP_TOOL = 'better-task-control: no work started'
export const isAutoExit = cause => cause === 'budget' || cause === 'low' || cause === 'empty'
export const resumesCleanup = message => message?.source?.kind === 'user'
  && message.source.betterTaskControl === 'resume-cleanup'
const humanInput = message => message?.source?.kind === 'user' && !resumesCleanup(message)

export function removePending(agent, kind, id) {
  // DSH returns a claim interrupted before step/start to the next-turn queue.
  for (const msg of [...agent.inbox.nextStep, ...agent.inbox.nextTurn]) {
    if (msg.source?.kind === kind && (id === undefined || msg.id === id)) agent.inbox.remove(msg.id)
  }
}

function cleanupState(id, language, autoExit) {
  return { id, language: language === 'en' ? 'en' : 'zh', autoExit: isAutoExit(autoExit) ? autoExit : null,
    started: false, finalAnswer: false,
    summary: '', limited: false, evidence: { succeeded: 0, failed: 0 } }
}

// A completed tool call or an empty/reasoning-only message is not a report.
export function completedCleanupText(data) {
  const finish = data.stream?.findLast(row => row.type === 'chunk' && row.chunk.type === 'finish')
  return !data.interrupted && (!finish || finish.chunk.reason.kind === 'stop')
    && data.message.content.some(b => b.type === 'text' && b.text.trim())
    && !data.message.content.some(b => b.type === 'tool-call')
}

function automaticInstruction(language, cause, firstStep) {
  if (language === 'en') {
    const why = cause === 'budget' ? 'The configured spending limit triggered automatic wrap-up.'
      : 'The remaining balance is low. Automatic wrap-up has started.'
    return why + ' Funds are limited. Stop the original task and keep the response brief. '
      + (firstStep ? 'The original request arrived with this instruction. Do not start that request. Do not call any tools. State that work has not started. '
        : 'Keep completed work. Do not retry canceled actions, delete files, or start new work. Use only strictly necessary tools to restore unrequested temporary changes made by this task, with known original values and verified ownership. Verify results. Leave uncertain items for the user. ')
      + 'Summarize completed work, remaining steps and any unverified cleanup. End with a short “Temporary configuration memo” section without credentials, or “None” if empty.'
  }
  const why = cause === 'budget' ? '已触发设定的费用限额，开始自动收尾。' : '可用余额不足，开始自动收尾。'
  return why + '剩余款项有限，请立即停止原任务，精简输出。'
    + (firstStep ? '本条与原请求同一步送达，绝不启动原任务，不调用任何工具，请说明尚未开始。'
      : '保留已完成的成果，禁止补做已取消的操作、删除文件或展开新工作。只在原值和归属明确时，使用必要工具恢复本任务引入且未经要求保留的临时系统改动，核实结果。无法确认的留待人工处理。')
    + '简要说明已完成的进度、待办和未核实的收尾事项。末尾用“临时配置备忘”小节简记必要配置，不含凭据，没有则写“无”。'
}

export function cleanupInstruction(language) {
  if (language === 'en') {
    return 'The user chose Finish gracefully. The current step is allowed to complete first. Then enter wrap-up mode: stop new features, new investigation and out-of-scope work. Judge each change made by this task: keep what the user explicitly requested, and undo only task-side effects that the user did not ask to keep and that affect the user\'s normal use of the device. Do not undo task results or delete files.\n'
      + '- Judgment rule: keep settings or outcomes the user explicitly asked to keep or change (for example, if the user asked to permanently change a gateway or proxy setting). Restore temporary system changes made only for debugging, testing or bypassing a problem that are no longer needed and would affect normal device use. Do not blindly restore changes that are ambiguous; verify the user\'s intent and the actual effect first.\n'
      + '- Restore these temporary device-affecting side effects when they were not requested to persist: gateway, proxy, DNS, VPN, routes, firewall, hosts, network adapters, port forwarding, system or global environment variables, system or application settings, login state, scheduled tasks, services, startup items, background processes, temporary services, listening ports and mounts started by this task.\n'
      + '- Keep task deliverables: do not delete or roll back files, directories, code, docs, data or project dependencies created or changed by this task, and do not undo results the user wanted. Only if a file change itself directly alters system behavior and affects normal device use, restore that setting rather than deleting the user\'s file.\n'
      + '- Use the recorded tool results for this turn to identify actual changes. Calls cancelled before dispatch never ran. Never retry them. Before restoring anything, verify its previous value, current value and ownership. If any are uncertain or a later change conflicts, leave it untouched. After each restoration perform a separate read-only check. List verified items, unverified items and outstanding actions separately. Do not equate command success with restoration.\n'
      + '- After finishing, reply with a short summary of which temporary device-affecting changes were reverted, which user-requested changes or deliverables were kept, and anything needing human attention. End the summary with a section named "Temporary configuration memo" so the next task can recall it quickly: list the temporary system settings used or changed by this task, their temporary values, original or restored values, whether they were restored or kept at the user\'s request, and any services or ports involved. Also note what temporary settings may need to be reapplied if a similar task continues later. Do not record passwords, tokens or other secrets; write "None" if there are none. Then finish immediately. Do not call further tools or start new work.'
  }
  return '用户选择了优雅结束。当前步骤会先完成，请直接进入收尾阶段：停止新功能、新调查和范围外工作。请逐项判断本任务造成的改动：用户明确要求保留的改动就保留；只撤销那些用户没有要求保留、会影响用户正常使用设备的任务副作用。不要把任务成果改回去，也不要删除文件。\n'
    + '- 判断标准：用户明确要求保留或修改的设置与成果（例如用户要求把网关或代理永久改为某个值）应当保留；如果只是为了调试、测试、验证或绕过问题而临时改动系统，任务结束后不再需要、并且会影响用户正常使用设备，才恢复原状。无法判断改动是否为用户所需或是否会影响正常使用时，先核对上下文和实际作用，不要盲目恢复。\n'
    + '- 需要恢复的临时系统副作用包括但不限于：网关、代理、DNS、VPN、路由、防火墙、hosts、网络适配器、端口转发、系统或全局环境变量、系统或应用设置、登录状态、计划任务、服务、开机启动项，以及本任务启动的后台进程、临时服务、监听端口或挂载项。\n'
    + '- 保留任务产物：文件、目录、代码、文档、数据、项目依赖和任务成果不要删除或回滚。只有当某个文件改动本身就是会影响设备正常使用的系统级配置时，才恢复该配置项，而不是删除用户文件。\n'
    + '- 逐项核对本轮实际工具结果。派发前被取消的调用没有执行，不得补做。只在原值、现值、归属均明确且没有更新冲突时才恢复。无法确认时保持现状。每次恢复后用独立只读检查核实，命令成功不能证明已恢复。分别列出已核实、未核实和仍需人工处理的项目，说明依据。\n'
    + '- 收尾完成后，先简短总结：撤销了哪些影响正常使用设备的临时改动、保留了哪些用户要求或任务成果、还有什么需要人工处理。然后在总结末尾写一个“临时配置备忘”小节，方便下次任务快速回忆：列出本任务使用或改动过的临时系统配置及其临时值、原值或恢复后的值、是否已恢复或按用户要求保留，以及涉及的服务或端口；同时注明如果下次继续类似任务，哪些临时配置可能需要重新设置。不要记录密码、令牌等凭据；没有则写“无”。写完立即结束，不要再调用工具或开始新的工作。'
}

// Only live control state belongs here. No fabricated user message, replay or new turn.
export class TaskControls {
  constructor(agents, changed = () => {}) {
    this.agents = agents
    this.changed = changed
    this.runs = new Map()
    this.trees = new Map()
    this.owners = new Map()
    this.quotaChildren = new WeakSet()
  }

  current(agent) {
    if (agent.status !== 'running') return
    const boundary = this.agents.turnBoundaryOf(agent.session)
    if (boundary.openTurnStartSeq == null) return
    let run = this.runs.get(agent)
    if (run && run.start !== boundary.openTurnStartSeq) {
      this.release(agent)
      run = undefined
    }
    if (!run) {
      run = { start: boundary.openTurnStartSeq, turn: boundary.lastTurn, phase: 'running', token: randomUUID(), held: new Set() }
      this.runs.set(agent, run)
    }
    return run
  }

  transition(agent, run, phase, stopCause) {
    run.phase = phase
    run.token = randomUUID()
    if (phase === 'stopping') this.interrupt(agent, stopCause)
    if (phase !== 'paused') for (const wake of run.held) wake()
    this.changed(agent, true)
  }

  handle(action, input) {
    if (!input || typeof input.sessionId !== 'string' || !Number.isSafeInteger(input.turn)) return failure('invalid')
    const agent = this.agents.get(input.sessionId)
    if (!agent || agent.session.header.origin === 'subagent') return failure('inactive')
    const run = this.current(agent)
    if (!run || run.turn !== input.turn) return failure('inactive')
    if (action !== 'state') {
      if (input.token !== run.token) return failure('stale')
      if (!Object.hasOwn(actions[run.phase], action)) return failure('invalid')
      if (action === 'finish') {
        try { this.enqueueCleanup(agent, run, input.language) } catch { return failure('failed') }
      }
      if (action === 'force') this.discardCleanup(agent, run)
      if (action === 'finish' || action === 'force') this.stopLinked(agent)
      // Local Resume remains independent of children paused by the link.
      this.trees.get(agent)?.membersPaused.delete(agent)
      this.transition(agent, run, actions[run.phase][action])
    }
    return { ok: true, value: { phase: run.phase, token: run.token } }
  }

  finishForBalance(agent, language = 'zh', exhausted = false, cause = 'low') {
    if (!agent || this.agents.get(agent.id) !== agent || agent.session.header.origin === 'subagent'
        || this.owners.has(agent)) return failure('inactive')
    if (!isAutoExit(cause)) return failure('invalid')
    const run = this.current(agent)
    if (!run) return failure('inactive')
    if (run.phase !== 'running' || run.cleanup) return failure('busy')
    if (exhausted && cause === 'low') cause = 'empty'
    exhausted = exhausted || cause === 'empty'
    try {
      // Persist the reason even for an immediate stop. The projection can
      // recover the intent before this turn's next step is admitted.
      this.enqueueCleanup(agent, run, language, cause)
    } catch {
      if (exhausted) {
        this.stopForQuota(agent)
        this.transition(agent, run, 'stopping', { kind: 'hook', reason: EXHAUSTED })
      }
      return failure('failed')
    }
    this.stopForQuota(agent)
    if (exhausted) {
      this.discardCleanup(agent, run)
      this.transition(agent, run, 'stopping', { kind: 'hook', reason: EXHAUSTED })
    } else {
      this.transition(agent, run, 'finishing')
    }
    return { ok: true, value: { phase: run.phase, token: run.token } }
  }

  stopForQuota(agent) {
    if (this.agents.get(agent.id) !== agent || agent.session.header.origin === 'subagent') return
    const run = this.runs.get(agent)
    // Reject late arrivals even if no child existed at the trigger time.
    if (run) {
      run.endLinked = true
      run.quotaStop = true
    }
    const tree = this.trees.get(agent)
    if (tree) this.cancelChildren(agent, tree, true)
  }

  enqueueCleanup(agent, run, language, autoExit) {
    // Leave only a non-executable marker in the durable inbox. Unlike steer(),
    // inject() cannot start a fresh turn while an existing abort is unwinding.
    const cleanup = cleanupState(randomUUID(), language, autoExit)
    run.cleanup = cleanup
    try {
      this.parkPending(agent)
      agent.inject({
        id: cleanup.id, role: 'user', content: [],
        source: { kind: CLEANUP_SOURCE, mode: 'graceful', turn: run.turn, start: run.start,
          ...(cleanup.autoExit ? { autoExit: cleanup.autoExit } : {}) },
      })
    } catch (error) {
      this.discardCleanup(agent, run)
      throw error
    }
  }

  parkPending(agent) {
    // Keep the order DSH would have delivered at the next step boundary.
    let index = 0
    for (const message of [...agent.inbox.nextStep]) {
      if (humanInput(message)) this.parkInput(agent, message, index++)
    }
  }

  parkInput(agent, message, index = Infinity) {
    const inbox = agent.inbox
    const pos = inbox.nextStep.findIndex(m => m.id === message.id)
    if (pos < 0) return
    const [original] = inbox.splice('next-step', pos, 1, [])
    try {
      inbox.splice('next-turn', index, 0, [original])
    } catch (error) {
      // Keep the original identity, content and attachments even if the
      // second splice is rejected. Avoid re-entering this move on rollback.
      if (!inbox.nextTurn.some(m => m.id === original.id)) {
        const run = this.runs.get(agent)
        run.restoring = true
        try { inbox.splice('next-step', pos, 0, [original]) }
        finally { run.restoring = false }
      }
      throw error
    }
  }

  queueId(agent) {
    if (agent.status !== 'idle' || agent.inbox.nextStep.some(humanInput)) return null
    const first = agent.inbox.nextTurn[0]
    // An unadmitted cleanup continuation can also be returned to this queue.
    return first?.source?.kind === 'user' ? first.id : null
  }

  async releaseQueue(agent, input) {
    if (agent.status !== 'idle') return failure('busy')
    if (!input.queueId || input.queueId !== this.queueId(agent)) return failure('stale')
    try {
      return await agent.runMaintenance(async signal => {
        if (signal.aborted || this.agents.get(agent.id) !== agent || input.queueId !== this.queueId(agent)) {
          return failure('stale')
        }
        // A waking send during maintenance only latches the driver. Remove
        // this inert marker before the lock opens: DSH consumes the real
        // queue head, without deleting or re-submitting any user's message.
        const id = randomUUID()
        try {
          agent.send({ id, role: 'user', content: [], source: { kind: CLEANUP_SOURCE, mode: 'wake' } },
            'next-step', true)
        } finally {
          agent.inbox.remove(id)
        }
        return { ok: true, value: { accepted: true } }
      })
    } catch { return failure('failed') }
  }

  prepareMessages(agent, turn, messages, step) {
    // Admit the continuation before committing any messages. The session
    // event observer cannot splice the inbox during a session append.
    const resumed = messages.find(resumesCleanup)
    const run = resumed ? this.current(agent) : this.runs.get(agent)
    if (resumed && run?.phase === 'running') {
      run.cleanup = cleanupState(resumed.id, resumed.source.language, resumed.source.autoExit)
      if (run.cleanup.autoExit) this.stopForQuota(agent)
      this.transition(agent, run, 'finishing')
      this.parkPending(agent)
    }
    if (resumed || (run?.phase === 'finishing' && run.turn === turn && step > 1)) {
      // The driver may already have claimed steering messages while another
      // pre-step hook was waiting. Return them before admitting cleanup.
      // DSH's returnClaims() skips ids that are already pending on abort.
      const claimed = messages.filter(humanInput)
      if (claimed.length) {
        const ids = new Set(agent.inbox.nextTurn.map(m => m.id))
        const missing = claimed.filter(m => !ids.has(m.id))
        if (missing.length) agent.inbox.splice('next-turn', 0, 0, missing)
        messages = messages.filter(m => !humanInput(m))
      }
    }
    // A finish can arrive while pre-step is suspended *after* its inbox
    // claim. Use that same step rather than requesting another ordinary reply.
    if (run?.phase === 'finishing' && run.turn === turn && run.cleanup && !run.cleanup.started) {
      const pending = agent.inbox.nextStep.find(m => m.id === run.cleanup.id && m.source.kind === CLEANUP_SOURCE)
      if (pending && !messages.some(m => m.id === pending.id) && agent.inbox.remove(pending.id)) {
        messages = [...messages, pending]
      }
    }
    return messages.flatMap(message => {
      const source = message.source
      if (source?.kind !== CLEANUP_SOURCE) return [message]
      if (!run || run.phase !== 'finishing' || run.cleanup?.id !== message.id || run.cleanup.started
          || run.turn !== turn || source.turn !== turn || source.start !== run.start) return []
      const { language, autoExit } = run.cleanup
      if (autoExit && step === 1) run.cleanup.noTools = true
      const text = autoExit ? automaticInstruction(language, autoExit, step === 1) : cleanupInstruction(language)
      return [{ ...message, content: [{ type: 'text', text }] }]
    })
  }

  blocksTool(agent) {
    const run = this.runs.get(agent)
    return run?.phase === 'stopping' || (run?.phase === 'finishing' && (!run.cleanup?.started || !!run.cleanup.noTools))
  }

  discardCleanup(agent, run) {
    const pending = run.cleanup
    run.cleanup = undefined
    if (!pending) return
    const clear = () => {
      try { removePending(agent, CLEANUP_SOURCE, pending.id) } catch { /* session closing */ }
    }
    clear()
    // During unload no plugin hooks remain to observe the returned claim.
    if (!pending.started) agent.whenIdle?.().then(clear, clear)
  }

  // Follow the injected instruction through committed Session events. A final
  // cleanup answer is a non-interrupted assistant message with no tool calls.
  observeEvent(agent, event) {
    const appended = event.type === 'user/message' && event.surfaceOp === 'append'
    if (appended && resumesCleanup(event.data)) {
      const current = this.current(agent)
      if (current && current.phase === 'running') {
        current.cleanup = cleanupState(event.data.id, event.data.source.language, event.data.source.autoExit)
        if (current.cleanup.autoExit) this.stopForQuota(agent)
        this.transition(agent, current, 'finishing')
      }
    }
    const run = this.runs.get(agent)
    if (!run?.cleanup) return
    if (appended && event.data.id === run.cleanup.id) {
      run.cleanup.started = true
      run.cleanup.finalAnswer = false
    } else if (run.cleanup.finalAnswer || run.cleanup.limited) {
      // Steering can add another step to this same turn. Never use its reply
      // as a replacement memo, even if the first answer lacked a memo.
      return
    } else if (event.type === 'tool/result' && run.cleanup.started) {
      const key = event.data.message.isError ? 'failed' : 'succeeded'
      run.cleanup.evidence[key]++
    } else if (event.type === 'assistant/message' && run.cleanup.started) {
      const content = event.data.message.content
      const terminal = event.data.stream?.findLast(row => row.type === 'chunk' && row.chunk.type === 'finish')
      run.cleanup.limited = terminal?.chunk.reason.kind === 'max-tokens'
      run.cleanup.finalAnswer = !event.data.interrupted
        && !run.cleanup.limited
        && !content.some(block => block.type === 'tool-call')
        && (!run.cleanup.autoExit || completedCleanupText(event.data))
      if (run.cleanup.autoExit && !run.cleanup.finalAnswer && !run.cleanup.limited) {
        const calledTool = content.some(block => block.type === 'tool-call')
        run.cleanup.rejected = calledTool && run.cleanup.noTools
        run.cleanup.missingText = !calledTool
      }
      if (run.cleanup.finalAnswer) {
        run.cleanup.summary = content
          .filter(block => block.type === 'text')
          .map(block => block.text)
          .join('\n')
          .trim()
      }
    }
  }

  takeCleanupMemo(agent, reason) {
    const cleanup = this.runs.get(agent)?.cleanup
    const parked = reason?.kind === 'aborted' && reason.reason?.kind === 'hook' && reason.reason.reason === PARKED
    if (reason?.kind !== 'completed' && !parked) return null
    if (!cleanup?.finalAnswer || !cleanup.summary || cleanup.taken) return null
    cleanup.taken = true
    return { summary: cleanup.summary, language: cleanup.language, evidence: cleanup.evidence }
  }

  finishCleanupAtStepEnd(agent) {
    const run = this.runs.get(agent)
    if (run?.phase !== 'finishing' || !run.cleanup) return false
    if (run.cleanup.rejected) {
      // A model ignoring the first-step stop cannot burn more requests in
      // a loop of rejected tool calls. Leave a cleanup-only checkpoint.
      this.interrupt(agent, { kind: 'hook', reason: FIRST_STEP_TOOL })
      return true
    }
    if (!run.cleanup.finalAnswer && !run.cleanup.limited && !run.cleanup.missingText) return false
    run.cleanup.settled = true
    // A normal completion drains follow-ups automatically. Leave them parked
    // after cleanup, including input submitted during the final response.
    if (agent.inbox.nextTurn.length === 0) return false
    agent.cancel({ kind: 'hook', reason: run.cleanup.limited ? LIMITED : PARKED }, { keepInbox: true })
    return true
  }

  // A direct (next-step) message from the person using the app is an explicit
  // request to continue this turn. Queued next-turn messages and internal
  // agent/context messages must not release the pause gate.
  resumeForInput(agent, message) {
    if (!agent || message?.source?.kind !== 'user') return false
    const run = this.runs.get(agent)
    if (run?.phase === 'finishing' && !run.restoring && humanInput(message)) {
      this.parkInput(agent, message)
      // Another extension may be holding the final turn-stopping hook.
      // There will be no further step/end before DSH checks its queue.
      if (run.cleanup?.settled) this.finishCleanupAtStepEnd(agent)
      return false
    }
    if (!run || run.phase !== 'paused') return false
    if (!agent.inbox.nextStep.some(pending => pending.id === message.id)) return false
    const owner = this.owners.get(agent)
    const root = owner ?? agent
    const tree = this.trees.get(root)
    if (tree?.linked) {
      // Continuing the linked task resumes the members held by the link. A
      // parent paused before linking remains recoverable by its own Resume.
      this.unlink(root, tree)
      const remaining = this.runs.get(agent)
      if (remaining?.phase === 'paused') this.transition(agent, remaining, 'running')
      return true
    }
    tree?.membersPaused.delete(agent)
    this.transition(agent, run, 'running')
    return true
  }

  // Runtime membership, not the persistent list of every former teammate.
  // rootOf validates the exact resident agent and covers grandchildren too.
  attach(agent, subagents) {
    if (!agent || agent.status !== 'running' || !subagents || this.owners.has(agent)) return
    let root
    try { root = subagents.rootOf(agent) } catch { return }
    if (!root || root === agent || this.agents.get(root.id) !== root) return
    let tree = this.trees.get(root)
    if (!tree) {
      tree = { children: new Set(), membersPaused: new Set(), linked: false }
      this.trees.set(root, tree)
    }
    this.owners.set(agent, root)
    tree.children.add(agent)
    tree.key = randomUUID()
    const parent = this.runs.get(root)
    if (parent?.endLinked) this.interrupt(agent, parent.quotaStop ? { kind: 'parent' } : undefined)
    else if (tree.linked) this.holdMember(tree, agent)
    this.changed(root)
  }

  holdMember(tree, agent) {
    const run = this.current(agent)
    if (!run || run.phase !== 'running') return
    tree.membersPaused.add(agent)
    this.transition(agent, run, 'paused')
  }

  turnStarted(agent) {
    // Hold newly activated descendants, not the user's next independent turn.
    const tree = this.trees.get(this.owners.get(agent))
    if (tree?.linked) this.holdMember(tree, agent)
  }

  detach(agent) {
    const root = this.owners.get(agent)
    if (!root) return
    if (this.quotaChildren.delete(agent)) {
      // DSH cannot settle an activation with a pending inbox. Cancellation
      // before step/start can return the child's own bootstrap prompt. Drop
      // only internal team messages, never the parent's queue or user input.
      for (const message of [...agent.inbox.nextStep, ...agent.inbox.nextTurn]) {
        if (['agent-message', 'subagent-settled'].includes(message.source?.kind)) {
          agent.inbox.remove(message.id)
        }
      }
    }
    this.owners.delete(agent)
    const tree = this.trees.get(root)
    tree.membersPaused.delete(agent)
    tree.children.delete(agent)
    tree.key = randomUUID()
    // The last child left: a held parent stays individually resumable.
    if (!tree.children.size) this.trees.delete(root)
    this.changed(root)
  }

  dropTree(root) {
    const tree = this.trees.get(root)
    if (!tree) return
    for (const child of tree.children) {
      if (tree.membersPaused.has(child) && this.paused(child)) this.interrupt(child)
      this.owners.delete(child)
    }
    this.trees.delete(root)
    this.changed(root)
  }

  unlink(root, tree) {
    tree.linked = false
    tree.key = randomUUID()
    // Do not release a parent that was already individually paused.
    for (const agent of tree.membersPaused) {
      const run = this.runs.get(agent)
      if (run?.phase === 'paused') this.transition(agent, run, 'running')
    }
    tree.membersPaused.clear()
    this.changed(root)
  }

  link(action, root, input) {
    const tree = this.trees.get(root)
    const run = this.current(root)
    if (!tree || !tree.children.size || input.treeKey !== tree.key || (run?.token ?? null) !== input.token) return failure('stale')
    if (action === 'link' && !tree.linked && !this.ending(root)) {
      tree.linked = true
      tree.key = randomUUID()
      this.holdMember(tree, root)
      for (const child of tree.children) this.holdMember(tree, child)
      this.changed(root)
    } else if (action === 'unlink' && tree.linked) this.unlink(root, tree)
    else return failure('invalid')
    return { ok: true, value: { linked: tree.linked } }
  }

  stopLinked(root) {
    const tree = this.trees.get(root)
    if (!tree?.linked) return
    const run = this.runs.get(root)
    if (run) run.endLinked = true
    this.cancelChildren(root, tree)
  }

  stopChildren(root, input) {
    const tree = this.trees.get(root)
    const run = this.current(root)
    if (!tree || !tree.children.size || tree.key !== input.treeKey || (run?.token ?? null) !== input.token) {
      return failure('stale')
    }
    const stopped = this.cancelChildren(root, tree)
    return stopped ? { ok: true, value: { stopped } } : failure('inactive')
  }

  cancelChildren(root, tree, forQuota = false) {
    // Snapshot runtime membership only. A reused session id must not let an
    // old control cancel a new task or a task in a different conversation.
    tree.key = randomUUID()
    tree.linked = false
    tree.membersPaused.clear()
    let stopped = 0
    for (const child of [...tree.children]) {
      if (this.owners.get(child) !== root || this.agents.get(child.id) !== child
          || child.status !== 'running' || this.stopping(child)) continue
      const run = this.current(child)
      const cause = forQuota ? { kind: 'parent' } : undefined
      if (run) this.transition(child, run, 'stopping', cause)
      else this.interrupt(child, cause)
      stopped++
    }
    this.changed(root)
    return stopped
  }

  interrupt(agent, cause = { kind: 'user' }) {
    // Match the product's Stop policy: never purge the user's follow-up queue.
    if (cause.kind === 'parent' && this.owners.has(agent)) this.quotaChildren.add(agent)
    agent.cancel(cause, { keepInbox: true })
  }

  release(agent, reason) {
    // A normal end after "resume parent only" intentionally leaves the
    // children paused. A cancellation, failure or truncated turn must not.
    if (reason && reason.kind !== 'completed') this.stopLinked(agent)
    this.trees.get(this.owners.get(agent) ?? agent)?.membersPaused.delete(agent)
    const run = this.runs.get(agent)
    if (!run) return
    this.runs.delete(agent)
    for (const wake of run.held) wake()
    this.changed(agent)
  }

  dispose() {
    for (const [agent, run] of this.runs) {
      // Removing the plugin must not silently authorize paused tools to run.
      if ((run.phase === 'paused' || run.phase === 'finishing') && agent.status === 'running') {
        this.discardCleanup(agent, run)
        this.interrupt(agent)
      }
      this.release(agent)
    }
    this.trees.clear()
    this.owners.clear()
  }

  paused(agent) { return this.runs.get(agent)?.phase === 'paused' }
  ending(agent) {
    const phase = this.runs.get(agent)?.phase
    return phase === 'finishing' || phase === 'stopping'
  }
  stopping(agent) { return this.runs.get(agent)?.phase === 'stopping' }

  async wait(agent, signal) {
    while (!signal.aborted && this.paused(agent)) {
      const { held } = this.runs.get(agent)
      await new Promise(resolve => {
        const wake = () => {
          held.delete(wake)
          signal.removeEventListener('abort', wake)
          resolve()
        }
        held.add(wake)
        signal.addEventListener('abort', wake, { once: true })
      })
    }
  }

  // Cooperative backpressure on the *same* iterator, never a cancel-and-resend.
  async *stream(agent, signal, source) {
    if (this.paused(agent)) await this.wait(agent, signal)
    if (this.stopping(agent) && !signal.aborted) this.interrupt(agent)
    signal.throwIfAborted()
    for await (const chunk of source) {
      if (this.paused(agent)) await this.wait(agent, signal)
      signal.throwIfAborted()
      yield chunk
    }
  }
}
