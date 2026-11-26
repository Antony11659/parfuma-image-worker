import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtemp, readFile, rm, stat, truncate, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import sharp from 'sharp'
import { compose, renderBackground } from '../src/compositor.js'
import { loadPreset, sha256 } from '../src/preset.js'
import { floorReflection } from '../src/studio.js'

const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url))
const fixture = fileURLToPath(new URL('./create-fixture.js', import.meta.url))
const config = await loadPreset()
let folder
let input

before(async () => {
  folder = await mkdtemp(join(tmpdir(), 'parfuma-worker-test-'))
  input = join(folder, 'source.png')
  execFileSync(process.execPath, [fixture, input])
})
after(async () => {
  if (folder) await rm(folder, { recursive: true, force: true })
})

function runCandidate(name) {
  const output = join(folder, name + '.webp')
  const report = join(folder, name + '.json')
  const args = ['compose', '--input', input, '--approved', '--output', output, '--report', report]
  execFileSync(process.execPath, [cli, ...args])
  return { output, report }
}

test('background is opaque sRGB and the programmed halo and floor are visible', async () => {
  const image = sharp(await renderBackground(config.preset))
  const { format, width, height, hasAlpha, space } = await image.metadata()
  assert.deepEqual({ format, width, height, hasAlpha, space }, {
    format: 'png', width: 900, height: 1200, hasAlpha: false, space: 'srgb',
  })
  const data = await image.raw().toBuffer()
  const blue = (x, y) => data[(y * width + x) * 3 + 2]
  assert.ok(blue(450, 163) > blue(450, 90))
  assert.ok(blue(450, 930) > blue(450, 860))
  assert.ok(blue(0, 0) < 25)
})

test('separate CLI processes produce identical validated WebP bytes', async () => {
  const first = runCandidate('first')
  const second = runCandidate('second')
  const [image, replay, firstJson, secondJson, source] = await Promise.all(
    [first.output, second.output, first.report, second.report, input].map(path => readFile(path)),
  )
  const report = JSON.parse(firstJson)
  const replayReport = JSON.parse(secondJson)
  assert.deepEqual(image, replay)
  assert.equal(report.input.sha256, sha256(source))
  assert.equal(report.output.sha256, sha256(image))
  assert.equal(report.output.sha256, replayReport.output.sha256)
  assert.equal(report.preset.sha256, config.presetChecksum)
  assert.equal(report.output.bytes, image.length)
  assert.ok(image.length >= 80_000 && image.length <= 200_000)
  assert.equal(report.status, 'passed')
  assert.equal(report.output.aspectRatio, '3:4')
  assert.equal(report.output.opaque, true)
  assert.equal(report.product.clipped, false)
  assert.equal(report.product.baseY, 1030)
  assert.equal(report.product.left * 2 + report.product.width, 900)
  assert.ok(Math.abs(report.product.width - report.product.height * report.input.trim.width / report.input.trim.height) < 1)
  assert.ok(report.processingMs > 0 && report.processPeakRssKiB > 0)
  const decoded = sharp(image)
  const { width, height, format, hasAlpha } = await decoded.metadata()
  assert.deepEqual([width, height, format, hasAlpha], [900, 1200, 'webp', false])
  assert.equal((await decoded.raw().toBuffer()).length, 900 * 1200 * 3)
})

test('the configurable broad frame moves the bottle and preserves proportions', async () => {
  const { report } = await compose({ ...config, input, framing: 'broad' })
  assert.equal(report.product.baseY, 1004)
  assert.equal(report.product.height, 825)
  assert.ok(Math.abs(report.product.width - 825 * report.input.trim.width / report.input.trim.height) < 1)
  assert.equal(report.product.clipped, false)
})

test('reflection flips the base upward and fades its alpha', async () => {
  const bottle = Buffer.from([255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 255, 255, 255, 255])
  const options = { opacity: 0.3, sourceFraction: 1, verticalScale: 0.5, blur: 0, fadePower: 1 }
  const layer = await floorReflection(bottle, { width: 1, height: 4, left: 449, top: 1026 }, options)
  assert.equal(layer.top, 1030)
  assert.equal(layer.raw.height, 2)
  assert.ok(layer.input[2] > layer.input[0])
  assert.equal(layer.input[3], 77)
  assert.equal(layer.input[7], 0)
})

test('rejects non-PNG, missing or empty alpha, edge-touching product, and oversized images', async () => {
  const cases = [
    ['jpeg', { width: 12, height: 12, channels: 3, background: '#303030' }, /still PNG/],
    ['png', { width: 12, height: 12, channels: 3, background: '#303030' }, /alpha channel/],
    ['png', { width: 12, height: 12, channels: 4, background: '#00000000' }, /no visible product/],
    ['png', { width: 12, height: 12, channels: 4, background: '#201008E0' }, /input edge/],
    ['png', { width: 6001, height: 4, channels: 4, background: '#00000000' }, /6000 px/],
    ['png', { width: 5000, height: 3300, channels: 4, background: '#00000000' }, /pixel limit/i],
  ]
  for (const [index, [format, create, expected]] of cases.entries()) {
    const bad = join(folder, `bad-${index}.png`)
    await sharp({ create }).toFormat(format).toFile(bad)
    await assert.rejects(compose({ ...config, input: bad }), expected)
  }
  const large = join(folder, 'large.png')
  await writeFile(large, '')
  await truncate(large, 20 * 1024 * 1024 + 1)
  await assert.rejects(compose({ ...config, input: large }), /20 MiB/)
})

test('a bounded quality search fails explicitly and creates no candidate or report', async () => {
  const preset = structuredClone(config.preset)
  preset.webp = { ...preset.webp, minQuality: 11, maxQuality: 12 }
  const custom = join(folder, 'small.json')
  const output = join(folder, 'small.webp')
  const report = join(folder, 'small-report.json')
  await writeFile(custom, JSON.stringify(preset))
  const result = spawnSync(process.execPath, [
    cli, 'compose', '--input', input, '--approved', '--output', output, '--report', report, '--preset', custom,
  ], { encoding: 'utf8' })
  assert.equal(result.status, 1)
  assert.match(result.stderr, /No WebP fits.*Measured.*across 2 encodes/s)
  await assert.rejects(stat(output), { code: 'ENOENT' })
  await assert.rejects(stat(report), { code: 'ENOENT' })
})

test('CLI requires explicit source approval', () => {
  const result = spawnSync(process.execPath, [
    cli, 'compose', '--input', input, '--output', join(folder, 'unapproved.webp'), '--report', join(folder, 'unapproved.json'),
  ], { encoding: 'utf8' })
  assert.equal(result.status, 1)
  assert.match(result.stderr, /--approved/)
})

test('an existing report is preserved and the new output is cleaned up', async () => {
  const output = join(folder, 'existing.webp')
  const report = join(folder, 'existing.json')
  await writeFile(report, 'previous report')
  const result = spawnSync(process.execPath, [
    cli, 'compose', '--input', input, '--approved', '--output', output, '--report', report,
  ], { encoding: 'utf8' })
  assert.equal(result.status, 1)
  assert.match(result.stderr, /EEXIST/)
  assert.equal(await readFile(report, 'utf8'), 'previous report')
  await assert.rejects(stat(output), { code: 'ENOENT' })
})
