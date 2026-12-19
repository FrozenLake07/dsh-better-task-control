import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync, readFileSync, writeFileSync, existsSync, unlinkSync, rmdirSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { TaskSettings, initialSettings } from '../settings.js'
import { pricePolicy } from '../usage.js'
import { readBalance, balanceReport, BalanceGuard } from '../balance.js'

const provider = 'deepseek-official', account = 'deepseek-account'
const url = 'https://api.deepseek.com/user/balance'
const defaults = initialSettings()
const row = (balance, currency = 'CNY') => ({ currency, balance })
const abort = () => new AbortController()
function settingsFile(t) {
  const dir = mkdtempSync(join(tmpdir(), 'task-control-settings-'))
  const file = join(dir, 'prefs.json')
  t.after(() => {
    if (existsSync(file)) unlinkSync(file)
    rmdirSync(dir)
  })
  return file
}

test('Settings begin disabled, save the two controls independently, and reload numeric values only', t => {
  const file = settingsFile(t), policy = pricePolicy()
  const prefs = new TaskSettings({}, policy, assert.fail, file)
  const initial = prefs.request('settings')
  assert.equal(initial.budgetEnabled, false)
  assert.equal(initial.balanceEnabled, false)
  assert.equal(initial.memoryEnabled, true)
  assert.equal(initial.quietMinutes, 2)
  assert.equal(existsSync(file), false)
  const saved = prefs.request('saveSettings', { ...initial, budget: 1.5, budgetAction: 'warn',
    budgetEnabled: true, notASupportedField: 'do-not-store' })
  assert.equal(policy.limit, 1.5)
  assert.equal(policy.action, 'warn')
  assert.equal(saved.balanceEnabled, false)
  assert.doesNotMatch(readFileSync(file, 'utf8'), /do-not-store/)
  const second = new TaskSettings({}, pricePolicy(), assert.fail, file)
  assert.deepEqual(second.request('settings'), saved)
  const changed = second.request('saveSettings', { ...saved, balanceEnabled: true, budgetEnabled: false, reserveCNY: .75 })
  assert.equal(second.policy.limit, null)
  assert.equal(changed.balanceEnabled, true)
  assert.equal(prefs.request('saveSettings', saved), 'stale')
  assert.deepEqual(prefs.request('settings'), changed)
  assert.equal(policy.limit, null)
  assert.equal(changed.reserveCNY, .75)
})

test('Bad settings, stale data, and a billing-unit change cannot activate a different limit', t => {
  const file = settingsFile(t)
  const prefs = new TaskSettings({}, pricePolicy(), assert.fail, file)
  const before = prefs.request('settings')
  for (const edit of [{ budget: 0 }, { reserveCNY: '' }, { reserveUSD: NaN }, { balanceEnabled: 1 },
    { memoryEnabled: 1 }, { quietMinutes: 0 }, { quietMinutes: 61 }, { quietMinutes: 1.5 },
    { budget: 1e9 }, { budgetAction: 'force' }, { balanceAction: 'pause' }, { balanceAction: null },
    { currency: 'USD' }, { budgetEnabled: null }]) {
    assert.equal(prefs.request('saveSettings', { ...before, ...edit }), 'invalid')
  }
  assert.equal(existsSync(file), false)
  prefs.request('saveSettings', { ...before, budgetEnabled: true, budget: 25 })
  const usd = new TaskSettings({ usage: { currency: 'USD' } }, pricePolicy({ currency: 'USD' }), assert.fail, file)
  assert.equal(usd.value.budgetEnabled, false)
  assert.equal(usd.policy.limit, null)
  writeFileSync(file, '{malformed')
  const broken = new TaskSettings({}, pricePolicy(), () => {}, file)
  assert.equal(broken.request('settings'), 'failed')
  assert.equal(broken.request('saveSettings', before), 'failed')
  assert.equal(readFileSync(file, 'utf8'), '{malformed')
})

test('Older form saves retain independent memo and inactivity choices', t => {
  const file = settingsFile(t)
  const prefs = new TaskSettings({}, pricePolicy(), assert.fail, file)
  const next = prefs.request('saveSettings', { ...prefs.value, quietMinutes: 60, memoryEnabled: false })
  const { memoryEnabled, quietMinutes, ...oldForm } = next
  assert.equal(quietMinutes, 60)
  assert.equal(memoryEnabled, false)
  prefs.request('saveSettings', { ...oldForm, budget: 2.5 })
  const stored = new TaskSettings({}, pricePolicy(), assert.fail, file).value
  assert.equal(stored.quietMinutes, 60)
  assert.equal(stored.memoryEnabled, false)
  assert.equal(stored.budget, 2.5)
})

test('1.3.3 settings keep their existing low-balance behavior until edited, without touching the file on read', t => {
  const file = settingsFile(t)
  const old = { version: 1, revision: 'previous', balanceEnabled: true, reserveCNY: 1.75, reserveUSD: .4,
    budgetEnabled: true, budget: 20, budgetAction: 'pause', currency: 'CNY' }
  writeFileSync(file, JSON.stringify(old))
  const policy = pricePolicy()
  const prefs = new TaskSettings({}, policy, assert.fail, file)
  const first = prefs.request('settings')
  assert.equal(first.balanceAction, 'finish')
  assert.equal(first.reserveCNY, 1.75)
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), old)
  const changed = prefs.request('saveSettings', { ...first, balanceAction: 'warn' })
  assert.equal(policy.action, 'pause')
  assert.equal(policy.limit, 20)
  assert.equal(changed.balanceAction, 'warn')
  assert.equal(new TaskSettings({}, pricePolicy(), assert.fail, file).value.balanceAction, 'warn')
})

test('Account wallets combine credits within one currency and never activate on an unknown wallet', () => {
  const status = rows => balanceReport(account, rows, defaults).status
  assert.equal(status([row('0.10'), row('0.90')]), 'low')
  assert.equal(status([row('0.10'), row('0.91')]), 'ok')
  assert.equal(status([row('0.10'), row('0.16', 'USD')]), 'ok')
  assert.equal(status([row('0.10'), row('0.15', 'USD')]), 'low')
  assert.equal(status([row('-0.12'), row('0', 'USD')]), 'empty')
  for (const value of [null, [], [row('nan')], [row('')], [row('0', 'EUR')], [row('0'), row('not-valid')]]) {
    assert.equal(status(value), 'unavailable')
  }
})

test('Official adapter requests only the fixed endpoint, without leaks, redirects or a second credential', async () => {
  const signal = abort().signal
  const credential = { endpoint: url, kind: 'api-key', headers: { authorization: 'Bearer offline', unrelated: 'omit' } }
  let calls = 0
  const service = {
    routeKind: name => name === provider ? 'api-key' : undefined,
    authorize: async (opt, s) => {
      assert.equal(s, signal)
      assert.equal(opt.destination.url, url)
      assert.deepEqual(opt.accepts, ['api-key'])
      return credential
    },
  }
  const ctx = { get: name => { assert.equal(name, 'deepseekAuth'); return service } }
  const fetcher = async (endpoint, opts) => {
    calls++
    assert.equal(endpoint, url)
    assert.equal(opts.redirect, 'error')
    assert.equal(opts.method, 'GET')
    assert.deepEqual(opts.headers, { authorization: 'Bearer offline' })
    assert.equal(opts.signal, signal)
    return { ok: true, json: async () => ({ is_available: true,
      balance_infos: [{ currency: 'CNY', total_balance: '0.3', granted_balance: '0.1', topped_up_balance: '0.2' }] }) }
  }
  assert.deepEqual(await readBalance(ctx, provider, signal, fetcher), [row('0.3')])
  assert.equal(await readBalance(ctx, 'local', signal, fetcher), null)
  credential.endpoint = 'https://example.invalid/user/balance'
  assert.equal(await readBalance(ctx, provider, signal, fetcher), null)
  credential.endpoint = url
  credential.kind = 'account'
  assert.equal(await readBalance(ctx, provider, signal, fetcher), null)
  assert.equal(calls, 1)
})

test('Failed or inconsistent balance responses are unavailable, including redirected and signed-out replies', async () => {
  const ctx = { get: () => ({ routeKind: () => 'api-key',
    authorize: async () => ({ kind: 'api-key', endpoint: url, headers: { authorization: 'Bearer offline' } }),
    getBalance: async () => null }) }
  const data = { balance_infos: [{ total_balance: '2.50', currency: 'USD' }], is_available: false }
  for (const response of [{ ok: false }, { ok: true, redirected: true }, { ok: true, json: async () => data }]) {
    assert.equal(await readBalance(ctx, provider, abort().signal, async () => response), null)
  }
  assert.equal(await readBalance(ctx, account, abort().signal, assert.fail), null)
})

function fakeGuard(reader) {
  const agent = { id: 'a', session: { header: {} } }
  const run = { phase: 'running', token: 'x' }
  let triggers = 0
  const controls = {
    ending: () => run.phase === 'finishing', current: () => run,
    finishForBalance: () => { triggers++; run.phase = 'finishing'; return { ok: true } },
  }
  const guard = new BalanceGuard({ agents: new Map([[agent.id, agent]]) }, controls, { notify() {} },
    { value: { ...defaults, balanceEnabled: true } }, {}, reader)
  const step = { agent, modelSelection: { provider: account }, signal: abort().signal, messages: [] }
  return { guard, agent, step, run, triggers: () => triggers }
}

test('Late replies cannot wake a pause, re-enable disabled settings or cross turn boundaries', async () => {
  for (const edit of ['pause', 'turn change', 'reset', 'dispose']) {
    const delayed = Promise.withResolvers()
    const { guard, step, run, triggers } = fakeGuard(() => delayed.promise)
    const checking = guard.beforeStep(step)
    if (edit === 'pause') run.phase = 'paused'
    if (edit === 'turn change') run.token = 'other'
    if (edit === 'reset') guard.reset()
    if (edit === 'dispose') guard.dispose()
    delayed.resolve([row('0.1')])
    await checking
    assert.equal(triggers(), 0)
    guard.dispose()
  }
})

test('Concurrent checks share an in-flight lookup and timeouts are unknown, never zero', async () => {
  let calls = 0
  const { guard, agent, step, triggers } = fakeGuard(() => { calls++; return new Promise(() => {}) })
  guard.timeout = 20
  await Promise.all([guard.beforeStep(step), guard.beforeStep(step)])
  assert.equal(calls, 1)
  assert.equal(triggers(), 0)
  assert.equal(guard.snapshot(agent).report.status, 'unavailable')
  guard.dispose()
  assert.equal(guard.snapshot(agent).report, null)
})

test('A balance drop in the middle of a long model call initiates one finish and stops polling', async () => {
  let calls = 0
  const { guard, agent, step, triggers } = fakeGuard(async () => [row(++calls === 1 ? '7.5' : '0.9')])
  guard.interval = 15
  await guard.beforeStep(step)
  assert.equal(guard.snapshot(agent).report.status, 'ok')
  await new Promise(resolve => setTimeout(resolve, 80))
  assert.equal(guard.snapshot(agent).report.status, 'low')
  assert.equal(guard.snapshot(agent).report.triggered, true)
  assert.equal(triggers(), 1)
  assert.equal(calls, 2)
  guard.dispose()
})

test('Warn-only checks leave tools and agents alone even at zero, then clear the alert on recovery', async t => {
  let amount = '0'
  const { guard, agent, step, run, triggers } = fakeGuard(async () => [row(amount)])
  t.after(() => guard.dispose())
  guard.settings.value.balanceAction = 'warn'
  for (const [value, status] of [['0', 'empty'], ['1', 'low'], ['2.5', 'ok']]) {
    amount = value
    await guard.beforeStep(step)
    const { report } = guard.snapshot(agent)
    assert.equal(report.action, 'warn')
    assert.equal(report.status, status)
    assert.equal(report.triggered, false)
    assert.equal(run.phase, 'running')
  }
  assert.equal(triggers(), 0)
  guard.settle(agent, { kind: 'completed' })
  assert.equal(guard.snapshot(agent).report, null)
})

test('An in-flight low result cannot start a finish after switching to warn; later checks use the current mode', async t => {
  const delayed = Promise.withResolvers()
  let calls = 0
  const { guard, agent, step, triggers } = fakeGuard(() => ++calls === 1 ? delayed.promise : [row('.2')])
  t.after(() => guard.dispose())
  const checking = guard.beforeStep(step)
  await Promise.resolve()
  guard.settings.value.balanceAction = 'warn'
  guard.reconfigure()
  delayed.resolve([row('0')])
  await checking
  assert.equal(triggers(), 0)
  await guard.beforeStep(step)
  assert.equal(guard.snapshot(agent).report.status, 'low')
  assert.equal(guard.snapshot(agent).report.triggered, false)
  assert.equal(triggers(), 0)
  guard.settings.value.balanceAction = 'finish'
  guard.reconfigure()
  await guard.beforeStep(step)
  assert.equal(guard.snapshot(agent).report.triggered, true)
  assert.equal(triggers(), 1)
})

test('Short replies leave one idle warning without a live timer, and sign-out drops it', async t => {
  const { guard, agent, step } = fakeGuard(async () => [row('.4')])
  t.after(() => guard.dispose())
  guard.settings.value.balanceAction = 'warn'
  await guard.beforeStep(step)
  const live = guard.snapshot(agent)
  guard.settle(agent, { kind: 'completed' })
  const idle = guard.snapshot(agent)
  assert.equal(idle.report.lastCheck, true)
  assert.notEqual(idle.version, live.version)
  assert.equal(guard.active.size, 0)
  guard.reset()
  assert.equal(guard.snapshot(agent).report, null)
})
