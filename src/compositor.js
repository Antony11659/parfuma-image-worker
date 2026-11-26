import { open } from 'node:fs/promises'
import { performance } from 'node:perf_hooks'
import sharp from 'sharp'
import { WIDTH, HEIGHT, sha256 } from './preset.js'
import { canvas, studioBackground, contactShadow, floorReflection } from './studio.js'

const MAX_INPUT_BYTES = 20 * 1024 * 1024
const MAX_INPUT_PIXELS = 16_000_000
const MAX_INPUT_SIDE = 6000
const MIN_OUTPUT_BYTES = 80_000
const MAX_OUTPUT_BYTES = 200_000

async function readSource(file) {
  const handle = await open(file, 'r')
  try {
    const stat = await handle.stat()
    if (!stat.isFile()) throw new Error('Input must be a regular PNG file.')
    const { size } = stat
    if (!size || size > MAX_INPUT_BYTES) throw new Error('Input PNG must be between 1 byte and 20 MiB.')
    const bytes = Buffer.alloc(size + 1)
    let length = 0
    while (length < bytes.length) {
      const { bytesRead } = await handle.read(bytes, length, bytes.length - length, length)
      if (!bytesRead) break
      length += bytesRead
    }
    if (length !== size) throw new Error('Input changed while being read.')
    return bytes.subarray(0, length)
  } finally {
    await handle.close()
  }
}

function alphaBounds(pixels, width, height) {
  let left = width
  let right = -1
  let top = height
  let bottom = -1
  let peak = 0
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const alpha = pixels[(y * width + x) * 4 + 3]
      if (!alpha) continue
      if (alpha > peak) peak = alpha
      if (x < left) left = x
      if (x > right) right = x
      if (y < top) top = y
      bottom = y
    }
  }
  if (!peak) throw new Error('Input alpha has no visible product.')
  return { left, top, width: right - left + 1, height: bottom - top + 1 }
}

function findFootprint(pixels, width, height) {
  const firstRow = height - Math.max(1, Math.ceil(height * 0.025))
  let left = width
  let right = -1
  for (let y = firstRow; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (pixels[(y * width + x) * 4 + 3] < 32) continue
      if (x < left) left = x
      if (x > right) right = x
    }
  }
  return right < left ? { left: 0, right: width - 1 } : { left, right }
}

async function prepareBottle(bytes, framing) {
  const source = sharp(bytes, { limitInputPixels: MAX_INPUT_PIXELS, failOn: 'warning' })
  const metadata = await source.metadata()
  if (metadata.format !== 'png' || (metadata.pages ?? 1) !== 1 || isAnimatedPng(bytes)) {
    throw new Error('Input must be a still PNG.')
  }
  if (!metadata.hasAlpha) throw new Error('Input PNG must have an alpha channel.')
  if (Math.max(metadata.width, metadata.height) > MAX_INPUT_SIDE) {
    throw new Error(`Input dimensions must be at most ${MAX_INPUT_SIDE} px per side.`)
  }
  const decoded = await source.autoOrient().toColourspace('srgb').raw().toBuffer({ resolveWithObject: true })
  const { width, height, channels } = decoded.info
  if (channels !== 4) throw new Error('Input did not decode as RGBA.')
  const trim = alphaBounds(decoded.data, width, height)
  if (trim.left === 0 || trim.top === 0 || trim.left + trim.width === width || trim.top + trim.height === height) {
    throw new Error('Visible alpha reaches an input edge. Supply the full bottle with a transparent border.')
  }
  const cropped = await sharp(decoded.data, { raw: { width, height, channels: 4 } })
    .extract(trim).raw().toBuffer()
  const resized = await sharp(cropped, { raw: { width: trim.width, height: trim.height, channels: 4 } })
    .resize({ width: framing.maxWidth, height: framing.maxHeight, fit: 'inside', kernel: 'lanczos3' })
    .raw().toBuffer({ resolveWithObject: true })
  const drawn = resized.info
  const frame = {
    left: Math.floor((WIDTH - drawn.width) / 2), top: framing.baseY - drawn.height,
    width: drawn.width, height: drawn.height,
    footprint: findFootprint(resized.data, drawn.width, drawn.height),
  }
  if (frame.left < 1 || frame.top < 1 || frame.left + frame.width >= WIDTH || frame.top + frame.height >= HEIGHT) {
    throw new Error('Bottle placement clips the product.')
  }
  return { raw: resized.data, frame, trim, width, height }
}

function isAnimatedPng(bytes) {
  for (let offset = 8; offset + 12 <= bytes.length;) {
    const length = bytes.readUInt32BE(offset)
    if (bytes.toString('ascii', offset + 4, offset + 8) === 'acTL') return true
    offset += 12 + length
  }
  return false
}

async function encode(pixels, raw, { minQuality, maxQuality, effort, smartSubsample }) {
  const attempts = []
  for (let quality = maxQuality; quality >= minQuality; quality--) {
    const image = await sharp(pixels, { raw }).removeAlpha().webp({ quality, effort, smartSubsample }).toBuffer()
    attempts.push({ quality, bytes: image.length })
    if (image.length >= MIN_OUTPUT_BYTES && image.length <= MAX_OUTPUT_BYTES) return { image, quality, attempts }
  }
  const sizes = attempts.map(attempt => attempt.bytes)
  throw new Error(
    `No WebP fits ${MIN_OUTPUT_BYTES}–${MAX_OUTPUT_BYTES} bytes at qualities ${minQuality}–${maxQuality}. ` +
    `Measured ${Math.min(...sizes)}–${Math.max(...sizes)} bytes across ${attempts.length} encodes.`,
  )
}

export async function validate(image) {
  const check = sharp(image, { failOn: 'warning' })
  const { format, width, height, hasAlpha, space } = await check.metadata()
  if (format !== 'webp' || width !== WIDTH || height !== HEIGHT || width * 4 !== height * 3 ||
      hasAlpha || space !== 'srgb' || image.length < MIN_OUTPUT_BYTES || image.length > MAX_OUTPUT_BYTES) {
    throw new Error('Encoded candidate failed WebP, sRGB, geometry, opacity, or byte-size validation.')
  }
  await check.raw().toBuffer()
  return { format, width, height, aspectRatio: '3:4', colourspace: space, opaque: true, bytes: image.length }
}

export async function renderBackground(preset) {
  return sharp(studioBackground(preset.background), { raw: canvas }).png().toBuffer()
}

export async function compose({ input, preset, presetChecksum, framing = 'standard' }) {
  const started = performance.now()
  if (!Object.hasOwn(preset.framing, framing)) throw new Error(`Unknown framing: ${framing}.`)
  const bytes = await readSource(input)
  const bottle = await prepareBottle(bytes, preset.framing[framing])
  const { frame } = bottle
  const layers = [
    await floorReflection(bottle.raw, frame, preset.reflection),
    contactShadow(frame, preset.shadow),
    { input: bottle.raw, raw: { width: frame.width, height: frame.height, channels: 4 }, left: frame.left, top: frame.top },
  ]
  const composite = await sharp(studioBackground(preset.background), { raw: canvas })
    .composite(layers).raw().toBuffer({ resolveWithObject: true })
  const { image, quality, attempts } = await encode(composite.data, composite.info, preset.webp)
  const output = await validate(image)
  return {
    image,
    report: {
      status: 'passed',
      preset: { version: preset.version, sha256: presetChecksum, framing },
      input: { sha256: sha256(bytes), width: bottle.width, height: bottle.height, bytes: bytes.length, trim: bottle.trim },
      product: { left: frame.left, top: frame.top, width: frame.width, height: frame.height, baseY: frame.top + frame.height, clipped: false },
      output: { ...output, sha256: sha256(image), quality, attempts },
      processingMs: Number((performance.now() - started).toFixed(1)),
      processPeakRssKiB: process.resourceUsage().maxRSS,
      runtime: { platform: process.platform, arch: process.arch, node: process.versions.node, sharp: sharp.versions.sharp,
        libvips: sharp.versions.vips, libwebp: sharp.versions.webp },
    },
  }
}
