import * as THREE from 'three'
import { snoise2 } from '../core/noise'

/**
 * The macro form: an OPEN capital-S centreline.
 *
 * This replaces the earlier closed implicit-contour model. A closed signed
 * distance field can only ever produce rings, lobes and figure eights — it has
 * no way to express a letter with open terminals and a diagonal waist. So the
 * form is defined as an explicit polyline instead:
 *
 *   Catmull-Rom control points  ->  sampled centreline (world space)
 *   -> nearest point / tangent / signed lateral offset
 *   -> lateral compression (never collapse)
 *
 * The polyline is rebuilt on the CPU every frame in WORLD space, with the
 * composition transform and the breathing wobble already baked in. The shader
 * therefore does no shape transform at all: it just walks the samples. That
 * keeps GPU work to one nearest-segment search and makes this class an exact
 * twin of what the GPU sees, which the debug overlays rely on.
 */

/** Centreline control points for a capital S, y up, roughly x +-0.47, y +-1. */
const S_CONTROL: ReadonlyArray<readonly [number, number]> = [
  [0.46, 0.56], // top-right terminal
  [0.40, 0.82],
  [0.18, 0.97],
  [-0.06, 0.99], // over the top
  [-0.30, 0.93],
  [-0.46, 0.72],
  [-0.42, 0.46], // down the upper-left
  [-0.18, 0.26],
  [0.10, 0.06], // diagonal waist through the centre
  [0.34, -0.14],
  [0.46, -0.40],
  [0.42, -0.70], // down the lower-right
  [0.20, -0.92],
  [-0.06, -0.99], // around the bottom
  [-0.30, -0.94],
  [-0.46, -0.74], // bottom-left terminal
]

/** Number of sampled points. Kept modest: the shader walks all of them. */
export const CURVE_SAMPLES = 64

export interface SCurveParams {
  centerX: number
  centerY: number
  scale: number
  stretchX: number
  stretchY: number
  rot: number
  /** Amplitude of the perpendicular breathing wobble, world units. */
  wobble: number
  /** Phase of the wobble. */
  phase: number
}

function catmullRom(
  p0: readonly [number, number],
  p1: readonly [number, number],
  p2: readonly [number, number],
  p3: readonly [number, number],
  t: number,
  out: { x: number; y: number },
): void {
  const t2 = t * t
  const t3 = t2 * t
  out.x =
    0.5 *
    (2 * p1[0] +
      (-p0[0] + p2[0]) * t +
      (2 * p0[0] - 5 * p1[0] + 4 * p2[0] - p3[0]) * t2 +
      (-p0[0] + 3 * p1[0] - 3 * p2[0] + p3[0]) * t3)
  out.y =
    0.5 *
    (2 * p1[1] +
      (-p0[1] + p2[1]) * t +
      (2 * p0[1] - 5 * p1[1] + 4 * p2[1] - p3[1]) * t2 +
      (-p0[1] + 3 * p1[1] - 3 * p2[1] + p3[1]) * t3)
}

export interface CurveHit {
  /** Signed lateral offset from the centreline, world units. */
  d: number
  /** Normalised arclength position of the closest point, 0..1. */
  s: number
  /** Unit tangent at the closest point. */
  tx: number
  ty: number
  /** Unit normal (left of the tangent). */
  nx: number
  ny: number
}

const tmpPt = { x: 0, y: 0 }

export class SCurve {
  /** Interleaved world-space samples: px, py, tx, ty. */
  readonly data: Float32Array
  readonly texture: THREE.DataTexture

  constructor() {
    this.data = new Float32Array(CURVE_SAMPLES * 4)
    this.texture = new THREE.DataTexture(
      this.data,
      CURVE_SAMPLES,
      1,
      THREE.RGBAFormat,
      THREE.FloatType,
    )
    this.texture.magFilter = THREE.NearestFilter
    this.texture.minFilter = THREE.NearestFilter
    this.texture.generateMipmaps = false
    this.texture.needsUpdate = true
  }

  /** Rebuild the world-space polyline for this frame. */
  update(p: SCurveParams): void {
    const n = S_CONTROL.length
    const segs = n - 1
    const cos = Math.cos(p.rot)
    const sin = Math.sin(p.rot)

    for (let i = 0; i < CURVE_SAMPLES; i++) {
      // Global parameter across the whole control polygon.
      const u = (i / (CURVE_SAMPLES - 1)) * segs
      const seg = Math.min(Math.floor(u), segs - 1)
      const t = u - seg

      const p0 = S_CONTROL[Math.max(seg - 1, 0)]
      const p1 = S_CONTROL[seg]
      const p2 = S_CONTROL[Math.min(seg + 1, n - 1)]
      const p3 = S_CONTROL[Math.min(seg + 2, n - 1)]
      catmullRom(p0, p1, p2, p3, t, tmpPt)

      // Shape-space stretch, then rotate/scale/translate into world space.
      const sx = tmpPt.x * p.stretchX * p.scale
      const sy = tmpPt.y * p.stretchY * p.scale
      this.data[i * 4] = p.centerX + (cos * sx - sin * sy)
      this.data[i * 4 + 1] = p.centerY + (sin * sx + cos * sy)
    }

    // Breathing: displace each sample along its own normal. Applied after the
    // transform so the amplitude is in world units and stays readable at any
    // composition scale.
    if (p.wobble > 1e-6) {
      const base = new Float32Array(this.data)
      for (let i = 0; i < CURVE_SAMPLES; i++) {
        const i0 = Math.max(i - 1, 0)
        const i1 = Math.min(i + 1, CURVE_SAMPLES - 1)
        let tx = base[i1 * 4] - base[i0 * 4]
        let ty = base[i1 * 4 + 1] - base[i0 * 4 + 1]
        const len = Math.hypot(tx, ty) || 1
        tx /= len
        ty /= len
        const s = i / (CURVE_SAMPLES - 1)
        const w =
          Math.sin(s * 7.4 + p.phase * 0.9) * 0.6 + Math.sin(s * 3.1 - p.phase * 0.55) * 0.4
        // Fade the wobble out at the terminals so the ends stay clean.
        const taper = Math.sin(Math.PI * Math.min(Math.max(s, 0), 1))
        const off = w * p.wobble * taper
        this.data[i * 4] = base[i * 4] - ty * off
        this.data[i * 4 + 1] = base[i * 4 + 1] + tx * off
      }
    }

    // Tangents from final positions.
    for (let i = 0; i < CURVE_SAMPLES; i++) {
      const i0 = Math.max(i - 1, 0)
      const i1 = Math.min(i + 1, CURVE_SAMPLES - 1)
      const tx = this.data[i1 * 4] - this.data[i0 * 4]
      const ty = this.data[i1 * 4 + 1] - this.data[i0 * 4 + 1]
      const len = Math.hypot(tx, ty) || 1
      this.data[i * 4 + 2] = tx / len
      this.data[i * 4 + 3] = ty / len
    }

    this.texture.needsUpdate = true
  }

  /**
   * Nearest point on the polyline. Exact CPU twin of `nearestOnCurve` in
   * GlyphShader.ts — both walk the same samples and project onto segments.
   */
  nearest(x: number, y: number, out: CurveHit): void {
    let best = Infinity
    let bd = 0
    let bs = 0
    let btx = 0
    let bty = 1

    let ax = this.data[0]
    let ay = this.data[1]
    for (let i = 1; i < CURVE_SAMPLES; i++) {
      const bx = this.data[i * 4]
      const by = this.data[i * 4 + 1]
      const abx = bx - ax
      const aby = by - ay
      const l2 = Math.max(abx * abx + aby * aby, 1e-9)
      const h = Math.min(Math.max(((x - ax) * abx + (y - ay) * aby) / l2, 0), 1)
      const projx = ax + abx * h
      const projy = ay + aby * h
      const dx = x - projx
      const dy = y - projy
      const dist2 = dx * dx + dy * dy
      if (dist2 < best) {
        best = dist2
        const len = Math.sqrt(l2)
        const tx = abx / len
        const ty = aby / len
        btx = tx
        bty = ty
        bd = dx * -ty + dy * tx // signed offset along the normal
        bs = (i - 1 + h) / (CURVE_SAMPLES - 1)
      }
      ax = bx
      ay = by
    }

    out.d = bd
    out.s = bs
    out.tx = btx
    out.ty = bty
    out.nx = -bty
    out.ny = btx
  }
}

export interface WarpParams {
  amp: number
  scale: number
  time: number
  seed: number
}

/** Slow, coherent domain warp. Small amplitude — the baseline field must stay evenly spaced. */
export function warpPoint(
  x: number,
  y: number,
  p: WarpParams,
  out: { x: number; y: number },
): void {
  out.x = x + snoise2(x * p.scale + p.time, y * p.scale + p.seed) * p.amp
  out.y = y + snoise2(x * p.scale - p.time * 0.8, y * p.scale + p.seed + 31.7) * p.amp
}
