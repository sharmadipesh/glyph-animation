/**
 * 2D simplex noise — a literal port of the Ashima / webgl-noise implementation
 * that the vertex shader uses (see GlyphShader.ts).
 *
 * Keeping a CPU twin matters: the debug overlays (vector field, contour,
 * density) must visualise the field the GPU actually renders, not an
 * approximation of it. Any change here must be mirrored in the GLSL.
 */

const C_X = 0.211324865405187 // (3 - sqrt(3)) / 6
const C_Y = 0.366025403784439 // 0.5 * (sqrt(3) - 1)
const C_W = 0.024390243902439 // 1 / 41

const mod289 = (x: number): number => x - Math.floor(x * (1 / 289)) * 289
const permute = (x: number): number => mod289((x * 34 + 1) * x)

export function snoise2(x: number, y: number): number {
  // First corner
  let i0x = Math.floor(x + (x + y) * C_Y)
  let i0y = Math.floor(y + (x + y) * C_Y)
  const x0x = x - i0x + (i0x + i0y) * C_X
  const x0y = y - i0y + (i0x + i0y) * C_X

  // Other corners
  const i1x = x0x > x0y ? 1 : 0
  const i1y = x0x > x0y ? 0 : 1
  const x12x = x0x - i1x + C_X
  const x12y = x0y - i1y + C_X
  const x12z = x0x - 1 + 2 * C_X
  const x12w = x0y - 1 + 2 * C_X

  // Permutations
  i0x = mod289(i0x)
  i0y = mod289(i0y)
  const p0 = permute(permute(i0y) + i0x)
  const p1 = permute(permute(i0y + i1y) + i0x + i1x)
  const p2 = permute(permute(i0y + 1) + i0x + 1)

  let m0 = Math.max(0.5 - (x0x * x0x + x0y * x0y), 0)
  let m1 = Math.max(0.5 - (x12x * x12x + x12y * x12y), 0)
  let m2 = Math.max(0.5 - (x12z * x12z + x12w * x12w), 0)
  m0 *= m0; m0 *= m0
  m1 *= m1; m1 *= m1
  m2 *= m2; m2 *= m2

  // Gradients
  const xa = 2 * (p0 * C_W - Math.floor(p0 * C_W)) - 1
  const xb = 2 * (p1 * C_W - Math.floor(p1 * C_W)) - 1
  const xc = 2 * (p2 * C_W - Math.floor(p2 * C_W)) - 1
  const ha = Math.abs(xa) - 0.5
  const hb = Math.abs(xb) - 0.5
  const hc = Math.abs(xc) - 0.5
  const oxa = Math.floor(xa + 0.5)
  const oxb = Math.floor(xb + 0.5)
  const oxc = Math.floor(xc + 0.5)
  const a0a = xa - oxa
  const a0b = xb - oxb
  const a0c = xc - oxc

  m0 *= 1.79284291400159 - 0.85373472095314 * (a0a * a0a + ha * ha)
  m1 *= 1.79284291400159 - 0.85373472095314 * (a0b * a0b + hb * hb)
  m2 *= 1.79284291400159 - 0.85373472095314 * (a0c * a0c + hc * hc)

  const g0 = a0a * x0x + ha * x0y
  const g1 = a0b * x12x + hb * x12y
  const g2 = a0c * x12z + hc * x12w

  return 130 * (m0 * g0 + m1 * g1 + m2 * g2)
}

/** Curl of a scalar noise potential — divergence-free, so it swirls without sinks. */
export function curlNoise2(x: number, y: number, out: { x: number; y: number }): void {
  const e = 0.08
  const n1 = snoise2(x, y + e)
  const n2 = snoise2(x, y - e)
  const n3 = snoise2(x + e, y)
  const n4 = snoise2(x - e, y)
  out.x = (n1 - n2) / (2 * e)
  out.y = -(n3 - n4) / (2 * e)
}
