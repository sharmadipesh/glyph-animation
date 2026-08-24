import type { GlyphDefinition } from './GlyphDefinition'
import { cssFont } from './GlyphDefinition'

/**
 * Generic grapheme rasterisation.
 *
 * Replaces the old hand-drawn S spine. The glyph is measured with
 * `measureText`'s actual bounding box, cropped to its real ink, and padded
 * equally on all four sides — equal padding is what keeps the proportions
 * honest, because ink then occupies inkW/(inkW+2p) of the quad width and
 * inkH/(inkH+2p) of its height, and the ratio of those two is exactly
 * inkW/inkH. Narrow glyphs (I, i, !) and wide ones (W, M, &) come out
 * un-squeezed without any per-character special casing.
 */

export interface RasterMask {
  /** Alpha coverage, 0..255, row-major, y down. */
  alpha: Uint8Array
  width: number
  height: number
  /** width / height of the padded quad. Drives `uGlyphAspect`. */
  aspect: number
  /** Ink bounds inside the mask, in pixels. */
  inkX: number
  inkY: number
  inkWidth: number
  inkHeight: number
  /** Padding applied on each side, pixels. */
  padding: number
}

export class RasterError extends Error {}

/** Padding as a fraction of the glyph's longest ink side. */
const PAD_FRACTION = 0.14

function makeCanvas(w: number, h: number): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } {
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.ceil(w))
  canvas.height = Math.max(1, Math.ceil(h))
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) throw new RasterError('2D canvas context unavailable')
  return { canvas, ctx }
}

interface InkMetrics {
  left: number
  right: number
  ascent: number
  descent: number
  width: number
  height: number
}

/**
 * Ink extents at a given pixel size. Falls back to font metrics when the
 * `actualBoundingBox*` fields are missing or degenerate.
 */
function measureInk(ctx: CanvasRenderingContext2D, def: GlyphDefinition, px: number): InkMetrics {
  ctx.font = cssFont(def, px)
  ctx.textBaseline = 'alphabetic'
  ctx.textAlign = 'left'
  const m = ctx.measureText(def.grapheme)

  const left = m.actualBoundingBoxLeft ?? 0
  const right = m.actualBoundingBoxRight ?? m.width
  const ascent = m.actualBoundingBoxAscent ?? px * 0.8
  const descent = m.actualBoundingBoxDescent ?? px * 0.2

  let width = left + right
  let height = ascent + descent
  if (!Number.isFinite(width) || width <= 0) width = m.width
  if (!Number.isFinite(height) || height <= 0) height = px

  return { left, right, ascent, descent, width, height }
}

/**
 * Rasterise the grapheme so its longest ink side is about `targetInk` pixels.
 * Two passes: measure at a reference size, then re-measure at the derived size
 * so hinting or synthetic obliquing cannot shift the crop.
 */
export function rasterizeGlyph(def: GlyphDefinition, targetInk: number): RasterMask {
  const probe = makeCanvas(8, 8)
  const REF = 200
  const refInk = measureInk(probe.ctx, def, REF)
  if (refInk.width <= 0.01 || refInk.height <= 0.01) {
    throw new RasterError(`"${def.grapheme}" has no visible outline in this font`)
  }

  const scale = targetInk / Math.max(refInk.width, refInk.height)
  const px = Math.max(8, REF * scale)

  const ink = measureInk(probe.ctx, def, px)
  const pad = Math.max(4, Math.round(PAD_FRACTION * Math.max(ink.width, ink.height)))

  const w = Math.ceil(ink.width) + pad * 2
  const h = Math.ceil(ink.height) + pad * 2
  const { ctx } = makeCanvas(w, h)

  ctx.clearRect(0, 0, w, h)
  ctx.font = cssFont(def, px)
  ctx.textBaseline = 'alphabetic'
  ctx.textAlign = 'left'
  ctx.fillStyle = '#fff'
  // actualBoundingBoxLeft is positive to the *left* of the origin, so shifting
  // right by it puts the ink's left edge exactly at `pad`.
  ctx.fillText(def.grapheme, pad + ink.left, pad + ink.ascent)

  const img = ctx.getImageData(0, 0, w, h).data
  const alpha = new Uint8Array(w * h)
  let any = false
  for (let i = 0; i < alpha.length; i++) {
    const a = img[i * 4 + 3]
    alpha[i] = a
    if (a > 8) any = true
  }
  if (!any) {
    throw new RasterError(`"${def.grapheme}" rendered no pixels in this font`)
  }

  return {
    alpha,
    width: w,
    height: h,
    aspect: w / h,
    inkX: pad,
    inkY: pad,
    inkWidth: Math.ceil(ink.width),
    inkHeight: Math.ceil(ink.height),
    padding: pad,
  }
}

/**
 * Does the font actually contain this grapheme?
 *
 * Compares the rendering against U+10FFFF, which is permanently unassigned and
 * therefore always draws the font's .notdef box. Identical bitmaps mean we are
 * looking at tofu, not at the requested character.
 */
export function hasGlyph(def: GlyphDefinition): boolean {
  const SIZE = 48
  try {
    const a = renderProbe(def.grapheme, def, SIZE)
    const b = renderProbe('\u{10FFFF}', def, SIZE)
    if (!a.any) return false
    if (a.data.length !== b.data.length) return true
    let diff = 0
    for (let i = 0; i < a.data.length; i++) if (a.data[i] !== b.data[i]) diff++
    return diff > a.data.length * 0.01
  } catch {
    return false
  }
}

function renderProbe(
  text: string,
  def: GlyphDefinition,
  px: number,
): { data: Uint8Array; any: boolean } {
  const w = px * 2
  const h = px * 2
  const { ctx } = makeCanvas(w, h)
  ctx.clearRect(0, 0, w, h)
  ctx.font = cssFont(def, px)
  ctx.textBaseline = 'middle'
  ctx.textAlign = 'center'
  ctx.fillStyle = '#fff'
  ctx.fillText(text, w / 2, h / 2)
  const img = ctx.getImageData(0, 0, w, h).data
  const data = new Uint8Array(w * h)
  let any = false
  for (let i = 0; i < data.length; i++) {
    data[i] = img[i * 4 + 3] > 127 ? 1 : 0
    if (data[i]) any = true
  }
  return { data, any }
}

/** Draw a mask into a canvas for the debug previews. */
export function maskToCanvas(mask: RasterMask, colour = '#f2f2f2'): HTMLCanvasElement {
  const { canvas, ctx } = makeCanvas(mask.width, mask.height)
  const img = ctx.createImageData(mask.width, mask.height)
  const [r, g, b] = [
    parseInt(colour.slice(1, 3), 16),
    parseInt(colour.slice(3, 5), 16),
    parseInt(colour.slice(5, 7), 16),
  ]
  for (let i = 0; i < mask.width * mask.height; i++) {
    const o = i * 4
    img.data[o] = r
    img.data[o + 1] = g
    img.data[o + 2] = b
    img.data[o + 3] = mask.alpha[i]
  }
  ctx.putImageData(img, 0, 0)
  return canvas
}
