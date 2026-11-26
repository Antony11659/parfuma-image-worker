import sharp from 'sharp'
import { WIDTH, HEIGHT } from './preset.js'

export const canvas = { width: WIDTH, height: HEIGHT, channels: 3 }
const rgba = { ...canvas, channels: 4 }
const rgb = color => [1, 3, 5].map(index => Number.parseInt(color.slice(index, index + 2), 16))
const gaussian = z => Math.exp(-0.5 * z * z)
const clamp = value => Math.min(1, Math.max(0, value))

export function studioBackground({ baseColor, vignetteColor, vignette, halo, floor }) {
  const pixels = Buffer.alloc(WIDTH * HEIGHT * 3)
  const [base, vignetteRgb, haloGlow, haloCore, floorGlow, floorLine] = [
    baseColor, vignetteColor, halo.glowColor, halo.coreColor, floor.glowColor, floor.lineColor,
  ].map(rgb)
  const haloCenterY = halo.crownY + halo.radiusY
  let offset = 0
  for (let y = 0; y < HEIGHT; y++) {
    const vignetteY = gaussian((y - vignette.centerY) / vignette.spreadY) * vignette.opacity
    const haloY = (y - haloCenterY) / halo.radiusY
    const haloFade = 1 - clamp((y - halo.fadeStartY) / (halo.fadeEndY - halo.fadeStartY))
    const floorY = y - floor.horizonY
    const floorBrightness = gaussian(floorY / (floorY < 0 ? floor.spreadY * floor.aboveHorizonSpreadRatio : floor.spreadY))
    const horizon = gaussian(floorY / floor.lineWidth) * floor.lineOpacity

    for (let x = 0; x < WIDTH; x++) {
      const vignetteMix = gaussian((x - vignette.centerX) / vignette.spreadX) * vignetteY
      const haloX = (x - halo.centerX) / halo.radiusX
      const arcDistance = (Math.hypot(haloX, haloY) - 1) * halo.radiusX
      const haloBrightness = haloFade * (halo.sideIntensity + (1 - halo.sideIntensity) * gaussian(haloX / halo.falloffRadiusRatio))
      const glowMix = haloBrightness * halo.glowOpacity * gaussian(arcDistance / halo.glowWidth)
      const coreMix = haloBrightness * halo.coreOpacity * gaussian(arcDistance / halo.coreWidth)
      const floorX = gaussian((x - floor.centerX) / floor.spreadX)
      const floorMix = floorBrightness * floorX * floor.glowOpacity
      const horizonMix = horizon * floorX
      for (let channel = 0; channel < 3; channel++) {
        let color = base[channel]
        color += (vignetteRgb[channel] - color) * vignetteMix
        color += (haloGlow[channel] - color) * glowMix
        color += (haloCore[channel] - color) * coreMix
        color += (floorGlow[channel] - color) * floorMix
        color += (floorLine[channel] - color) * horizonMix
        pixels[offset++] = Math.round(color)
      }
    }
  }
  return pixels
}

export function contactShadow(frame, { color, opacity, widthRatio, spreadY, offsetY }) {
  const pixels = Buffer.alloc(WIDTH * HEIGHT * 4)
  const [red, green, blue] = rgb(color)
  const centerX = frame.left + (frame.footprint.left + frame.footprint.right) / 2
  const spreadX = (frame.footprint.right - frame.footprint.left + 1) * widthRatio
  const centerY = frame.top + frame.height + offsetY
  const firstY = Math.max(0, Math.floor(centerY - spreadY * 4))
  const lastY = Math.min(HEIGHT - 1, Math.ceil(centerY + spreadY * 4))
  for (let y = firstY; y <= lastY; y++) {
    for (let x = 0; x < WIDTH; x++) {
      const alpha = opacity * gaussian((y - centerY) / spreadY) * gaussian((x - centerX) / spreadX)
      const offset = (y * WIDTH + x) * 4
      pixels[offset] = red
      pixels[offset + 1] = green
      pixels[offset + 2] = blue
      pixels[offset + 3] = Math.round(alpha * 255)
    }
  }
  return { input: pixels, raw: rgba, left: 0, top: 0 }
}

export async function floorReflection(bottle, frame, { opacity, sourceFraction, verticalScale, blur, fadePower }) {
  const { width, height, left, top } = frame
  const sourceHeight = Math.max(1, Math.round(height * sourceFraction))
  const reflectionHeight = Math.max(1, Math.round(sourceHeight * verticalScale))
  const baseY = top + height
  const visibleHeight = Math.min(reflectionHeight, HEIGHT - baseY)
  const bottom = await sharp(bottle, { raw: { width, height, channels: 4 } })
    .extract({ left: 0, top: height - sourceHeight, width, height: sourceHeight })
    .raw().toBuffer()
  const reflection = sharp(bottom, { raw: { width, height: sourceHeight, channels: 4 } })
    .flip().resize(width, reflectionHeight, { fit: 'fill' })
  if (blur) reflection.blur(blur)
  const pixels = await reflection.raw().toBuffer()

  for (let y = 0; y < visibleHeight; y++) {
    const fade = visibleHeight === 1 ? 1 : (1 - y / (visibleHeight - 1)) ** fadePower
    for (let offset = y * width * 4 + 3; offset < (y + 1) * width * 4; offset += 4) {
      pixels[offset] = Math.round(pixels[offset] * opacity * fade)
    }
  }
  return { input: pixels.subarray(0, visibleHeight * width * 4), raw: { width, height: visibleHeight, channels: 4 }, left, top: baseY }
}
