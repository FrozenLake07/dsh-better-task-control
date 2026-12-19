// Only numeric counters and model routes enter this projection. Keep tariffs
// out of persisted state so rate edits do not mix currencies or cached prices.
// DeepSeek list prices (per million tokens), checked 2026-12-19:
// https://api-docs.deepseek.com/zh-cn/quick_start/pricing/
// https://api-docs.deepseek.com/quick_start/pricing/
const offPeak = {
  CNY: { flash: [1, .02, 4], pro: [4.5, .15, 13.5] },
  USD: { flash: [.15, .003, .6], pro: [.66, .022, 1.98] },
}
const flash = new Set(['deepseek-flash', 'deepseek-v4-flash', 'deepseek-v4-flash-vision-exp'])
const deepseek = new Set(['deepseek-official', 'deepseek-account', 'deepseek'])
const holidays = {
  2026: [[101, 103], [215, 223], [404, 406], [501, 505], [619, 621], [925, 927], [1001, 1007]],
  2027: [[101, 103], [205, 213], [403, 405], [501, 505], [609, 609], [915, 915], [1001, 1007]],
}
const count = v => Number.isSafeInteger(v) && v >= 0
const validRate = v => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v < 1e12
const route = x => typeof x === 'string' && x.length <= 200 ? x : ''
export function pricePolicy(config = {}) {
  const currency = config.currency === 'USD' ? 'USD' : 'CNY'
  const limit = validRate(config.budget) && config.budget > 0 ? config.budget : null
  const rates = new Map()
  for (const entry of Array.isArray(config.rates) ? config.rates : []) {
    if (!route(entry?.provider) || !route(entry.model)) continue
    const fields = [entry.input, entry.cacheRead ?? entry.input, entry.cacheWrite ?? entry.input, entry.output]
    if (fields.every(validRate)) rates.set(JSON.stringify([entry.provider, entry.model]), fields)
  }
  const freeDays = new Set((Array.isArray(config.offPeakDates) ? config.offPeakDates : []).filter(x => typeof x === 'string'))
  const action = ['warn', 'finish', 'pause'].includes(config.budgetAction) ? config.budgetAction
    : config.pauseOnBudget === true ? 'pause' : 'finish'
  return { currency, limit, rates, freeDays, action, pause: action === 'pause', language: config.language === 'en' ? 'en' : 'zh' }
}

function dateKey(ms) {
  const d = new Date(ms + 8 * 3600_000)
  if (Number.isNaN(d.getTime())) return ''
  const hour = d.getUTCHours(), day = d.getUTCDay()
  if (!day || day === 6 || !((hour >= 9 && hour < 12) || (hour >= 14 && hour < 18))) return ''
  const md = (d.getUTCMonth() + 1) * 100 + d.getUTCDate()
  const calendar = holidays[d.getUTCFullYear()]
  if (calendar?.some(([start, end]) => md >= start && md <= end)) return ''
  return d.toISOString().slice(0, 10)
}

function tariff(policy, provider, model, peakDay) {
  const custom = policy.rates.get(JSON.stringify([provider, model]))
  if (custom) return custom
  if (!deepseek.has(provider)) return null
  const tier = flash.has(model) ? 'flash' : model === 'deepseek-v4-pro' ? 'pro' : null
  if (!tier) return null
  const [input, read, output] = offPeak[policy.currency][tier]
  const multiplier = peakDay && !policy.freeDays.has(peakDay) ? 2 : 1
  return [input, read, input, output].map(n => n * multiplier)
}

// Local fallback for missing usage. No tokenizer service, message copy or
// text leaves this process. Non-text attachments make the estimate partial.
function textUnits(text) {
  if (typeof text !== 'string') return 0
  let units = 0
  for (let i = 0; i < text.length; i++) units += text.charCodeAt(i) < 128 ? 1 : 4
  return units
}
const textSize = text => Math.ceil(textUnits(text) / 4)
function sizeOf(message) {
  let tokens = 0, opaque = false, reasoning = 0
  for (const block of message?.content ?? []) {
    if (block.type === 'text') tokens += textSize(block.text)
    else if (block.type === 'reasoning') reasoning += textSize(block.text)
    else if (block.type === 'tool-call') tokens += textSize(block.name) + textSize(block.arguments)
    else opaque = true
  }
  return { tokens: tokens + reasoning, opaque, reasoning }
}

const numbers = ['input', 'cacheRead', 'cacheWrite', 'output', 'reasoning', 'total', 'estimated', 'missing', 'calls', 'incomplete']
const zero = () => Object.fromEntries(numbers.map(k => [k, 0]))
const add = (target, row) => { for (const key of numbers) target[key] += row[key] }
function fromUsage(u) {
  if (!u || !count(u.inputTokens) || !count(u.outputTokens)) return
  const row = { ...zero(), input: u.inputTokens, output: u.outputTokens,
    cacheRead: u.cacheReadTokens ?? 0, cacheWrite: u.cacheWriteTokens ?? 0, reasoning: u.reasoningTokens ?? 0 }
  if (![row.cacheRead, row.cacheWrite, row.reasoning].every(count) || row.reasoning > row.output) return
  const known = row.input + row.cacheRead + row.cacheWrite + row.output
  row.total = u.totalTokens ?? known
  if (!count(known) || !count(row.total) || row.total < known) return
  if (row.total !== known || (u.totalTokens == null && (u.cacheReadTokens == null || u.cacheWriteTokens == null))) row.incomplete = 1
  return row
}

function contribution(s, event) {
  const d = event.data
  const source = d.message?.source
  const provider = route(source?.provider) || s.provider
  const model = route(source?.model) || s.model
  // Each settled attempt has at most one billable usage sample. Some
  // adapters send cumulative samples, then repeat the last in d.usage.
  const sample = d.usage
  let row = fromUsage(sample)
  if (!row?.total) {
    const fallback = d.stream?.findLast(item => item.type === 'chunk' && item.chunk?.type === 'usage')?.chunk.usage
    row = fromUsage(fallback) ?? row
  }
  if (!row?.total) {
    row = zero()
    const out = sizeOf(d.message)
    if (event.type === 'assistant/message' && (s.context || out.tokens)) {
      row.input = s.context + s.tools
      row.output = out.tokens
      row.reasoning = out.reasoning
      row.total = row.input + row.output
      row.estimated = 1
      if (s.opaque || out.opaque || d.interrupted || !s.context || sample) row.incomplete = 1
    } else {
      row.missing = 1
    }
  }
  return { ...row, calls: 1, provider, model, peakDay: dateKey(s.started || event.time || 0) }
}

function merge(rows, row) {
  const n = rows.findIndex(other => other.child === row.child && other.provider === row.provider
    && other.model === row.model && other.peakDay === row.peakDay)
  if (n < 0) return [...rows, row]
  const result = rows.slice()
  const updated = { ...rows[n] }
  add(updated, row)
  result[n] = updated
  return result
}

function fold(s, event) {
  const d = event.data
  // A fork uses the inherited prompt for context, but never inherits its bill.
  const own = event.seq >= s.cut
  switch (event.type) {
    case 'request/header':
      return { ...s, provider: route(d.header.config.provider), model: route(d.header.config.model),
        tools: d.header.tools?.length ? textSize(JSON.stringify(d.header.tools)) : 0 }
    case 'request/context':
      return { ...s, provider: route(d.provider), model: route(d.model) }
    case 'turn/start':
      return own ? { ...s, turn: d.turn, start: event.seq, rows: [], last: null, started: event.time ?? 0 } : s
    case 'step/start':
    case 'llm/retry-started':
      return { ...s, started: event.time ?? 0 }
    case 'system/message':
    case 'developer/message':
    case 'user/message':
    case 'tool/result': {
      const block = sizeOf(event.type === 'user/message' ? d : d.message)
      const replaced = event.surfaceOp?.op === 'replace'
      return { ...s, context: (replaced ? 0 : s.context) + block.tokens + 4, opaque: s.opaque || block.opaque || !!replaced }
    }
    case 'assistant/attempt':
    case 'assistant/message': {
      const next = { ...s }
      const part = contribution(s, event)
      if (event.type === 'assistant/message') {
        next.context = Math.max(0, part.total - s.tools)
        next.opaque = !!part.incomplete
      }
      if (own && s.turn && d.turn === s.turn) {
        next.last = part
        next.rows = merge(s.rows, part)
      }
      return next
    }
    default: return s
  }
}

function validRow(r) {
  return r && numbers.every(key => count(r[key])) && typeof r.provider === 'string'
    && typeof r.model === 'string' && typeof r.peakDay === 'string'
}
function parseState(s) {
  if (!s || ![s.cut, s.turn, s.start, s.context, s.tools, s.started].every(count)
      || typeof s.model !== 'string' || typeof s.provider !== 'string' || typeof s.opaque !== 'boolean'
      || !Array.isArray(s.rows) || !s.rows.every(validRow) || (s.last !== null && !validRow(s.last))) {
    throw Error('Invalid task usage state')
  }
  return s
}

export function summarize(policy, turn, rows, partial = false) {
  if (!rows.length) return null
  const out = { ...zero(), turn, currency: policy.currency, cost: null, unpriced: 0, partial, rows: [],
    limit: policy.limit, overBudget: false }
  for (const raw of rows) {
    const child = raw.child ?? 0
    let row = out.rows.find(r => r.child === child && r.provider === raw.provider && r.model === raw.model)
    if (!row) {
      row = { ...zero(), provider: raw.provider, model: raw.model, child, cost: null, unpriced: 0 }
      out.rows.push(row)
    }
    add(row, raw)
    add(out, raw)
    const rate = tariff(policy, raw.provider, raw.model, raw.peakDay)
    const pricedCalls = raw.calls - raw.missing
    if (rate && pricedCalls > 0) {
      const amount = raw.input * rate[0] + raw.cacheRead * rate[1] + raw.cacheWrite * rate[2] + raw.output * rate[3]
      row.cost = (row.cost ?? 0) + amount
      out.cost = (out.cost ?? 0) + amount
    } else if (!rate) {
      row.unpriced += pricedCalls
      out.unpriced += pricedCalls
    }
  }
  for (const item of [out, ...out.rows]) {
    if (item.cost !== null) item.cost = Number((item.cost / 1_000_000).toPrecision(14))
  }
  out.partial ||= !!(out.missing || out.unpriced || out.incomplete)
  out.overBudget = out.cost !== null && policy.limit !== null && out.cost >= policy.limit
  return out
}

export function usageProjection(policy) {
  return {
    key: 'localTaskUsage', stateVersion: 1,
    init: (_, cut = 0) => ({ cut, turn: 0, start: 0, started: 0, rows: [], last: null,
      provider: '', model: '', tools: 0, context: 0, opaque: false }),
    stateSchema: { parse: parseState }, apply: fold,
    wire: { summary: false,
      viewSchema: { parse(v) {
        if (v !== null && (!v || !count(v.total) || !count(v.turn) || !Array.isArray(v.rows)
            || !['CNY', 'USD'].includes(v.currency) || (v.cost !== null && (!Number.isFinite(v.cost) || v.cost < 0)))) {
          throw Error('Invalid task usage report')
        }
        return v
      } },
      view: state => summarize(policy, state.turn, state.rows),
    },
  }
}

// The parent projection is replayable. Child figures are session-local.
// Attribute each child's settled attempts to the turn in which it started,
// even if its caller has already returned to idle. Never re-count a fork.
export class UsageTracker {
  constructor(handle, policy, controls, monitor) {
    this.handle = handle
    this.policy = policy
    this.controls = controls
    this.monitor = monitor
    this.teams = new WeakMap()
    this.parents = new WeakMap()
    this.streams = new WeakMap()
  }
  team(root, current) {
    let team = this.teams.get(root)
    if (!team || team.start !== current.start) {
      team = { start: current.start, children: new Map(), rows: [], version: 0, live: new Map(),
        partial: false, replayed: !!current.turn, paused: false, cached: null, previous: null }
      this.teams.set(root, team)
    }
    return team
  }
  // Sample a local, numeric preview while a reply streams. The durable event
  // replaces this estimate completely. No text or tool arguments are retained.
  stream(agent, frame) {
    if (frame?.type === 'start') {
      const root = this.controls.owners.get(agent) ?? agent
      if (root.session.header.origin === 'subagent') return
      const state = this.handle.stateOf(agent.session)
      const team = this.team(root, this.handle.stateOf(root.session))
      if (root !== agent && this.parents.has(agent) && this.parents.get(agent) !== team) return
      if (root !== agent && !team.children.has(agent.id)) team.children.set(agent.id, team.children.size + 1)
      this.streams.set(agent, {
        root, team, units: 0, reasoning: 0, last: -Infinity,
        row: { ...zero(), provider: state.provider, model: state.model, peakDay: dateKey(state.started),
          input: state.context + state.tools, estimated: 1, calls: 1,
          incomplete: +(state.opaque || !state.context),
          child: root === agent ? 0 : team.children.get(agent.id) },
      })
      return
    }
    const live = this.streams.get(agent)
    if (!live) return
    if (frame?.type === 'end') { this.clearStream(agent); return }
    if (frame?.type !== 'chunk') return
    const { chunk } = frame
    if (chunk.type === 'text-delta' || chunk.type === 'reasoning-delta') {
      const units = textUnits(chunk.text)
      live.units += units
      if (chunk.type === 'reasoning-delta') live.reasoning += units
    } else if (chunk.type === 'tool-call-delta') {
      live.units += textUnits(chunk.name) + textUnits(chunk.argumentsDelta)
    } else return
    const now = Date.now()
    if (now - live.last < 750) return
    live.last = now
    const output = Math.ceil(live.units / 4)
    live.team.live.set(agent, { ...live.row, output, reasoning: Math.ceil(live.reasoning / 4),
      total: live.row.input + output })
    live.team.previous = null
    live.team.version++
    this.monitor.notify(live.root)
  }
  clearStream(agent) {
    const live = this.streams.get(agent)
    if (!live) return
    this.streams.delete(agent)
    if (live.team.live.delete(agent)) {
      live.team.previous = null
      live.team.version++
      this.monitor.notify(live.root)
    }
  }
  observe(agent, event) {
    if (!['turn/start', 'assistant/message', 'assistant/attempt'].includes(event.type)) return
    this.clearStream(agent)
    const root = this.controls.owners.get(agent) ?? agent
    if (root.session.header.origin === 'subagent') return
    const state = this.handle.stateOf(root.session)
    const team = this.team(root, state)
    if (root === agent && event.type === 'turn/start') team.replayed = false
    if (root !== agent) {
      if (event.type === 'turn/start') {
        this.parents.set(agent, team)
        return
      }
      const owner = this.parents.get(agent)
      if (owner && owner !== team) return
      if (!owner) team.partial = true
      const item = this.handle.stateOf(agent.session).last
      if (!item) return
      if (!team.children.has(agent.id)) team.children.set(agent.id, team.children.size + 1)
      team.rows = merge(team.rows, { ...item, child: team.children.get(agent.id) })
    }
    team.version++
    team.previous = null
    this.monitor.notify(root)
  }
  snapshot(root) {
    const state = this.handle.stateOf(root.session)
    const team = this.team(root, state)
    if (team.previous !== state.rows || team.limit !== this.policy.limit) {
      if (team.limit !== this.policy.limit) team.version++
      team.limit = this.policy.limit
      team.cached = summarize(this.policy, state.turn, [...state.rows, ...team.rows, ...team.live.values()], team.partial)
      if (team.cached) {
        team.cached.streaming = team.live.size > 0
        team.cached.replayed = team.replayed
      }
      team.previous = state.rows
    }
    return { report: team.cached, version: team.version }
  }
  // Only settled attempts may initiate an automatic finish. A live preview
  // can display a warning but can never itself authorize a cleanup.
  beforeStep(agent, beforeTool = false) {
    if (!agent || !this.policy.limit || this.policy.action === 'warn' || (beforeTool && this.policy.pause)) return
    const root = this.controls.owners.get(agent) ?? agent
    if (root.session.header.origin === 'subagent' || this.controls.ending(root)) return
    const state = this.handle.stateOf(root.session)
    const team = this.team(root, state)
    if (root !== agent && this.parents.get(agent) !== team) return
    const report = summarize(this.policy, state.turn, [...state.rows, ...team.rows])
    if (!report?.overBudget || team.paused) return
    const run = this.controls.current(root)
    if (!run || run.phase !== 'running') return
    if (!this.policy.pause) {
      team.paused = !!this.controls.finishForBalance(root, this.policy.language, false, 'budget')?.ok
      return
    }
    const tree = this.controls.trees.get(root)
    const result = tree && !tree.linked
      ? this.controls.link('link', root, { token: run.token, treeKey: tree.key })
      : this.controls.handle('pause', { sessionId: root.id, turn: run.turn, token: run.token })
    team.paused = !!result.ok
  }
}
