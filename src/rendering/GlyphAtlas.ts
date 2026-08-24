import * as THREE from 'three'

/**
 * The single glyph the whole piece is built from.
 *
 * It is drawn procedurally — no font dependency, no character set — as a spine
 * stroked with round caps, which is what gives the reference glyph its uniform
 * thick stroke and rounded terminals. The rasterised shape is then converted to
 * a signed distance field so one 256px texture renders crisply at every scale
 * the animation uses, from a 3px background mote to a 300px hero glyph.
 */

/**
 * The texture is deliberately NOT square: its aspect matches the glyph box so
 * the instanced quad can use the same ratio. A square atlas on a 0.70 quad
 * squeezes the letterform to 0.49 and it stops reading as an S.
 */
const BOX_ASPECT = 0.74 // glyph box width / height
const FILL = 0.80 // fraction of the texture the glyph box occupies

const RASTER_H = 512
// Same FILL padding fraction on both axes => texture aspect == BOX_ASPECT.
const RASTER_W = Math.round((RASTER_H * BOX_ASPECT) / 2) * 2
const TEX_H = 256
const TEX_W = RASTER_W / 2
const SPREAD = 26 // distance range encoded, in RASTER pixels

export const GLYPH_ASPECT = TEX_W / TEX_H

/**
 * The S spine, in a 0..1 box (y down, canvas convention), mapped into the
 * glyph box. Emitted in device pixels rather than drawn under a scaled
 * transform, so the round caps stay circular instead of elliptical.
 *
 * The control points span the full box in both axes. The centreline is inset by
 * half a stroke width so the *stroked* result fills the box exactly — author
 * the spine inside a narrower range and the finished letter comes out far
 * narrower than intended, at which point it reads as a curl rather than an S.
 */
function traceSpine(
  ctx: CanvasRenderingContext2D,
  ox: number,
  oy: number,
  w: number,
  h: number,
): void {
  const X = (v: number) => ox + v * w
  const Y = (v: number) => oy + v * h
  ctx.beginPath()
  ctx.moveTo(X(0.90), Y(0.30))
  ctx.bezierCurveTo(X(0.90), Y(0.155), X(0.72), Y(0.09), X(0.5), Y(0.09))
  ctx.bezierCurveTo(X(0.275), Y(0.09), X(0.10), Y(0.165), X(0.10), Y(0.305))
  ctx.bezierCurveTo(X(0.10), Y(0.44), X(0.28), Y(0.472), X(0.5), Y(0.5))
  ctx.bezierCurveTo(X(0.72), Y(0.528), X(0.90), Y(0.565), X(0.90), Y(0.70))
  ctx.bezierCurveTo(X(0.90), Y(0.842), X(0.725), Y(0.91), X(0.5), Y(0.91))
  ctx.bezierCurveTo(X(0.275), Y(0.91), X(0.10), Y(0.845), X(0.10), Y(0.705))
}

function rasterise(strokeWidth: number): Float32Array {
  const canvas = document.createElement('canvas')
  canvas.width = RASTER_W
  canvas.height = RASTER_H
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) throw new Error('2D context unavailable \u2014 cannot build the glyph atlas')

  ctx.fillStyle = '#000'
  ctx.fillRect(0, 0, RASTER_W, RASTER_H)

  // Uniform padding on every side so the distance field never clips at the border.
  const boxH = RASTER_H * FILL
  const boxW = boxH * BOX_ASPECT
  const stroke = strokeWidth * boxW

  // Inset the centreline box by half a stroke so the stroked glyph lands
  // exactly inside boxW x boxH.
  const spineW = boxW - stroke
  const spineH = boxH - stroke
  const ox = (RASTER_W - spineW) / 2
  const oy = (RASTER_H - spineH) / 2

  ctx.strokeStyle = '#fff'
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'
  ctx.lineWidth = stroke
  traceSpine(ctx, ox, oy, spineW, spineH)
  ctx.stroke()

  const img = ctx.getImageData(0, 0, RASTER_W, RASTER_H).data
  const mask = new Float32Array(RASTER_W * RASTER_H)
  for (let i = 0; i < mask.length; i++) mask[i] = img[i * 4] > 127 ? 1 : 0
  return mask
}

const INF = 1e20

/** Felzenszwalb & Huttenlocher exact euclidean distance transform, 1D pass. */
function edt1d(f: Float64Array, d: Float64Array, v: Int32Array, z: Float64Array, n: number): void {
  v[0] = 0
  z[0] = -INF
  z[1] = INF
  let k = 0
  for (let q = 1; q < n; q++) {
    let s = (f[q] + q * q - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k])
    while (s <= z[k]) {
      k--
      s = (f[q] + q * q - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k])
    }
    k++
    v[k] = q
    z[k] = s
    z[k + 1] = INF
  }
  k = 0
  for (let q = 0; q < n; q++) {
    while (z[k + 1] < q) k++
    d[q] = (q - v[k]) * (q - v[k]) + f[v[k]]
  }
}

function edt2d(binary: Float32Array, w: number, h: number, inside: boolean): Float64Array {
  const grid = new Float64Array(w * h)
  for (let i = 0; i < grid.length; i++) {
    const on = binary[i] > 0.5
    grid[i] = (inside ? !on : on) ? 0 : INF
  }
  const n = Math.max(w, h)
  const f = new Float64Array(n)
  const d = new Float64Array(n)
  const v = new Int32Array(n)
  const z = new Float64Array(n + 1)

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) f[x] = grid[y * w + x]
    edt1d(f, d, v, z, w)
    for (let x = 0; x < w; x++) grid[y * w + x] = d[x]
  }
  for (let x = 0; x < w; x++) {
    for (let y = 0; y < h; y++) f[y] = grid[y * w + x]
    edt1d(f, d, v, z, h)
    for (let y = 0; y < h; y++) grid[y * w + x] = d[y]
  }
  return grid
}

export interface GlyphAtlas {
  texture: THREE.DataTexture
  aspect: number
  /** Preview canvas for the debug panel. */
  preview: HTMLCanvasElement
}

let cached: GlyphAtlas | null = null
let cachedWeight = -1

/**
 * Build (or reuse) the glyph SDF. `strokeWeight` is the stroke thickness as a
 * fraction of glyph width; the reference glyph sits around 0.19.
 */
export function buildGlyphAtlas(strokeWeight = 0.19): GlyphAtlas {
  if (cached && cachedWeight === strokeWeight) return cached

  const mask = rasterise(strokeWeight)
  const outside = edt2d(mask, RASTER_W, RASTER_H, false)
  const insideD = edt2d(mask, RASTER_W, RASTER_H, true)

  // Signed distance in raster pixels, positive inside the glyph.
  const signed = new Float32Array(RASTER_W * RASTER_H)
  for (let i = 0; i < signed.length; i++) {
    signed[i] = Math.sqrt(insideD[i]) - Math.sqrt(outside[i])
  }

  // Box-downsample the distances (distance fields downsample cleanly) and
  // encode to 0..255 with 0.5 at the edge.
  //
  // Rows are written bottom-up. The glyph is rasterised in canvas convention
  // (y down) but sampled with a UV whose v axis runs up, and an S mirrored
  // about the horizontal axis is a backwards S — it still looks like "a glyph"
  // at field size, which is exactly why this is worth being explicit about.
  const step = RASTER_H / TEX_H
  const data = new Uint8Array(TEX_W * TEX_H)
  for (let y = 0; y < TEX_H; y++) {
    const dstRow = (TEX_H - 1 - y) * TEX_W
    for (let x = 0; x < TEX_W; x++) {
      let sum = 0
      for (let sy = 0; sy < step; sy++) {
        const row = (y * step + sy) * RASTER_W
        for (let sx = 0; sx < step; sx++) sum += signed[row + x * step + sx]
      }
      const avg = sum / (step * step)
      const norm = avg / SPREAD / 2 + 0.5
      data[dstRow + x] = Math.max(0, Math.min(255, Math.round(norm * 255)))
    }
  }

  const texture = new THREE.DataTexture(data, TEX_W, TEX_H, THREE.RedFormat, THREE.UnsignedByteType)
  texture.magFilter = THREE.LinearFilter
  texture.minFilter = THREE.LinearMipmapLinearFilter
  texture.generateMipmaps = true
  texture.wrapS = THREE.ClampToEdgeWrapping
  texture.wrapT = THREE.ClampToEdgeWrapping
  texture.needsUpdate = true

  const preview = document.createElement('canvas')
  preview.width = TEX_W
  preview.height = TEX_H
  const pctx = preview.getContext('2d')
  if (pctx) {
    const id = pctx.createImageData(TEX_W, TEX_H)
    for (let y = 0; y < TEX_H; y++) {
      const src = (TEX_H - 1 - y) * TEX_W
      for (let x = 0; x < TEX_W; x++) {
        const o = (y * TEX_W + x) * 4
        id.data[o] = 234
        id.data[o + 1] = 234
        id.data[o + 2] = 234
        id.data[o + 3] = data[src + x] > 127 ? 255 : 0
      }
    }
    pctx.putImageData(id, 0, 0)
  }

  cached = { texture, aspect: GLYPH_ASPECT, preview }
  cachedWeight = strokeWeight
  return cached
}
