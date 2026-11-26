import { readFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'

export const WIDTH = 900
export const HEIGHT = 1200
export const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')
const defaultPreset = new URL('../presets/parfuma-master-v1.json', import.meta.url)

function numericFields(object, group, fields) {
  for (const [field, [min, max, integer = false]] of Object.entries(fields)) {
    const value = object?.[field]
    if (!Number.isFinite(value) || value < min || value > max || (integer && !Number.isInteger(value))) {
      throw new Error(`Preset ${group}.${field} must be ${integer ? 'an integer' : 'a number'} between ${min} and ${max}.`)
    }
  }
}

function colorFields(object, group, keys) {
  for (const key of keys) {
    if (typeof object?.[key] !== 'string' || !/^#[0-9a-f]{6}$/i.test(object[key])) {
      throw new Error(`Preset ${group}.${key} must be a six-digit hex color.`)
    }
  }
}

export async function loadPreset(file = defaultPreset) {
  const bytes = await readFile(file)
  const preset = JSON.parse(bytes)
  if (!preset || typeof preset.version !== 'string' || !preset.version.trim()) {
    throw new Error('Preset version is required.')
  }
  if (preset.canvas?.width !== WIDTH || preset.canvas?.height !== HEIGHT) {
    throw new Error(`Preset canvas must be ${WIDTH} × ${HEIGHT}.`)
  }
  const { background, framing, shadow, reflection, webp } = preset
  const { vignette, halo, floor } = background ?? {}
  const x = [0, WIDTH - 1]
  const y = [0, HEIGHT - 1]
  const px = [1, WIDTH * 2]
  const py = [1, HEIGHT * 2]
  const ratio = [0, 1]
  colorFields(background, 'background', ['baseColor', 'vignetteColor'])
  numericFields(vignette, 'vignette', { centerX: x, centerY: y, spreadX: px, spreadY: py, opacity: ratio })
  numericFields(halo, 'halo', {
    centerX: x, crownY: y, radiusX: px, radiusY: py, coreWidth: py, glowWidth: py,
    coreOpacity: ratio, glowOpacity: ratio, falloffRadiusRatio: [0.01, 10], fadeStartY: y, fadeEndY: y, sideIntensity: ratio,
  })
  if (halo.fadeEndY <= halo.fadeStartY) throw new Error('Halo fade must end below its start.')
  colorFields(halo, 'halo', ['coreColor', 'glowColor'])
  numericFields(floor, 'floor', {
    centerX: x, horizonY: y, spreadX: px, spreadY: py, aboveHorizonSpreadRatio: [0.01, 10], glowOpacity: ratio, lineWidth: py, lineOpacity: ratio,
  })
  colorFields(floor, 'floor', ['glowColor', 'lineColor'])
  if (!framing || !Object.hasOwn(framing, 'standard')) throw new Error('Preset must define standard framing.')
  for (const [name, frame] of Object.entries(framing)) {
    numericFields(frame, `framing.${name}`, {
      maxWidth: [1, WIDTH - 2, true], maxHeight: [1, HEIGHT - 2, true], baseY: [2, HEIGHT - 1, true],
    })
    if (frame.maxHeight >= frame.baseY) throw new Error(`Preset framing.${name} can place a bottle outside the canvas.`)
  }
  numericFields(shadow, 'shadow', { opacity: ratio, widthRatio: [0.01, 2], spreadY: py, offsetY: [-HEIGHT, HEIGHT] })
  colorFields(shadow, 'shadow', ['color'])
  numericFields(reflection, 'reflection', {
    opacity: ratio, sourceFraction: [0.01, 1], verticalScale: [0.01, 1], blur: [0, 50], fadePower: [0.1, 10],
  })
  if (reflection.blur > 0 && reflection.blur < 0.3) throw new Error('Reflection blur must be zero or at least 0.3.')
  numericFields(webp, 'webp', {
    minQuality: [1, 100, true], maxQuality: [1, 100, true], effort: [0, 6, true],
  })
  if (webp.minQuality > webp.maxQuality || typeof webp.smartSubsample !== 'boolean') {
    throw new Error('Invalid WebP quality range or smartSubsample setting.')
  }
  return { preset, presetChecksum: sha256(bytes) }
}
