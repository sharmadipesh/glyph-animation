import { curlNoise2 } from '../core/noise'
import type { DensitySample } from './DensityField'

/**
 * The motion field. Three contributions, blended — never a per-glyph random walk:
 *
 *   1. global diagonal drift  — the field streams bottom-right -> top-left
 *   2. S tangent              — glyphs run *along* the letter where it forms
 *   3. curl noise             — divergence-free, so the field deforms coherently
 *                               without clumping or thinning
 *
 * Glyph rotation is derived from the result, which is why glyphs appear to
 * follow the curvature of the form rather than spinning independently.
 */
export interface FlowParams {
  driftX: number
  driftY: number
  flowAlong: number
  curlAmp: number
  curlScale: number
  curlTime: number
  seed: number
}

const curl = { x: 0, y: 0 }

export function flowAt(s: DensitySample, fl: FlowParams, out: { x: number; y: number }): void {
  curlNoise2(s.px * fl.curlScale + fl.curlTime * 0.5, s.py * fl.curlScale + fl.seed * 0.3, curl)
  out.x = fl.driftX + s.tx * fl.flowAlong * s.hero + curl.x * fl.curlAmp
  out.y = fl.driftY + s.ty * fl.flowAlong * s.hero + curl.y * fl.curlAmp
}
