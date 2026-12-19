import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { memoryFile } from './memory.js'

const validAmount = x => typeof x === 'number' && Number.isFinite(x) && x >= 0.000001 && x <= 1_000_000
const actions = ['finish', 'pause', 'warn']
const balanceActions = ['finish', 'warn']
function optionsOf(value, previous) {
  // An existing installation or a form opened before an upgrade may not
  // contain newer options. Preserve its prior choices.
  const pick = key => value?.[key] === undefined ? previous[key] : value[key]
  const balanceAction = pick('balanceAction')
  const memoryEnabled = pick('memoryEnabled'), quietMinutes = pick('quietMinutes')
  if (typeof value?.balanceEnabled !== 'boolean' || typeof value.budgetEnabled !== 'boolean'
    || typeof memoryEnabled !== 'boolean'
    || !Number.isInteger(quietMinutes) || quietMinutes < 1 || quietMinutes > 60
    || !balanceActions.includes(balanceAction)
    || !validAmount(value.reserveCNY) || !validAmount(value.reserveUSD) || !validAmount(value.budget)
    || !actions.includes(value.budgetAction) || !['CNY', 'USD'].includes(value.currency)) return null
  const { balanceEnabled, reserveCNY, reserveUSD, budgetEnabled, budget, budgetAction, currency } = value
  return { memoryEnabled, quietMinutes, balanceEnabled, balanceAction,
    reserveCNY, reserveUSD, budgetEnabled, budget, budgetAction, currency }
}

export function initialSettings(config = {}) {
  const usage = config.usage ?? {}, balance = config.balance ?? {}
  return {
    memoryEnabled: config.memoryEnabled !== false,
    quietMinutes: Number.isInteger(config.quietMinutes) ? Math.max(1, Math.min(60, config.quietMinutes)) : 2,
    balanceEnabled: balance.enabled === true,
    balanceAction: balanceActions.includes(balance.action) ? balance.action : 'finish',
    reserveCNY: validAmount(balance.reserveCNY) ? balance.reserveCNY : 1,
    reserveUSD: validAmount(balance.reserveUSD) ? balance.reserveUSD : .15,
    budgetEnabled: validAmount(usage.budget),
    budget: validAmount(usage.budget) ? usage.budget : 5,
    budgetAction: actions.includes(usage.budgetAction) ? usage.budgetAction : usage.pauseOnBudget === true ? 'pause' : 'finish',
    currency: usage.currency === 'USD' ? 'USD' : 'CNY',
  }
}

// Config is the installation default. Only explicit UI saves create a file.
// Numeric thresholds and switches only. Never write balances or credentials.
export class TaskSettings {
  constructor(config, policy, warn, file = memoryFile().replace(/(\.json)?$/, '.settings.json')) {
    this.file = file
    this.policy = policy
    this.defaults = initialSettings(config)
    this.warn = warn
    this.change = () => {}
    this.apply(this.read() ?? { ...this.defaults, revision: 'invalid' })
  }
  apply(settings) {
    this.value = settings
    this.policy.limit = settings.budgetEnabled ? settings.budget : null
    this.policy.pause = settings.budgetAction === 'pause'
    this.policy.action = settings.budgetAction
  }
  read() {
    try {
      const data = JSON.parse(readFileSync(this.file, 'utf8'))
      const checked = optionsOf(data, this.defaults)
      if (!checked || typeof data.revision !== 'string' || !data.revision || data.version !== 1) throw Error()
      // A different unit must never silently turn a yuan threshold into dollars.
      if (checked.currency !== this.defaults.currency) {
        const { currency, budget, budgetEnabled } = this.defaults
        Object.assign(checked, { currency, budget, budgetEnabled })
      }
      return { ...checked, revision: data.revision }
    } catch (error) {
      if (error?.code === 'ENOENT') return { ...this.defaults, revision: 'default' }
      this.warn('Cannot read task settings. The file was left unchanged.')
      return null
    }
  }
  request(action, input) {
    if (action === 'settings') {
      const data = this.read()
      if (!data) return 'failed'
      if (this.value.revision !== data.revision) {
        this.apply(data)
        this.change()
      }
      return { ...this.value }
    }
    const clean = optionsOf(input, this.value)
    if (!clean || clean.currency !== this.defaults.currency) return 'invalid'
    const revision = randomUUID()
    const lock = this.file + '.lock', temp = this.file + '.' + revision + '.tmp'
    let locked = false, wrote = false
    try {
      mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 })
      mkdirSync(lock)
      locked = true
      const current = this.read()
      if (!current) return 'failed'
      if (input.revision !== current.revision) return 'stale'
      const saved = { ...clean, revision }
      writeFileSync(temp, JSON.stringify({ version: 1, ...saved }), { mode: 0o600, flag: 'wx', flush: true })
      wrote = true
      renameSync(temp, this.file)
      wrote = false
      this.apply(saved)
    } catch { return 'failed' }
    finally {
      if (wrote) try { unlinkSync(temp) } catch {}
      if (locked) try { rmdirSync(lock) } catch {}
    }
    this.change()
    return { ...this.value }
  }
}
