import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'

const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
const point = { turn: 1, end: 31, kind: 'interrupted', created: 10 }

// Minimal slot and hook harness. Keep hook state until a component key changes.
// DOM positioning, focus and host rendering still require a DSH smoke test.
function client({ language = 'zh', call, state = null, active = !!state, checkpoint = point, waiting = false, report, usage } = {}) {
  const slots = {}, locales = {}, components = new Map(), timers = new Map()
  const layouts = [], sections = {}
  let plugin, hooks, cursor
  const react = {
    createElement: (type, props, ...children) => ({ type, props: props ?? {}, children: children.flat() }),
    Fragment: 'fragment',
    useState(value) {
      const store = hooks, index = cursor++
      if (!(index in store)) store[index] = value
      return [store[index], next => { store[index] = next }]
    },
    useRef: current => hooks[cursor++] ??= { current },
    useId: () => 'test-id',
    useLayoutEffect(fn) { layouts.push(fn) },
    useEffect(fn, deps) {
      const previous = hooks[cursor]
      if (!previous || deps.some((d, i) => previous.deps[i] !== d)) {
        previous?.dispose?.()
        hooks[cursor] = { deps, dispose: fn() }
      }
      cursor++
    },
    useSyncExternalStore: (_, get) => get() ?? state,
  }
  function render({ type, props }) {
    let instance = components.get(type)
    if (!instance || instance.key !== props.key) {
      instance?.hooks.forEach(h => h?.dispose?.())
      components.set(type, instance = { key: props.key, hooks: [] })
    }
    hooks = instance.hooks
    cursor = 0
    return type(props)
  }
  runInNewContext(source, {
    window: { __ModuleLoader__: { load: entry => { plugin = entry.factory(() => react) } } },
    document: { createElement: () => ({ dataset: {} }), head: { appendChild() {} } },
    CSS: { escape: s => s }, AbortController,
    setTimeout: (fn, ms) => { timers.set(fn, ms); return fn },
    clearTimeout: fn => timers.delete(fn),
  })
  const openTurn = { getSnapshot: () => state?.turn ?? null }
  plugin.apply({
    locale: {
      bind: () => key => locales[language][key] ?? key,
      register: (_, dicts) => { Object.assign(locales, dicts) },
      getLocale: () => ({ active: language }),
    },
    effect: fn => fn(),
    slots: { inject: (_, fn) => fn(), register: (options, slot) => {
      slots[options.name] = slot
      sections[options.name] = options
    } },
    uiConversation: { binding: () => ({ openTurn }) },
    uiSession: { pendingInteractions: { getSnapshot: () => new Set(waiting ? ['s'] : []) } },
    connection: { rpc: { call }, generation: { getSnapshot: () => ({ id: 1 }) } },
  })
  const input = { draft: '', phase: 'plain', attachmentIds: [], queue: [] }
  const props = {
    sessionId: 's',
    useInput: fn => fn(input),
    useSession: fn => fn({ running: active, openState: 'open', pendingSubmissions: [] }),
    useAccess: () => true,
    useProjection: (name, fn) => name === 'localTaskCheckpoint' ? checkpoint
      : fn(({ localTaskCleanupStatus: report, localTaskUsage: usage })[name]),
    useDocumentPortal: () => 'portal',
  }
  const right = () => render({ type: slots['conversation.input.right'], props })
  const controls = () => render(right().children[0])
  const bundle = () => render({ type: slots['plugins.bundle.config'], props: { view: 'page' } })
  const dialog = (parent = right) => {
    const entry = find(parent(), el => el.type?.name === 'SettingsDialog')
    return entry ? render(entry) : null
  }
  function menu() {
    const node = controls()
    const arrow = find(node, el => el.props.className === 'ltc-arrow')
    if (!arrow.props['aria-expanded']) arrow.props.onClick()
    return render(find(controls(), el => typeof el.type === 'function'))
  }
  return { input, dock: () => render(slots['conversation.input.dock'](props)), controls, menu, timers, layouts,
    settings: () => render(slots['settings.section']()), section: sections['settings.section'],
    dialog, bundle, bundleKey: sections['plugins.bundle.config'].key }
}

function find(node, match) {
  if (!node?.children) return
  if (match(node)) return node
  for (const child of node.children) {
    const found = find(child, match)
    if (found) return found
  }
}
const text = node => typeof node === 'string' ? node : node?.children?.map(text).join('') ?? ''
const button = (node, label) => find(node, el => el.type === 'button' && text(el).startsWith(label))

for (const edit of [{ draft: '下一条' }, { attachmentIds: ['file'] }]) {
  test('continuation stays mounted during ' + Object.keys(edit)[0] + ' changes', async () => {
    let finish, signal
    const ui = client({ call: (_, action, payload, abort) => {
      assert.equal(action, 'continue')
      assert.equal(payload.sessionId, 's')
      signal = abort
      return new Promise(resolve => { finish = resolve })
    } })
    const pending = button(ui.dock(), '断点续写').props.onClick()
    Object.assign(ui.input, edit)
    assert.match(text(ui.dock()), /正在续写/)
    assert.equal(signal.aborted, false)
    finish({ ok: false, error: { code: 'busy' } })
    await pending
    assert.match(text(ui.dock()), /已有任务或待发消息/)
  })
}

for (const language of ['zh', 'en']) {
  test('cleanup continuation has a distinct label and keeps the server protocol (' + language + ')', async () => {
    let sent
    const ui = client({ language, checkpoint: { ...point, cleanup: true }, call: (_, action, payload) => {
      sent = { action, ...payload }
      return { ok: true, value: { accepted: true } }
    } })
    const dock = ui.dock()
    assert.match(text(dock), language === 'zh' ? /不恢复原任务/ : /original task will stay stopped/)
    await button(dock, language === 'zh' ? '仅继续收尾' : 'Continue cleanup only').props.onClick()
    assert.deepEqual(sent, { action: 'continue', sessionId: 's', turn: 1, end: 31, created: 10, language })
    assert.equal(ui.dock(), null)
  })
}

test('a child warning appears during a parent wait and dismisses independently', () => {
  const warning = { id: 'a', scope: 'child', tool: 'pwsh', minutes: 1, since: 5 }
  const ui = client({ state: { turn: 1, phase: 'running', warning }, waiting: true })
  assert.match(text(ui.dock()), /子代理 · pwsh · 已 1 分钟/)
  find(ui.dock(), el => el.props['aria-label'] === '收起提示').props.onClick()
  assert.equal(ui.dock(), null)
  warning.id = 'b'
  assert.match(text(ui.dock()), /子代理/)
})

test('stop timeout removes the pill that hides native Stop', () => {
  const ui = client({ state: { turn: 1, phase: 'stopping' } })
  assert.match(ui.controls().props.className, /ltc-pill/)
  for (const [fire, delay] of ui.timers) if (delay === 8000) fire()
  assert.equal(ui.controls(), null)
})

test('cleanup notice shows tool counts without claiming a verified restoration', () => {
  const ui = client({ checkpoint: null, report: { end: 9, succeeded: 1, failed: 2 } })
  assert.match(text(ui.dock()), /1 成功.*2 失败.*请核对实际设置/)
  find(ui.dock(), el => el.props['aria-label'] === '收起提示').props.onClick()
  assert.equal(ui.dock(), null)
  const noTools = client({ checkpoint: null, report: { end: 10, succeeded: 0, failed: 0 } })
  assert.match(text(noTools.dock()), /本次收尾未调用工具/)
})

test('memo loads on request and needs confirmation before local deletion', async () => {
  const state = { turn: 1, phase: 'running', hasMemo: false }
  const requests = []
  const ui = client({ state, call: (_, action, payload) => {
    requests.push({ action, ...payload })
    return { ok: true, value: action === 'memo' ? { summary: '本地摘要', evidence: '工具成功 1 次' } : { removed: true } }
  } })
  assert.equal(button(ui.menu(), '查看收尾备忘'), undefined)
  state.hasMemo = true
  await button(ui.menu(), '查看收尾备忘').props.onClick()
  assert.match(text(ui.menu()), /模型自述.*工具成功 1 次.*本地摘要/)
  button(ui.menu(), '删除本地备忘').props.onClick()
  assert.match(text(ui.menu()), /聊天历史.*保留/)
  assert.equal(requests.length, 1)
  button(ui.menu(), '取消').props.onClick()
  assert.equal(requests.length, 1)
  button(ui.menu(), '删除本地备忘').props.onClick()
  await button(ui.menu(), '确认删除').props.onClick()
  assert.deepEqual(requests, ['memo', 'forget'].map(action => ({ action, sessionId: 's', language: 'zh' })))
  assert.match(text(ui.menu()), /已删除本地备忘/)
  assert.doesNotMatch(text(ui.menu()), /本地摘要/)
  assert.ok(button(ui.menu(), '强制结束'))
})

test('native replacement is scoped and restores Stop on hidden slot, Send, ambiguous markup or unmount', () => {
  const ui = client({ state: { turn: 1, phase: 'running' } })
  const control = ui.controls()
  let sync, hidden = false
  class Watch {
    constructor(fn) { sync = fn }
    observe() {}
    disconnect() {}
  }
  const view = { MutationObserver: Watch, ResizeObserver: Watch, getComputedStyle: () => ({ visibility: 'visible' }) }
  const card = { ownerDocument: { defaultView: view }, querySelectorAll: () => [pill] }
  const attrs = { 'aria-label': 'input.stop', 'aria-busy': 'false' }
  const native = { tagName: 'BUTTON', hasAttribute: k => k in attrs, getAttribute: k => attrs[k],
    removeAttribute: k => { delete attrs[k] }, setAttribute: (k, v) => { attrs[k] = v } }
  const trailing = { parentElement: card, children: [native] }
  const pill = { parentElement: trailing, closest: selector => selector === '[hidden]' ? hidden : card, getClientRects: () => [1] }
  control.props.ref.current = pill
  const dispose = ui.layouts.at(-1)()
  assert.ok('data-ltc-stop' in attrs)
  hidden = true
  sync()
  assert.ok(!('data-ltc-stop' in attrs))
  hidden = false
  attrs['aria-label'] = 'Send'
  sync()
  assert.ok(!('data-ltc-stop' in attrs))
  attrs['aria-label'] = 'input.stop'
  trailing.children.push(native)
  sync()
  assert.ok(!('data-ltc-stop' in attrs))
  trailing.children.pop()
  sync()
  assert.ok('data-ltc-stop' in attrs)
  dispose()
  assert.ok(!('data-ltc-stop' in attrs))
})

test('cold memo stays private until opened and expired deletion targets the viewed record', async () => {
  const calls = []
  const state = { cold: true, turn: null, phase: null, children: 0, hasMemo: true }
  const ui = client({ state, active: false, checkpoint: null, call: (_, action, payload) => {
    calls.push({ action, ...payload })
    return { ok: true, value: action === 'memo'
      ? { memoryId: 'm1', expired: true, summary: '备忘内容' } : { removed: true } }
  } })
  assert.doesNotMatch(text(ui.dock()), /备忘内容/)
  await button(ui.dock(), '查看收尾备忘').props.onClick()
  assert.match(text(ui.dock()), /不会自动载入.*备忘内容/)
  button(ui.dock(), '删除本地备忘').props.onClick()
  assert.equal(calls.length, 1)
  await button(ui.dock(), '确认删除').props.onClick()
  assert.deepEqual(calls[1], { action: 'forget', language: 'zh', sessionId: 's', memoryId: 'm1' })
  assert.match(text(ui.dock()), /已删除本地备忘/)
})

test('queue stays held until explicitly released and excludes stale continuations', async () => {
  const calls = []
  const state = { turn: null, phase: null, queueId: 'q1' }
  const ui = client({ state, active: false, call: (_, action, payload) => {
    calls.push({ action, ...payload })
    return { ok: true, value: {} }
  } })
  assert.doesNotMatch(text(ui.dock()), /断点续写/)
  assert.equal(calls.length, 0)
  await button(ui.dock(), '确认发送').props.onClick()
  assert.deepEqual(calls, [{ action: 'releaseQueue', sessionId: 's', queueId: 'q1' }])
  const running = client({ state: { turn: 2, phase: 'finishing', queueId: 'q2' } })
  assert.match(text(running.dock()), /排队/)
  assert.equal(button(running.dock(), '确认发送'), undefined)
})

test('stopping children needs current group confirmation even on an idle parent', async () => {
  const state = { turn: null, phase: null, linked: true, children: 2, token: null, treeKey: 'a' }
  const calls = []
  const ui = client({ state, active: false, call: (_, action, payload) => {
    calls.push({ action, ...payload })
    return { ok: true, value: {} }
  } })
  button(ui.dock(), '结束子代理').props.onClick()
  assert.ok(button(ui.dock(), '确认结束'))
  state.treeKey = 'b'
  assert.equal(button(ui.dock(), '确认结束'), undefined)
  button(ui.dock(), '结束子代理').props.onClick()
  button(ui.dock(), '取消').props.onClick()
  assert.equal(calls.length, 0)
  button(ui.dock(), '结束子代理').props.onClick()
  await button(ui.dock(), '确认结束').props.onClick()
  assert.deepEqual(calls, [{ action: 'stopChildren', sessionId: 's', treeKey: 'b', token: null }])
  const running = client({ state: { ...state, turn: 1, phase: 'paused' } })
  for (const label of ['优雅结束', '强制结束']) assert.match(text(button(running.menu(), label)), /一并中断/)
})

test('usage expands by agent, keeps reasoning in output, and labels estimates and partial charges', () => {
  const row = { child: 0, provider: 'deepseek', model: 'pro', input: 21, cacheRead: 10, cacheWrite: 1,
    output: 8, reasoning: 2, total: 40, cost: 0.000123, missing: 0, estimated: 1, unpriced: 0 }
  const usage = { turn: 2, currency: 'CNY', total: 80, estimated: 1, cost: row.cost, partial: true,
    rows: [row, { ...row, child: 1, unpriced: 1, cost: null }], limit: 0.0001, overBudget: true }
  const ui = client({ state: { turn: 2, phase: 'running', usage } })
  assert.match(text(ui.dock()), /已达到预算.*≈80 Tokens.*¥0.000123.*部分统计/)
  assert.doesNotMatch(text(ui.dock()), /deepseek/)
  button(ui.dock(), '已达到预算').props.onClick()
  assert.match(text(ui.dock()), /主任务.*输出 8.*其中推理 2.*子代理 #1.*费用未知.*1 次无单价/)
  const fallback = client({ language: 'en', checkpoint: null, usage: { ...usage, total: 0, estimated: 0, missing: 1,
    cost: null, limit: null, overBudget: false, rows: [{ ...row, total: 0, cost: null, missing: 1 }] } })
  button(fallback.dock(), 'Turn').props.onClick()
  assert.match(text(fallback.dock()), /Cost unknown.*without usage.*Only parent/)
  assert.doesNotMatch(text(fallback.dock()), /0 Tokens|¥0/)
})

test('incomplete streaming rows mark the breakdown and the top line as partial', () => {
  const row = { child: 0, provider: 'deepseek', model: 'flash', total: 10, cost: 0.1, incomplete: 1 }
  const usage = { turn: 4, currency: 'CNY', total: 10, cost: 0.1, streaming: true, rows: [row] }
  const ui = client({ state: { turn: 4, phase: 'running', usage } })
  const summary = button(ui.dock(), '回合')
  assert.match(text(summary), /部分统计/)
  summary.props.onClick()
  const panel = find(ui.dock(), el => el.props['aria-label'] === '用量明细')
  assert.match(text(panel), /主任务.*部分统计.*临时估算.*重载后无法追溯/)
})

test('balance is optional and private until opened, and uses each wallet currency', () => {
  const state = { turn: 1, phase: 'running', balance: null }
  const ui = client({ state })
  assert.equal(ui.dock(), null)
  state.balance = { status: 'ok', wallets: [
    { currency: 'CNY', amount: 12, reserve: 1 }, { currency: 'USD', amount: .9, reserve: .15 },
  ] }
  assert.doesNotMatch(text(ui.dock()), /12.00/)
  button(ui.dock(), '可用余额').props.onClick()
  assert.match(text(ui.dock()), /CNY.*¥12\.00.*¥1\.00.*USD.*\$0\.90.*\$0\.15/)
  state.balance = { status: 'unavailable', wallets: [], triggered: false }
  assert.match(text(ui.dock()), /余额未获取/)
  assert.doesNotMatch(text(ui.dock()), /余额不足|余额耗尽|¥12/)
  state.balance = { status: 'low', wallets: [{ currency: 'CNY', amount: .25, reserve: 1 }], triggered: false }
  state.phase = 'paused'
  assert.match(text(ui.dock()), /余额不足/)
  assert.doesNotMatch(text(ui.dock()), /已触发自动收尾/)
  state.balance.triggered = true
  assert.match(text(ui.dock()), /余额不足，已触发自动收尾/)
  state.balance.status = 'empty'
  assert.match(text(ui.dock()), /余额耗尽，已停止.*充值/)
})

test('warn-only balance appears in the usage line without claiming an exit or interfering with controls', () => {
  const balance = { action: 'warn', status: 'low', triggered: false, wallets: [{ amount: .2, reserve: 1, currency: 'CNY' }] }
  const state = { balance, turn: 1, phase: 'running', children: 2, token: 't', treeKey: 'k' }
  const ui = client({ state })
  const warning = () => find(ui.dock(), el => el.props.className === 'ltc-balance-warning')
  assert.match(text(warning()), /余额偏低 · 仅提醒/)
  assert.equal(warning().props.role, 'status')
  assert.ok(button(ui.dock(), '联动暂停'))
  assert.ok(button(ui.dock(), '结束子代理'))
  assert.doesNotMatch(text(ui.dock()), /已停止|自动收尾|已触发|¥0.20/)
  balance.status = 'empty'
  assert.match(text(warning()), /余额耗尽 · 仅提醒/)
  assert.doesNotMatch(text(ui.dock()), /已停止|自动收尾|已触发/)
  balance.status = 'ok'
  assert.equal(warning(), undefined)
  balance.status = 'unavailable'
  assert.equal(warning(), undefined)
})

test('the last balance warning is identified as historical when the task finishes', () => {
  const balance = { action: 'warn', status: 'low', triggered: false, lastCheck: true,
    wallets: [{ amount: .045, reserve: .15, currency: 'USD' }] }
  const state = { balance, turn: null, phase: null }
  const ui = client({ language: 'en', active: false, checkpoint: null, state })
  assert.match(text(ui.dock()), /Last check · Low balance · Warn only/)
  assert.doesNotMatch(text(ui.dock()), /stopped|cleanup|\$0.045/i)
  button(ui.dock(), 'Last check').props.onClick()
  assert.match(text(ui.dock()), /Last check · Available balance \$0.045/)
  state.balance = null
  assert.equal(ui.dock(), null)
})

test('automatic exit progress takes precedence over balance alerts, even with a draft', () => {
  const report = { autoExit: 'low', result: 'finishing', end: 0, succeeded: 0, failed: 0 }
  const state = { turn: 1, phase: 'finishing', balance: { status: 'low', wallets: [], triggered: true } }
  const ui = client({ state, report })
  ui.input.draft = '待发'
  assert.match(text(ui.dock()), /余额不足 · 正在自动收尾/)
  assert.doesNotMatch(text(ui.dock()), /已触发自动收尾|收尾已完成/)
  Object.assign(report, { result: 'completed', end: 13, succeeded: 2, failed: 1 })
  assert.match(text(ui.dock()), /余额不足 · 收尾已完成.*2 成功.*1 失败.*回复已生成.*核实/)
  find(ui.dock(), el => el.props['aria-label'] === '收起提示').props.onClick()
  assert.doesNotMatch(text(ui.dock()), /已触发自动收尾|收尾已完成/)
})

test('unfinished exit remains visible with a queued message and dismissing it leaves cleanup continuation', () => {
  const report = { autoExit: 'empty', result: 'incomplete', end: point.end, succeeded: 0, failed: 0 }
  const state = { turn: null, phase: null, queueId: 'q' }
  const ui = client({ state, active: false, report, checkpoint: { ...point, cleanup: true, autoExit: 'empty' } })
  assert.match(text(ui.dock()), /余额耗尽 · 收尾未完成.*充值.*确认发送/)
  assert.equal(button(ui.dock(), '仅继续收尾').props.disabled, true)
  assert.match(text(ui.dock()), /移出队列/)
  state.queueId = null
  ui.input.draft = 'draft'
  assert.equal(button(ui.dock(), '仅继续收尾').props.disabled, true)
  assert.match(text(ui.dock()), /移出草稿/)
  ui.input.draft = ''
  assert.match(text(ui.dock()), /收尾未完成.*仅继续收尾/)
  assert.equal(button(ui.dock(), '仅继续收尾').props.disabled, false)
  find(ui.dock(), el => el.props['aria-label'] === '收起提示').props.onClick()
  assert.ok(button(ui.dock(), '仅继续收尾'))
  const en = client({ language: 'en', report: { ...report, autoExit: 'budget' } })
  assert.match(text(en.dock()), /Spending limit reached · Cleanup incomplete/)
})

const defaults = { revision: 'rev1', balanceEnabled: false, reserveCNY: 1, reserveUSD: .15,
  budgetEnabled: false, budget: 5, budgetAction: 'finish', currency: 'USD' }
const input = (ui, key) => find(ui.settings(), node => node.props.name === key)
const change = (ui, key, value) => input(ui, key).props.onChange({ target: { checked: value, value } })
const submit = ui => ui.settings().props.onSubmit({ preventDefault() {} })

test('native settings page validates amounts, preserves independent toggles and sends a revision', async () => {
  const calls = []
  const ui = client({ call: (_, action, data) => {
    calls.push([action, { ...data }])
    return { ok: true, value: action === 'settings' ? defaults : { ...data, revision: 'rev2' } }
  } })
  assert.equal(ui.section.id, 'local-task-controls')
  assert.equal(ui.section.order, 85)
  assert.equal(ui.section.label(), '任务控制')
  assert.deepEqual(calls, [])
  ui.settings()
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(calls, [['settings', {}]])
  assert.match(text(ui.settings()), /限额 \(USD\)/)
  assert.equal(input(ui, 'balanceAction').props.value, 'finish')
  change(ui, 'balanceEnabled', true)
  assert.equal(input(ui, 'budgetEnabled').props.checked, false)
  change(ui, 'reserveCNY', '0')
  await submit(ui)
  assert.match(text(ui.settings()), /0.000001/)
  assert.equal(calls.length, 1)
  change(ui, 'reserveCNY', '0.000001')
  change(ui, 'budgetAction', 'warn')
  change(ui, 'budget', '1000000')
  await submit(ui)
  assert.deepEqual(calls[1], ['saveSettings', { ...defaults, balanceAction: 'finish', balanceEnabled: true, reserveCNY: .000001,
    memoryEnabled: true, quietMinutes: 2,
    budgetAction: 'warn', budget: 1000000 }])
  assert.match(text(ui.settings()), /已保存/)
  change(ui, 'budgetEnabled', true)
  await submit(ui)
  assert.equal(calls[2][1].revision, 'rev2')
})

test('low-balance actions and per-turn actions remain independently configurable', async () => {
  let saved = { ...defaults, balanceEnabled: true, balanceAction: 'warn', budgetEnabled: true, budgetAction: 'pause' }
  const ui = client({ call: (_, action, data) => {
    if (action === 'saveSettings') saved = { ...data }
    return { ok: true, value: saved }
  } })
  ui.settings()
  await new Promise(resolve => setImmediate(resolve))
  const values = key => input(ui, key).children.map(el => el.props.value)
  assert.deepEqual(values('balanceAction'), ['finish', 'warn'])
  assert.deepEqual(values('budgetAction'), ['finish', 'pause', 'warn'])
  assert.equal(input(ui, 'balanceAction').props.value, 'warn')
  assert.match(text(ui.settings()), /余额较低时.*仅显示提醒/)
  change(ui, 'balanceAction', 'finish')
  await submit(ui)
  assert.equal(saved.balanceAction, 'finish')
  assert.equal(saved.budgetAction, 'pause')
  assert.match(text(ui.settings()), /尝试提前收尾/)
  change(ui, 'balanceAction', 'warn')
  change(ui, 'budgetAction', 'finish')
  change(ui, 'budgetEnabled', false)
  await submit(ui)
  assert.equal(saved.balanceEnabled, true)
  assert.equal(saved.balanceAction, 'warn')
  assert.equal(saved.budgetAction, 'finish')
  assert.equal(saved.budgetEnabled, false)
})

test('settings dialog opens independently from both the active menu and the plugin manager', () => {
  const state = { turn: 1, phase: 'running', hasMemo: false }
  const ui = client({ state })
  assert.equal(ui.bundleKey, 'dsh-better-task-control')
  assert.equal(ui.dialog(), null)
  button(ui.menu(), '任务控制设置').props.onClick()
  assert.equal(ui.dialog().type, 'dialog')
  assert.match(text(ui.dialog()), /任务控制设置v1\.0\.0/)
  ui.dialog().props.onKeyDown({ key: 'Escape', stopPropagation() {}, preventDefault() {} })
  assert.equal(ui.dialog(), null)
  button(ui.bundle(), '任务控制设置').props.onClick()
  const opened = ui.dialog(ui.bundle)
  assert.equal(opened.props['aria-modal'], true)
  find(opened, el => el.props.className === 'ltc-x').props.onClick()
  assert.equal(ui.dialog(ui.bundle), null)
})

test('quiet minutes require integers from 1 to 60, and memory can be disabled', async () => {
  const writes = []
  const ui = client({ call: (_, action, data) => {
    if (action === 'saveSettings') writes.push({ ...data })
    return { ok: true, value: action === 'settings' ? defaults : data }
  } })
  ui.settings()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(input(ui, 'memoryEnabled').props.checked, true)
  assert.equal(input(ui, 'quietMinutes').props.value, 2)
  for (const minutes of ['0', '1.5', '61', '']) {
    change(ui, 'quietMinutes', minutes)
    await submit(ui)
    assert.match(text(ui.settings()), /1 至 60 之间的整数/)
  }
  assert.equal(writes.length, 0)
  change(ui, 'memoryEnabled', false)
  for (const minutes of ['1', '60']) {
    change(ui, 'quietMinutes', minutes)
    await submit(ui)
    assert.equal(writes.at(-1).quietMinutes, Number(minutes))
    assert.equal(writes.at(-1).memoryEnabled, false)
  }
})

test('stale settings never overwrite changes, access failures are explicit', async () => {
  let loads = 0
  const ui = client({ language: 'en', call: (_, action) => {
    if (action === 'settings' && ++loads === 1) return { ok: true, value: defaults }
    return { ok: false, error: { code: action === 'saveSettings' ? 'stale' : 'forbidden' } }
  } })
  ui.settings()
  await new Promise(resolve => setImmediate(resolve))
  await submit(ui)
  assert.match(text(ui.settings()), /Settings changed elsewhere/)
  assert.equal(input(ui, 'budget').props.disabled, true)
  await button(ui.settings(), 'Reload settings').props.onClick()
  assert.match(text(ui.settings()), /Only the owner/)
  assert.equal(input(ui, 'budget'), undefined)
})
