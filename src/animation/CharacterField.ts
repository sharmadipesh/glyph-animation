import type { Rect } from '../composition/Composition'
import { binarize, signedDistanceField } from '../glyph/DistanceTransform'
import type { GlyphDefinition } from '../glyph/GlyphDefinition'
import { glyphHash } from '../glyph/GlyphDefinition'
import { rasterizeGlyph } from '../glyph/GlyphRasterizer'
import { clamp, HALF_PI } from '../core/math'
import { hashSeed, makeRng } from '../core/rng'

/**
 * The macro character.
 *
 * Replaces the hand-authored capital-S centreline. Rather than trying to define
 * a curve per character, the target positions are sampled straight out of the
 * font's own rasterised glyph, so any grapheme the face contains works and its
 * counters, terminals and disconnected parts come along for free — the hole in
 * an A is simply an area with no ink, so no sample lands there.
 *
 * Sampling is a deterministic jittered grid over the ink, not a scatter: cell
 * size sets the target spacing, jitter stays inside the cell, so no two targets
 * can collide and the letter fills with evenly separated lanes rather than a
 * pile on the outline.
 */

export interface CharacterTarget {
  x: number
  y: number
  /** Stroke direction expressed as a glyph angle (0 = upright), radians. */
  angle: number
  /** 0.7..1 — thinner strokes take smaller glyphs so they still fit. */
  scale: number
  /** 0..1 formation-wave phase, from position within the character. */
  wave: number
}

export interface CharacterFieldResult {
  targets: CharacterTarget[]
  /** World-space ink bounds actually used. */
  bounds: Rect
  /** Diagnostics for the debug panel. */
  info: {
    targetCount: number
    spacing: number
    inkFraction: number
    maskWidth: number
    maskHeight: number
  }
}

export interface CharacterFieldOptions {
  def: GlyphDefinition
  /** World height the character's ink should occupy. */
  extentHeight: number
  /** Hard cap on world width; the character scales down rather than overflow. */
  maxWidth: number
  centerX: number
  centerY: number
  /** Desired centre-to-centre spacing of targets, world units. */
  spacing: number
  /** Never emit more than this many targets. */
  maxTargets: number
  seed: number
  /** Ceiling on tilt away from upright, radians. */
  maxTilt: number
}

const MASK_LONG = 640 // longest ink side of the macro raster, pixels

export class CharacterFieldError extends Error {}

export function buildCharacterField(opts: CharacterFieldOptions): CharacterFieldResult {
  const mask = rasterizeGlyph(opts.def, MASK_LONG)
  const { width: mw, height: mh } = mask
  const binary = binarize(mask.alpha)

  // Signed distance drives two things: how thick the stroke is at a sample
  // (target scale) and which way it runs (target angle).
  const sd = signedDistanceField(binary, mw, mh)

  let inkPixels = 0
  for (let i = 0; i < binary.length; i++) if (binary[i]) inkPixels++
  if (inkPixels === 0) throw new CharacterFieldError('The character mask has no visible pixels')

  /* --- world placement --------------------------------------------------- */
  const inkAspect = mask.inkWidth / mask.inkHeight
  let worldH = opts.extentHeight
  let worldW = worldH * inkAspect
  if (worldW > opts.maxWidth) {
    worldW = opts.maxWidth
    worldH = worldW / inkAspect
  }
  const pxPerWorld = mask.inkWidth / worldW

  const bounds: Rect = {
    minX: opts.centerX - worldW / 2,
    minY: opts.centerY - worldH / 2,
    maxX: opts.centerX + worldW / 2,
    maxY: opts.centerY + worldH / 2,
    width: worldW,
    height: worldH,
  }

  /* --- jittered-grid sampling over the ink -------------------------------- */
  const cellWorld = Math.max(opts.spacing, 1e-4)
  const cellPx = cellWorld * pxPerWorld
  const cols = Math.max(1, Math.floor(mw / cellPx))
  const rows = Math.max(1, Math.floor(mh / cellPx))

  // Jitter is bounded to 30% of a cell so the minimum separation stays at
  // 0.7 * cell — enough to break the grid read without letting targets touch.
  const JITTER = 0.3
  const rng = makeRng(hashSeed(opts.seed, glyphHash(opts.def) & 0xffff))

  const targets: CharacterTarget[] = []
  const refThickness = Math.max(2, cellPx * 0.9)

  // Minimum separation, enforced through a coarse spatial hash. Snapping (below)
  // can pull several cells onto the same thin stroke, and without this the
  // stroke would collect a clump instead of a lane.
  const minSep = cellPx * 0.55
  const minSep2 = minSep * minSep
  const hashCell = Math.max(minSep, 1)
  const hash = new Map<number, Array<[number, number]>>()
  const hashKey = (x: number, y: number): number =>
    Math.floor(y / hashCell) * 100003 + Math.floor(x / hashCell)
  const farEnough = (x: number, y: number): boolean => {
    const cx = Math.floor(x / hashCell)
    const cy = Math.floor(y / hashCell)
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const bucket = hash.get((cy + dy) * 100003 + (cx + dx))
        if (!bucket) continue
        for (const [px2, py2] of bucket) {
          const ddx = px2 - x
          const ddy = py2 - y
          if (ddx * ddx + ddy * ddy < minSep2) return false
        }
      }
    }
    return true
  }

  for (let gy = 0; gy < rows; gy++) {
    for (let gx = 0; gx < cols; gx++) {
      const jx = (rng() - 0.5) * JITTER
      const jy = (rng() - 0.5) * JITTER
      let px = (gx + 0.5 + jx) * cellPx
      let py = (gy + 0.5 + jy) * cellPx
      let ix = Math.round(px)
      let iy = Math.round(py)
      if (ix < 1 || iy < 1 || ix >= mw - 1 || iy >= mh - 1) continue

      if (!binary[iy * mw + ix]) {
        // The cell centre missed the ink. A stroke thinner than the grid would
        // otherwise vanish entirely, so step along the distance-field gradient
        // to the nearest ink instead of dropping the sample. This is what keeps
        // hairlines, italic swashes and the dot of an "i" represented.
        const d = sd[iy * mw + ix] // negative outside
        if (-d > cellPx * 0.75) continue
        const gx2 = sd[iy * mw + ix + 1] - sd[iy * mw + ix - 1]
        const gy2 = sd[(iy + 1) * mw + ix] - sd[(iy - 1) * mw + ix]
        const gl = Math.hypot(gx2, gy2)
        if (gl < 1e-5) continue
        const step = -d + 1.5
        px += (gx2 / gl) * step
        py += (gy2 / gl) * step
        ix = Math.round(px)
        iy = Math.round(py)
        if (ix < 1 || iy < 1 || ix >= mw - 1 || iy >= mh - 1) continue
        if (!binary[iy * mw + ix]) continue
      }

      if (!farEnough(px, py)) continue

      // Stroke direction: perpendicular to the distance-field gradient.
      const gxv = sd[iy * mw + ix + 1] - sd[iy * mw + ix - 1]
      const gyv = sd[(iy + 1) * mw + ix] - sd[(iy - 1) * mw + ix]
      let dx = -gyv
      let dy = gxv
      const len = Math.hypot(dx, dy)
      if (len < 1e-5) {
        dx = 0
        dy = 1
      } else {
        dx /= len
        dy /= len
      }
      // Mask y runs down; world y runs up.
      dy = -dy
      // Fold to the upward-pointing representative so glyphs never end up
      // upside down; a stroke and its reverse are the same stroke.
      if (dy < 0) {
        dx = -dx
        dy = -dy
      }
      const angle = clamp(Math.atan2(dy, dx) - HALF_PI, -opts.maxTilt, opts.maxTilt)

      const thickness = sd[iy * mw + ix]
      const scale = clamp(0.68 + 0.32 * (thickness / refThickness), 0.68, 1)

      const u = (px - mask.inkX) / mask.inkWidth
      const v = (py - mask.inkY) / mask.inkHeight
      targets.push({
        x: bounds.minX + u * worldW,
        y: bounds.maxY - v * worldH,
        angle,
        scale,
        wave: clamp(v, 0, 1),
      })

      const key = hashKey(px, py)
      const bucket = hash.get(key)
      if (bucket) bucket.push([px, py])
      else hash.set(key, [[px, py]])
    }
  }

  if (targets.length === 0) {
    throw new CharacterFieldError(
      'Character is too thin to place any glyphs — try a heavier weight or a larger extent',
    )
  }

  // Thin the set deterministically if the cap is exceeded, keeping the spatial
  // distribution even rather than truncating one side of the character.
  let final = targets
  if (targets.length > opts.maxTargets) {
    const stride = targets.length / opts.maxTargets
    final = []
    for (let i = 0; i < opts.maxTargets; i++) final.push(targets[Math.floor(i * stride)])
  }

  return {
    targets: final,
    bounds,
    info: {
      targetCount: final.length,
      spacing: cellWorld,
      inkFraction: inkPixels / (mw * mh),
      maskWidth: mw,
      maskHeight: mh,
    },
  }
}

/* --- assignment ----------------------------------------------------------- */

/** Interleave 16-bit coords into a Morton code, for locality-preserving order. */
function morton(x: number, y: number): number {
  const part = (n: number): number => {
    n = (n | (n << 8)) & 0x00ff00ff
    n = (n | (n << 4)) & 0x0f0f0f0f
    n = (n | (n << 2)) & 0x33333333
    n = (n | (n << 1)) & 0x55555555
    return n
  }
  return (part(y) << 1) | part(x)
}

export interface AssignmentInput {
  /** Instance positions at peak formation, world space. */
  positions: Float32Array
  count: number
  domain: Rect
  targets: CharacterTarget[]
}

/**
 * Match targets to instances by nearest-available search over a uniform grid.
 *
 * Targets are visited in Morton order so neighbouring targets claim
 * neighbouring instances, which keeps travel short and, more importantly, makes
 * the travel field spatially coherent: adjacent glyphs move together instead of
 * crossing. The search wraps at the domain edges because the field is a torus.
 *
 * Returns instanceIndex -> targetIndex, or -1 for instances that stay in the
 * background field.
 */
export function assignTargets(input: AssignmentInput): Int32Array {
  const { positions, count, domain, targets } = input
  const assignment = new Int32Array(count).fill(-1)
  if (targets.length === 0) return assignment

  const cell = Math.max(
    Math.sqrt((domain.width * domain.height) / Math.max(count, 1)),
    1e-4,
  )
  const nx = Math.max(1, Math.floor(domain.width / cell))
  const ny = Math.max(1, Math.floor(domain.height / cell))
  const cw = domain.width / nx
  const ch = domain.height / ny

  // Bucket instances.
  const buckets: number[][] = Array.from({ length: nx * ny }, () => [])
  const cellOf = (x: number, y: number): number => {
    let cx = Math.floor((x - domain.minX) / cw)
    let cy = Math.floor((y - domain.minY) / ch)
    cx = ((cx % nx) + nx) % nx
    cy = ((cy % ny) + ny) % ny
    return cy * nx + cx
  }
  for (let i = 0; i < count; i++) {
    buckets[cellOf(positions[i * 2], positions[i * 2 + 1])].push(i)
  }

  const taken = new Uint8Array(count)

  // Morton order over the targets.
  const order = targets.map((t, i) => {
    const gx = Math.floor(((t.x - domain.minX) / domain.width) * 255)
    const gy = Math.floor(((t.y - domain.minY) / domain.height) * 255)
    return { i, code: morton(clamp(gx, 0, 255), clamp(gy, 0, 255)) }
  })
  order.sort((a, b) => a.code - b.code || a.i - b.i)

  const maxRing = Math.max(nx, ny)

  for (const { i: ti } of order) {
    const t = targets[ti]
    let cx = Math.floor((t.x - domain.minX) / cw)
    let cy = Math.floor((t.y - domain.minY) / ch)
    cx = ((cx % nx) + nx) % nx
    cy = ((cy % ny) + ny) % ny

    let best = -1
    let bestD = Infinity

    for (let ring = 0; ring <= maxRing; ring++) {
      // Once something is found, one more ring is enough to be sure it is the
      // nearest: anything further out is at least `ring * cell` away.
      if (best >= 0 && (ring - 1) * Math.min(cw, ch) > Math.sqrt(bestD)) break

      for (let dy = -ring; dy <= ring; dy++) {
        for (let dx = -ring; dx <= ring; dx++) {
          if (Math.max(Math.abs(dx), Math.abs(dy)) !== ring) continue
          const bx = ((cx + dx) % nx + nx) % nx
          const by = ((cy + dy) % ny + ny) % ny
          for (const idx of buckets[by * nx + bx]) {
            if (taken[idx]) continue
            let ddx = positions[idx * 2] - t.x
            let ddy = positions[idx * 2 + 1] - t.y
            // Toroidal shortest separation.
            ddx -= domain.width * Math.round(ddx / domain.width)
            ddy -= domain.height * Math.round(ddy / domain.height)
            const d = ddx * ddx + ddy * ddy
            if (d < bestD) {
              bestD = d
              best = idx
            }
          }
        }
      }
    }

    if (best >= 0) {
      taken[best] = 1
      assignment[best] = ti
    }
  }

  return assignment
}
