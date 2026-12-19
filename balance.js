import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { resumesCleanup } from './controls.js'

const officialURL = 'https://api.deepseek.com/user/balance'
const accountRoute = 'deepseek-account'
const keyRoute = 'deepseek-official'
const validRoute = provider => provider === accountRoute || provider === keyRoute

function runtimeVersion() {
  const roots = [process.env.DSH_INSTALL_DIR, process.resourcesPath && join(process.resourcesPath, 'app.asar', 'dsh')]
  for (const root of roots) {
    if (!root) continue
    try {
      const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
      if (typeof version === 'string' && /^[0-9]+[.][.0-9a-z+-]+$/i.test(version)) return version
    } catch { /* No packaged DSH manifest on this deployment. */ }
  }
  return '1.0.0'
}
let clientVersion

// Query the route selected by DSH. Never substitute the signed-in account for
// an API key, or send an Authorization header to a configured third party.
export async function readBalance(ctx, provider, signal, request = globalThis.fetch) {
  signal.throwIfAborted()
  if (provider === accountRoute) {
    const service = ctx.get('deepseekAccount')
    if (!service?.getBalance) return null
    const info = await service.getBalance({
      version: clientVersion ??= runtimeVersion(),
      locale: Intl.DateTimeFormat().resolvedOptions().locale,
      timezoneOffsetSeconds: -new Date().getTimezoneOffset() * 60,
    })
    if (signal.aborted || info?.status !== 'ready' || !Array.isArray(info.value) || !Array.isArray(info.bonusWallets)) return null
    return [...info.value, ...info.bonusWallets]
  }
  if (provider !== keyRoute) return null
  const auth = ctx.get('deepseekAuth')
  if (auth?.routeKind?.(provider) !== 'api-key') return null
  const credential = await auth.authorize({
    consumer: 'dsh-better-task-control', accepts: ['api-key'], billing: 'api-key', route: provider,
    destination: { url: officialURL }, apiKeyHeaders: ['authorization'],
  }, signal)
  const authorization = credential?.headers?.authorization
  if (signal.aborted || credential?.kind !== 'api-key' || credential.endpoint !== officialURL ||
      typeof authorization !== 'string' || !/^Bearer [^\s]+$/.test(authorization)) return null
  const response = await request(officialURL, {
    method: 'GET', headers: { authorization }, signal, redirect: 'error', cache: 'no-store',
  })
  if (!response.ok || response.redirected) return null
  const body = await response.json()
  if (signal.aborted || typeof body?.is_available !== 'boolean' || !Array.isArray(body.balance_infos)) return null
  const rows = body.balance_infos.map(row => ({ currency: row?.currency, balance: row?.total_balance }))
  if (rows.some(row => Number(row.balance) > 0) !== body.is_available) return null
  return rows
}

// Keep currencies separate. A positive balance above its own threshold in
// either wallet prevents automatic shutdown. Missing/malformed data is unknown.
export function balanceReport(provider, rows, settings) {
  const action = settings.balanceAction ?? 'finish'
  const unknown = { provider, action, wallets: [], status: 'unavailable', triggered: false }
  if (!Array.isArray(rows) || !rows.length) return unknown
  const totals = new Map()
  for (const row of rows) {
    if (!['CNY', 'USD'].includes(row?.currency) || typeof row.balance !== 'string' ||
      !/^-?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(row.balance)) return unknown
    const amount = (totals.get(row.currency) ?? 0) + Number(row.balance)
    if (!Number.isFinite(amount) || Math.abs(amount) > 1e12) return unknown
    totals.set(row.currency, amount)
  }
  const wallets = [...totals].map(([currency, amount]) => ({ currency,
    amount: Number(amount.toPrecision(14)), reserve: settings['reserve' + currency] }))
  const status = wallets.every(w => w.amount <= 0) ? 'empty'
    : wallets.every(w => w.amount <= w.reserve) ? 'low' : 'ok'
  return { provider, action, wallets, status, triggered: false }
}

export class BalanceGuard {
  constructor(ctx, controls, monitor, settings, config = {}, reader = readBalance) {
    this.ctx = ctx
    this.controls = controls
    this.monitor = monitor
    this.settings = settings
    this.reader = reader
    this.interval = Number.isInteger(config.intervalSeconds) ? Math.max(10, Math.min(600, config.intervalSeconds)) * 1000 : 30_000
    this.timeout = 3500
    this.language = config.language === 'en' ? 'en' : 'zh'
    this.active = new Map()
    this.lastWarnings = new WeakMap()
    this.pending = new Map()
    this.closed = false
    this.serial = 0
  }
  snapshot(agent) {
    const entry = this.active.get(agent) ?? this.lastWarnings.get(agent)
    return { report: entry?.report ?? null, version: entry?.version ?? 0 }
  }
  // A fast reply may finish before the UI reads observe(). Leave its last
  // warning visible without retaining the active run or polling an idle agent.
  settle(agent, reason) {
    const report = this.active.get(agent)?.report
    if (reason.kind === 'completed' && report?.action === 'warn' && ['low', 'empty'].includes(report.status)) {
      this.lastWarnings.set(agent, { report: { ...report, lastCheck: true }, version: ++this.serial })
    }
    this.stop(agent)
  }
  clear(agent) {
    this.lastWarnings.delete(agent)
    this.stop(agent)
  }
  stop(agent) {
    const entry = this.active.get(agent)
    if (!entry) return
    clearTimeout(entry.timer)
    this.active.delete(agent)
    this.monitor.notify(agent)
  }
  reset() {
    this.lastWarnings = new WeakMap()
    for (const job of this.pending.values()) job.abort()
    this.pending.clear()
    for (const agent of this.active.keys()) this.stop(agent)
  }
  // Invalidate an in-flight decision when a setting changes. An already
  // running step must still get its next check under the new policy.
  reconfigure() {
    const previous = [...this.active.values()]
    this.reset()
    if (!this.settings.value.balanceEnabled || this.closed) return
    for (const { agent, run, provider, signal } of previous) {
      if (signal.aborted || this.controls.ending(agent) || this.controls.current(agent) !== run) continue
      const entry = { agent, run, provider, signal, version: ++this.serial }
      this.active.set(agent, entry)
      this.schedule(entry)
    }
  }
  dispose() { this.closed = true; this.reset() }

  // Deduplicate concurrent lookups on the same authenticated route. The
  // account service has its own timeout. Stop waiting even if it runs longer.
  query(provider) {
    const running = this.pending.get(provider)
    if (running) return running.promise
    const controller = new AbortController()
    const signal = controller.signal
    const job = { abort: () => controller.abort() }
    const timer = setTimeout(job.abort, this.timeout)
    const stopped = new Promise(resolve => signal.addEventListener('abort', () => resolve(null), { once: true }))
    const read = Promise.resolve().then(() => this.reader(this.ctx, provider, signal)).catch(() => null)
    job.promise = Promise.race([stopped, read]).finally(() => {
      clearTimeout(timer)
      if (this.pending.get(provider) === job) this.pending.delete(provider)
    })
    this.pending.set(provider, job)
    return job.promise
  }
  current(entry) {
    const { agent, run } = entry
    return !this.closed && this.active.get(agent) === entry && this.settings.value.balanceEnabled
      && !entry.signal.aborted && this.ctx.agents.get(agent.id) === agent && this.controls.current(agent) === run
  }
  schedule(entry) {
    entry.timer = setTimeout(() => { this.check(entry).catch(() => {}) }, this.interval)
    entry.timer.unref?.()
  }
  async check(entry) {
    if (!this.current(entry) || this.controls.ending(entry.agent)) return
    if (entry.checking) return entry.checking
    clearTimeout(entry.timer)
    const { agent, provider } = entry
    entry.checking = (async () => {
      if (entry.run.phase !== 'running') return
      const token = entry.run.token
      const rows = await this.query(provider)
      if (!this.current(entry) || entry.run.phase !== 'running' || entry.run.token !== token) return
      const report = balanceReport(provider, rows, this.settings.value)
      entry.report = report
      entry.version = ++this.serial
      if (report.action === 'finish' && (report.status === 'low' || report.status === 'empty')) {
        report.triggered = !!this.controls.finishForBalance(agent, this.language, report.status === 'empty', report.status)?.ok
      }
      this.monitor.notify(agent)
    })()
    try { await entry.checking }
    finally {
      entry.checking = null
      if (this.current(entry) && !this.controls.ending(agent)) this.schedule(entry)
    }
  }
  async beforeStep({ agent, signal, modelSelection, messages }) {
    if (this.closed || signal.aborted || agent.session.header.origin === 'subagent') return
    const provider = modelSelection?.provider
    if (!this.settings.value.balanceEnabled || !validRoute(provider) || this.controls.ending(agent) ||
        messages?.some(resumesCleanup)) {
      if (!this.controls.ending(agent)) this.stop(agent)
      return
    }
    const run = this.controls.current(agent)
    if (!run) return
    let entry = this.active.get(agent)
    if (entry?.run !== run || entry.provider !== provider) {
      this.stop(agent)
      entry = { agent, run, provider, signal, version: ++this.serial }
      this.active.set(agent, entry)
    }
    await this.check(entry)
  }
}
