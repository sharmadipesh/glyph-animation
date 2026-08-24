import * as THREE from 'three'
import type { GlyphDefinition } from '../glyph/GlyphDefinition'
import { glyphKey } from '../glyph/GlyphDefinition'
import { binarize, signedDistanceField } from '../glyph/DistanceTransform'
import { maskToCanvas, rasterizeGlyph, type RasterMask } from '../glyph/GlyphRasterizer'

/**
 * The small repeated glyph, as a signed distance field.
 *
 * The letterform itself is no longer defined here — GlyphRasterizer draws
 * whichever grapheme and font face the GlyphDefinition names. This module only
 * turns that alpha mask into an SDF, which is what keeps one modest texture
 * crisp from a 6px background mote to a 200px hero glyph.
 *
 * `aspect` is now per-glyph rather than a constant: an I and a W have very
 * different proportions, and forcing both through one ratio squeezes the
 * letterform.
 */

const RASTER_INK = 420 // ink target for the raster pass, pixels
const TEX_LONG = 256 // longest side of the finished texture
const SPREAD_FRACTION = 0.06 // distance range encoded, as a fraction of the long side

export interface GlyphAtlas {
  texture: THREE.DataTexture
  /** width / height of the padded quad — feeds uGlyphAspect. */
  aspect: number
  key: string
  preview: HTMLCanvasElement
  /** The alpha mask the SDF was built from, for the debug preview. */
  mask: RasterMask
}

/** Nearest-neighbour resample of a float field. Distance fields resample cleanly. */
function resample(
  src: Float32Array,
  sw: number,
  sh: number,
  dw: number,
  dh: number,
): Float32Array {
  const out = new Float32Array(dw * dh)
  const sx = sw / dw
  const sy = sh / dh
  for (let y = 0; y < dh; y++) {
    const y0 = Math.min(sh - 1, Math.floor((y + 0.5) * sy))
    for (let x = 0; x < dw; x++) {
      const x0 = Math.min(sw - 1, Math.floor((x + 0.5) * sx))
      out[y * dw + x] = src[y0 * sw + x0]
    }
  }
  return out
}

/**
 * Build the SDF texture for a glyph definition.
 *
 * `dilate` is an optional uniform thickening of the mask before the distance
 * transform, exposed as an SDF weight control. It is no longer the S spine's
 * stroke width — it only nudges apparent weight.
 */
export function buildGlyphAtlas(def: GlyphDefinition, dilate = 0): GlyphAtlas {
  const mask = rasterizeGlyph(def, RASTER_INK)

  // Signed distance in raster pixels, positive inside the glyph.
  const signed = signedDistanceField(binarize(mask.alpha), mask.width, mask.height)

  // Fit the longest side to TEX_LONG, preserving the mask's aspect.
  const long = Math.max(mask.width, mask.height)
  const texW = Math.max(8, Math.round((mask.width / long) * TEX_LONG))
  const texH = Math.max(8, Math.round((mask.height / long) * TEX_LONG))
  const scaled = resample(signed, mask.width, mask.height, texW, texH)

  const spread = Math.max(6, SPREAD_FRACTION * long)
  const dilatePx = dilate * spread

  // Rows are written bottom-up: the raster is y-down but the sampling UV's v
  // axis runs up, and a vertically mirrored glyph is a different letterform
  // that still reads as "a glyph" at field size.
  const data = new Uint8Array(texW * texH)
  for (let y = 0; y < texH; y++) {
    const dst = (texH - 1 - y) * texW
    for (let x = 0; x < texW; x++) {
      const norm = (scaled[y * texW + x] + dilatePx) / spread / 2 + 0.5
      data[dst + x] = Math.max(0, Math.min(255, Math.round(norm * 255)))
    }
  }

  const texture = new THREE.DataTexture(data, texW, texH, THREE.RedFormat, THREE.UnsignedByteType)
  texture.magFilter = THREE.LinearFilter
  texture.minFilter = THREE.LinearMipmapLinearFilter
  texture.generateMipmaps = true
  texture.wrapS = THREE.ClampToEdgeWrapping
  texture.wrapT = THREE.ClampToEdgeWrapping
  texture.needsUpdate = true

  return {
    texture,
    aspect: mask.width / mask.height,
    key: `${glyphKey(def)}|${dilate}`,
    preview: maskToCanvas(mask),
    mask,
  }
}

/**
 * Small LRU-ish cache keyed by the whole definition (plus dilation), so
 * flipping back to a previous character is instant. Evicted textures are
 * disposed — a swapped-out DataTexture that is never disposed leaks GPU memory,
 * and users change fonts repeatedly.
 */
export class GlyphAtlasCache {
  private entries = new Map<string, GlyphAtlas>()
  private limit: number

  constructor(limit = 6) {
    this.limit = limit
  }

  get(def: GlyphDefinition, dilate = 0): GlyphAtlas {
    const key = `${glyphKey(def)}|${dilate}`
    const hit = this.entries.get(key)
    if (hit) {
      // Refresh recency.
      this.entries.delete(key)
      this.entries.set(key, hit)
      return hit
    }
    const atlas = buildGlyphAtlas(def, dilate)
    this.entries.set(key, atlas)
    while (this.entries.size > this.limit) {
      const oldestKey = this.entries.keys().next().value
      if (oldestKey === undefined) break
      const oldest = this.entries.get(oldestKey)
      this.entries.delete(oldestKey)
      oldest?.texture.dispose()
    }
    return atlas
  }

  dispose(): void {
    for (const a of this.entries.values()) a.texture.dispose()
    this.entries.clear()
  }
}
