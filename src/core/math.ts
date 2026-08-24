export const TAU = Math.PI * 2
export const HALF_PI = Math.PI / 2

export const clamp = (v: number, lo: number, hi: number): number =>
  v < lo ? lo : v > hi ? hi : v

export const clamp01 = (v: number): number => clamp(v, 0, 1)

export const lerp = (a: number, b: number, t: number): number => a + (b - a) * t

/** GLSL smoothstep, including the inverted-edge case used for "inside" tests. */
export function smoothstep(edge0: number, edge1: number, x: number): number {
  if (edge0 === edge1) return x < edge0 ? 0 : 1
  const t = clamp01((x - edge0) / (edge1 - edge0))
  return t * t * (3 - 2 * t)
}

/** Normalised 0..1 progress across [a,b], clamped. */
export const span = (t: number, a: number, b: number): number =>
  clamp01((t - a) / (b - a))

export const easeInOut = (t: number): number =>
  t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2

export const easeOut = (t: number): number => 1 - Math.pow(1 - t, 3)

export const easeIn = (t: number): number => t * t * t

/** Ramp from a->b over [t0,t1] with a cubic ease. */
export function ramp(t: number, t0: number, t1: number, a: number, b: number): number {
  return lerp(a, b, easeInOut(span(t, t0, t1)))
}

/** Triangular pulse: 0 at t0 and t2, `peak` at t1. */
export function pulse(t: number, t0: number, t1: number, t2: number, peak: number): number {
  if (t <= t0 || t >= t2) return 0
  return t < t1
    ? peak * easeOut(span(t, t0, t1))
    : peak * (1 - easeInOut(span(t, t1, t2)))
}
