import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import test from 'node:test'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { CleanupMemory, extractMemo, memoryInstruction } from '../memory.js'

const summary = '临时配置备忘\n- 本地端口 8080 已关闭'
const memo = { summary, language: 'zh' }
function fixture(t, options) {
  // Always use isolated, synthetic data, regardless of the user's DSH_HOME.
  const dir = mkdtempSync(fileURLToPath(new URL('./.memo-test-', import.meta.url)))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = join(dir, 'memory.json')
  const warnings = []
  return { dir, file, warnings, memory: new CleanupMemory(file, msg => warnings.push(msg), options) }
}

test('only the named section is captured, even after a long answer', () => {
  for (const heading of ['临时配置备忘：', '**临时配置备忘**：', '### **临时配置备忘：**', '## 临时配置备忘 ##']) {
    assert.equal(extractMemo('正文'.repeat(2500) + '\r\n' + heading + '\r\n- 本地端口 8080 已关闭\n## 其他\n正文'), summary)
  }
  assert.equal(extractMemo('Report\n__Temporary configuration memo__:\nNone'), 'Temporary configuration memo\nNone')
  assert.equal(extractMemo('**临时配置备忘**：无'), '临时配置备忘\n无')
  assert.equal(extractMemo('## temporary configuration memo: None'), 'Temporary configuration memo\nNone')
  assert.equal(extractMemo(summary), summary)
})

test('no fallback to text outside a valid, complete, size-limited section', () => {
  for (const text of [undefined, '', '已完成', '正文中提到临时配置备忘\n示例',
    '临时配置备忘：', '临时配置备忘\n\n# 其他内容\n- 项目',
    '~~~\n临时配置备忘\n示例\n~~~', summary + '\n' + '值'.repeat(4000),
    summary + '\n' + 'x'.repeat(4000), summary + '\n-----BEGIN PRIVATE KEY-----\nexample']) {
    assert.equal(extractMemo(text), '')
  }
})

test('credential lines, URL secrets and extra fields do not reach storage or injected context', t => {
  const { file, memory } = fixture(t)
  const input = {
    workspace: 'https://example:fake1@example.invalid',
    summary: ['private-body', summary, 'Authorization: Bearer fake2', '密码：fake3',
      'API_KEY=fake4', 'https://user:fake5@proxy.invalid:1080', 'http://proxy.invalid/?q=fake6',
      '令牌：', 'fake7', 'Cookie: fake8', 'sk-fake9999', 'https://example.invalid/fake10'].join('\n'),
    evidence: { succeeded: 3, failed: 1, other: 'fake11' },
  }
  const row = memory.remember('A', input)
  assert.equal(row.summary, summary)
  assert.deepEqual(memory.record('A').evidence, { succeeded: 3, failed: 1 })
  for (const text of [readFileSync(file, 'utf8'), memoryInstruction(row), memoryInstruction(input)]) {
    assert.doesNotMatch(text, /private-body|fake\d/)
    assert.match(text, /8080/)
  }
  assert.match(memoryInstruction(row), /用户当前明确授权/)
  assert.match(memoryInstruction(row, 'en'), /Never reapply/)
  assert.equal(memoryInstruction({ summary: 'missing section' }), '')
})

test('legacy v2 records are sanitized on read and preserved on unrelated writes', t => {
  const { memory, file } = fixture(t)
  const old = { id: 'old', summary: 'private-body\n' + summary + '\ntoken=fake' }
  const missing = { id: 'other', summary: 'private-body', unknown: 'legacy' }
  writeFileSync(file, JSON.stringify({ version: 2, sessions: { A: old, B: missing } }))
  assert.equal(memory.record('A').summary, summary)
  assert.equal(memory.record('B'), null)
  assert.equal(memory.remember('C', { ...memo, evidence: { succeeded: -1, failed: 2 } }).evidence, undefined)
  assert.equal(memory.record('A').id, 'old')
  assert.doesNotMatch(JSON.stringify(memory.read()), /private-body|fake/)
  const persisted = JSON.parse(readFileSync(file, 'utf8')).sessions
  assert.deepEqual(persisted.A, old)
  assert.deepEqual(persisted.B, missing)
  assert.equal(memory.forget('B'), true)
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')).sessions.A, old)
})

test('rejected summaries keep the previous record, explicit None replaces it, forget is scoped', t => {
  const { memory, dir, warnings } = fixture(t)
  const first = memory.remember('A', memo)
  const other = memory.remember('B', memo)
  assert.equal(memory.forget('A', other.id), false)
  assert.deepEqual(memory.record('A'), first)
  assert.equal(memory.remember('A', { summary: 'unrelated' }), null)
  assert.deepEqual(memory.record('A'), first)
  assert.equal(memory.remember('A', { summary: '临时配置备忘：无' }).summary, '临时配置备忘\n无')
  assert.equal(memory.forget('A'), true)
  assert.equal(memory.record('A'), null)
  assert.equal(memory.forget('A'), false)
  assert.deepEqual(memory.record('B'), other)
  assert.deepEqual(readdirSync(dir), ['memory.json'])
  assert.deepEqual(warnings, [])
})

test('corrupt or unsupported data is preserved and backed up once without overwriting any session', t => {
  const { memory, file, dir, warnings } = fixture(t)
  const damaged = '{"version":2,"sessions":{"A":{"id":"a","summary":"bad"'
  writeFileSync(file, damaged)
  assert.equal(memory.record('A'), null)
  assert.equal(memory.remember('B', memo), null)
  assert.equal(memory.forget('A'), false)
  assert.equal(readFileSync(file, 'utf8'), damaged)
  const backups = readdirSync(dir).filter(name => name.endsWith('.bak'))
  assert.equal(backups.length, 1)
  assert.equal(readFileSync(join(dir, backups[0]), 'utf8'), damaged)
  assert.ok(warnings.length)
  const newer = '{"version":3,"sessions":{}}'
  writeFileSync(file, newer)
  assert.equal(memory.remember('C', memo), null)
  assert.equal(readFileSync(file, 'utf8'), newer)
})

test('read failures and competing writers never initialize an empty replacement', t => {
  const { memory, file, warnings } = fixture(t)
  const initial = memory.remember('original', memo)
  mkdirSync(file + '.lock')
  assert.equal(memory.remember('second', memo), null)
  assert.deepEqual(memory.record('original'), initial)
  assert.ok(warnings.length)
  const blocked = new CleanupMemory(file + '.lock', e => warnings.push(e))
  assert.equal(blocked.remember('another', memo), null)
  assert.deepEqual(memory.record('original'), initial)
})

test('repeated lookups parse once, never expose cached objects and refresh after replacement or removal', t => {
  const { file, memory } = fixture(t)
  const initial = memory.remember('one', { ...memo, evidence: { succeeded: 1, failed: 0 } })
  const parse = t.mock.method(JSON, 'parse')
  const value = memory.record('one')
  value.evidence.failed = 42
  memory.read().sessions.one.summary = 'tampered'
  for (let i = 0; i < 200; i++) {
    assert.equal(memory.record('missing-' + i), null)
    assert.deepEqual(memory.record('one'), initial)
  }
  assert.equal(parse.mock.callCount(), 1)
  parse.mock.restore()
  const other = new CleanupMemory(file)
  const updated = other.remember('one', { ...memo, evidence: { succeeded: 2, failed: 0 } })
  assert.deepEqual(memory.record('one'), updated)
  rmSync(file)
  assert.equal(memory.record('one'), null)
  assert.deepEqual(memory.record('one'), null)
})

test('age is evaluated at lookup time, expired rows stay viewable and deletable but cannot be injected', t => {
  let now = Date.UTC(2026, 0, 1)
  const { file, memory } = fixture(t, { now: () => now })
  const saved = memory.remember('A', memo)
  const original = readFileSync(file, 'utf8')
  now += 30 * 86_400_000 - 1
  assert.deepEqual(memory.record('A'), saved)
  now++
  assert.equal(memory.record('A'), null)
  assert.equal(memory.read().sessions.A, undefined)
  const expired = memory.record('A', { includeExpired: true })
  assert.deepEqual(expired, { ...saved, expired: true })
  assert.deepEqual(memory.read({ includeExpired: true }).sessions.A, expired)
  assert.equal(memoryInstruction(expired), '')
  assert.equal(memory.previewPrune().entries[0].reason, 'age')
  assert.equal(readFileSync(file, 'utf8'), original)
  assert.equal(memory.forget('A', expired.id), true)
  assert.equal(memory.record('A', { includeExpired: true }), null)
})

test('only the newest N entries are active, old ones survive new writes and each policy can be disabled', t => {
  let now = Date.UTC(2026, 0, 1)
  const { file, memory } = fixture(t, { maxAgeDays: 0, maxRecords: 2, now: () => now })
  const a = memory.remember('A', memo)
  const b = memory.remember('B', memo)
  now += 50 * 86_400_000
  memory.remember('C', memo)
  assert.deepEqual(Object.keys(memory.read().sessions), ['B', 'C'])
  assert.equal(memory.record('A'), null)
  assert.deepEqual(memory.record('A', { includeExpired: true }), { ...a, expired: true })
  assert.equal(memory.previewPrune().entries[0].reason, 'count')
  memory.remember('A', memo)
  assert.equal(memory.record('B'), null)
  const unrestricted = new CleanupMemory(file, undefined, { maxAgeDays: 0, maxRecords: 0, maxBytes: 0 })
  assert.deepEqual(unrestricted.record('B'), b)
  assert.equal(unrestricted.previewPrune().count, 0)
  assert.equal(unrestricted.previewPrune().total, 3)
})

test('bulk deletion requires a fresh preview bound to the exact rows and limits', t => {
  let now = Date.UTC(2026, 0, 1)
  const { file, memory } = fixture(t, { maxAgeDays: 2, now: () => now })
  memory.remember('A', memo)
  now += 3 * 86_400_000
  const before = memory.previewPrune()
  assert.equal(memory.prune(), 0)
  assert.equal(memory.prune({ confirm: true }), 0)
  assert.equal(memory.prune({ confirm: '0'.repeat(64) }), 0)
  const different = new CleanupMemory(file, undefined, { maxAgeDays: 1, now: () => now })
  assert.equal(different.prune({ confirm: before.token }), 0)
  const survivor = memory.remember('B', memo)
  assert.equal(memory.prune({ confirm: before.token }), 0)
  const preview = memory.previewPrune()
  assert.equal(preview.total, 2)
  assert.equal(preview.count, 1)
  assert.equal(memory.prune({ confirm: preview.token }), 1)
  assert.equal(memory.prune({ confirm: preview.token }), 0)
  assert.equal(memory.record('A', { includeExpired: true }), null)
  assert.deepEqual(memory.record('B'), survivor)
})

test('UTF-8 byte limits protect both reads and writes without replacing or caching failed changes', t => {
  const { file, warnings, memory } = fixture(t)
  const initial = memory.remember('first', memo)
  const original = readFileSync(file)
  const warn = msg => warnings.push(msg)
  const tooSmall = new CleanupMemory(file, warn, { maxBytes: original.length - 1 })
  assert.equal(tooSmall.record('first'), null)
  assert.equal(tooSmall.previewPrune(), null)
  assert.equal(warnings.length, 1)
  assert.equal(tooSmall.remember('second', memo), null)
  const full = new CleanupMemory(file, warn, { maxBytes: original.length })
  assert.deepEqual(full.record('first'), initial)
  assert.equal(full.remember('first', { summary: summary + '新' }), null)
  assert.deepEqual(full.record('first'), initial)
  assert.deepEqual(readFileSync(file), original)
})

test('CLI only removes listed candidates after a separate, explicit confirmation', t => {
  const { memory, file } = fixture(t)
  const script = fileURLToPath(new URL('../tools/prune.cjs', import.meta.url))
  const run = (...args) => spawnSync(process.execPath, [script, '--file', file, '--max-age-days', '0', '--max-records', '1', ...args],
    { env: { ...process.env, BETTER_TASK_CONTROL_MEMORY_FILE: file }, encoding: 'utf8', windowsHide: true })
  memory.remember('older', memo)
  const latest = memory.remember('latest', memo)
  const original = readFileSync(file)
  const preview = run()
  assert.equal(preview.status, 0, preview.stderr)
  const { token, entries } = JSON.parse(preview.stdout)
  assert.equal(entries[0].sessionId, 'older')
  assert.doesNotMatch(preview.stdout, /本地端口 8080|临时配置备忘/)
  assert.notEqual(run('--confirm', 'yes').status, 0)
  assert.notEqual(run('--max-age-days', '-1').status, 0)
  assert.deepEqual(readFileSync(file), original)
  const confirmed = run('--confirm', token)
  assert.equal(confirmed.status, 0, confirmed.stderr)
  assert.equal(JSON.parse(confirmed.stdout).removed, 1)
  assert.equal(memory.record('older', { includeExpired: true }), null)
  assert.deepEqual(memory.record('latest'), latest)
})
