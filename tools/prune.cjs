// A preview never removes records. A separate invocation must supply its token.
const { parseArgs } = require('node:util')
const { resolve } = require('node:path')

async function main() {
  const { values } = parseArgs({ options: {
    file: { type: 'string' },
    'max-age-days': { type: 'string' },
    'max-records': { type: 'string' },
    'max-bytes': { type: 'string' },
    confirm: { type: 'string' },
    help: { type: 'boolean', short: 'h' },
  } })
  if (values.help) {
    console.log(`node tools/prune.cjs [--file PATH] [--max-age-days 30] [--max-records 500] [--max-bytes 8388608]
Preview only. Set a limit to 0 to turn it off. Use the same options as in DSH.
To delete exactly the listed records, run again with the same options and --confirm TOKEN.
先预览，核对候选记录后用相同参数追加 --confirm TOKEN 确认删除。各项设为 0 可取消对应限制。`)
    return
  }
  const options = {}
  for (const [flag, key] of [['max-age-days', 'maxAgeDays'], ['max-records', 'maxRecords'], ['max-bytes', 'maxBytes']]) {
    const input = values[flag]
    if (input === undefined) continue
    if (!/^\d+$/.test(input) || !Number.isSafeInteger(Number(input))) throw Error(`Invalid --${flag}`)
    options[key] = Number(input)
  }
  if (values.file !== undefined && !values.file.trim()) throw Error('Invalid --file')
  const { CleanupMemory } = await import('../memory.js')
  const memory = new CleanupMemory(values.file, undefined, options)
  const preview = memory.previewPrune()
  if (!preview) throw Error('Could not read memos. Nothing removed.')
  const file = resolve(memory.file)
  if (values.confirm === undefined) {
    console.log(JSON.stringify({ file, limits: memory.limits, ...preview }, null, 2))
    if (preview.count) console.error('仅预览，尚未删除。确认后用相同参数追加 --confirm TOKEN。Preview only. Repeat with --confirm TOKEN to delete.')
    return
  }
  if (values.confirm !== preview.token) throw Error('Preview expired or token does not match. Preview again. Nothing removed.')
  const removed = memory.prune({ confirm: values.confirm })
  if (!removed) throw Error('Update failed or records changed. Preview again. Nothing removed.')
  console.log(JSON.stringify({ file, removed }))
}

main().catch(error => { console.error(error.message); process.exitCode = 1 })
