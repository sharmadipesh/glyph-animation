/**
 * Exact euclidean distance transform (Felzenszwalb & Huttenlocher).
 *
 * Shared by the small-glyph SDF atlas and the macro-character sampler: the
 * atlas needs it for crisp edges at any scale, and the sampler needs it to know
 * how thick a stroke is at each target so thin strokes get smaller glyphs.
 */

const INF = 1e20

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

/** Squared distance to the nearest set (or unset, when `inside`) pixel. */
export function edt2d(binary: Uint8Array, w: number, h: number, inside: boolean): Float64Array {
  const grid = new Float64Array(w * h)
  for (let i = 0; i < grid.length; i++) {
    const on = binary[i] > 127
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

/** Signed distance in pixels, positive inside the ink. */
export function signedDistanceField(binary: Uint8Array, w: number, h: number): Float32Array {
  const outside = edt2d(binary, w, h, false)
  const insideD = edt2d(binary, w, h, true)
  const sd = new Float32Array(w * h)
  for (let i = 0; i < sd.length; i++) sd[i] = Math.sqrt(insideD[i]) - Math.sqrt(outside[i])
  return sd
}

/** Threshold an alpha mask to a binary one. */
export function binarize(alpha: Uint8Array, threshold = 127): Uint8Array {
  const out = new Uint8Array(alpha.length)
  for (let i = 0; i < alpha.length; i++) out[i] = alpha[i] > threshold ? 255 : 0
  return out
}
