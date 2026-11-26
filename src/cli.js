import { mkdir, open, unlink } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { compose, renderBackground } from './compositor.js'
import { loadPreset } from './preset.js'

const usage = `Usage:
  npm run background -- --output <preview.png> [--preset <json>]
  npm run compose -- --input <source.png> --approved --output <candidate.webp> --report <report.json>
      [--preset <json>] [--framing <standard|broad>]`

async function save(path, contents) {
  await mkdir(dirname(path), { recursive: true })
  const file = await open(path, 'wx')
  try {
    try {
      await file.writeFile(contents)
    } finally {
      await file.close()
    }
  } catch (error) {
    await unlink(path)
    throw error
  }
}

async function main(args) {
  const [command, ...options] = args
  if (!command || command === '--help' || options.includes('--help')) {
    console.log(usage)
    return
  }
  if (command !== 'background' && command !== 'compose') throw new Error(`Unknown command: ${command}.`)
  const common = { output: { type: 'string' }, preset: { type: 'string' } }
  const composition = {
    input: { type: 'string' }, approved: { type: 'boolean' }, report: { type: 'string' },
    framing: { type: 'string', default: 'standard' },
  }
  const { values } = parseArgs({ args: options, options: command === 'compose' ? { ...common, ...composition } : common })
  const { output, input, report, approved, framing } = values
  if (!output) throw new Error('--output is required.')
  const preset = await loadPreset(values.preset)

  if (command === 'background') {
    if (!output.endsWith('.png')) throw new Error('Background output must use the .png extension.')
    await save(output, await renderBackground(preset.preset))
    console.log(output)
    return
  }

  if (!input || !approved || !report) throw new Error('Supply --input, --approved and --report for an approved transparent PNG.')
  if (!output.endsWith('.webp') || !report.endsWith('.json')) throw new Error('Use .webp output and a .json report.')
  if (new Set([input, output, report].map(path => resolve(path))).size !== 3) {
    throw new Error('Input, output and report paths must be distinct.')
  }
  const candidate = await compose({ ...preset, input, framing })
  await save(output, candidate.image)
  try {
    await save(report, JSON.stringify(candidate.report, null, 2) + '\n')
  } catch (error) {
    await unlink(output)
    throw error
  }
  console.log(JSON.stringify(candidate.report, null, 2))
}

main(process.argv.slice(2)).catch(error => {
  console.error(error.message)
  process.exitCode = 1
})
