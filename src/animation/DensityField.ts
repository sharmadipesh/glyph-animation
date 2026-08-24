import { clamp01 } from '../core/math'
import type { CurveHit, SCurve, WarpParams } from './ShapeField'
import { warpPoint } from './ShapeField'

/**
 * Hierarchy derived from the S centreline.
 *
 * The earlier model pulled glyphs onto a zero-isoline, which piled unrelated
 * lattice rows onto the same contour and produced a solid white band. This one
 * never collapses: the lateral offset is remapped by a strictly monotonic
 * function, so neighbouring glyphs keep their order and their separation, and
 * the form is carried by moderate compression plus scale, brightness and
 * alignment instead.
 *
 *   d' = d * (1 - compress * exp(-d^2 / sigma^2))
 *
 * At the centreline the spacing factor is (1 - compress) — with compress = 0.42
 * that is 58% of baseline, i.e. a 1.7x density lift, not a collapse. The
 * derivative never reaches zero, so no two distinct offsets can ever map to the
 * same place.
 */
export interface DensityParams {
  /** Peak lateral compression at the centreline, 0..1 (must stay below 1). */
  compress: number
  /** Width of the compression influence, world units. Wide and smooth. */
  sigma: number
  /** Half-width of the hero band, world units. */
  band: number
  /** Master formation amount, 0..1. */
  formation: number
}

export interface DensitySample {
  /** Signed lateral offset before compression. */
  d: number
  /** Signed lateral offset after compression. */
  d2: number
  /** Arclength position along the S, 0..1. */
  s: number
  /** Displaced world position. */
  px: number
  py: number
  /** Curve tangent at the closest point. */
  tx: number
  ty: number
  /** 0..1 membership of the hero band. */
  hero: number
}

export function createDensitySample(): DensitySample {
  return { d: 0, d2: 0, s: 0, px: 0, py: 0, tx: 0, ty: 1, hero: 0 }
}

const hit: CurveHit = { d: 0, s: 0, tx: 0, ty: 1, nx: -1, ny: 0 }
const warped = { x: 0, y: 0 }

/** Monotonic lateral remap. Ordering-preserving by construction. */
export function compressLateral(d: number, dp: DensityParams): number {
  const k = dp.compress * dp.formation
  const g = Math.exp(-(d * d) / (dp.sigma * dp.sigma))
  return d * (1 - k * g)
}

/**
 * Taper the influence at the open terminals so the S ends cleanly instead of
 * growing a rounded cap of hero glyphs past each end.
 */
export function endTaper(s: number): number {
  const a = clamp01(s / 0.05)
  const b = clamp01((1 - s) / 0.05)
  return Math.min(a * a * (3 - 2 * a), b * b * (3 - 2 * b)) * 0.85 + 0.15
}

export function sampleDensity(
  x: number,
  y: number,
  curve: SCurve,
  wp: WarpParams,
  dp: DensityParams,
  out: DensitySample,
): void {
  warpPoint(x, y, wp, warped)
  curve.nearest(warped.x, warped.y, hit)

  const d2 = compressLateral(hit.d, dp)
  out.d = hit.d
  out.d2 = d2
  out.s = hit.s
  out.tx = hit.tx
  out.ty = hit.ty
  // Pure lateral move: longitudinal ordering is untouched.
  out.px = warped.x + hit.nx * (d2 - hit.d)
  out.py = warped.y + hit.ny * (d2 - hit.d)

  const hb = d2 / Math.max(dp.band, 1e-4)
  out.hero = Math.exp(-hb * hb) * dp.formation * endTaper(hit.s)
}

/** Local density multiplier from the remap's derivative. Debug only. */
export function densityAt(d: number, dp: DensityParams): number {
  const k = dp.compress * dp.formation
  const s2 = dp.sigma * dp.sigma
  const g = Math.exp(-(d * d) / s2)
  const deriv = 1 - k * g * (1 - (2 * d * d) / s2)
  return clamp01((1 / Math.max(Math.abs(deriv), 0.05) - 1) / 2)
}
