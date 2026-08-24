import { TAU } from '../core/math'

/**
 * Instance counts.
 *
 * The reference stills are the authority on density, and they show a sparse,
 * evenly spaced field with generous black space around every glyph — on the
 * order of a thousand visible glyphs, not several thousand. Overscan carries
 * the rest, so the visible count is roughly 40% of these numbers.
 *
 * Performance is not the constraint at this scale; legibility is. REFERENCE_COUNT
 * below rescales glyph size if the count is changed, so the spacing ratio holds
 * wherever the panel or the adaptive system puts it.
 */
export const QUALITY = {
  HIGH: 1850,
  MEDIUM: 1450,
  LOW: 1050,
} as const
export type QualityTier = keyof typeof QUALITY

/** Count that `glyphSize` is authored against; other counts scale from it. */
export const REFERENCE_COUNT = QUALITY.HIGH

/**
 * Buffer capacity, decoupled from the tiers. The defaults sit at reference
 * density, but the panel can still explore far denser fields without
 * reallocating GPU memory — glyph size compensates so spacing stays sane.
 */
export const MAX_INSTANCES = 15000

export const DURATION = 18 // seconds, one full cycle

export interface AnimationConfig {
  seed: number
  particleCount: number
  duration: number
  fps: number
  overscan: number
  /** Cell jitter as a fraction of cell size. Low enough to keep spacing even. */
  jitter: number
  glyphSize: number
  heroScale: number
  sizeVariance: number
  /** Target spacing as a multiple of the hero glyph height. */
  targetSpacing: number
  /** Cap on the share of instances that may be pulled into the character. */
  maxTargetFraction: number
  /** Maximum per-instance formation delay, fraction of the interval. */
  waveDelay: number
  warpAmp: number
  warpScale: number
  curlAmp: number
  curlScale: number
  flowAlong: number
  driftSpeed: number
  driftAngle: number
  alignBase: number
  alignHero: number
  rotChaos: number
  rotJitter: number
  maxTilt: number
  brightness: number
  dimLevel: number
  heroBrightness: number
  brightVariance: number
  opacity: number
  smear: number
  trail: number
  animationSpeed: number
}

export const CONFIG: AnimationConfig = {
  seed: 12345,
  particleCount: QUALITY.HIGH,
  duration: DURATION,
  fps: 30,

  /** Lattice extends this fraction beyond each visible edge. */
  overscan: 0.24,
  /** ~44% of a cell: organic, but bounded so neighbours can never collide. */
  jitter: 0.44,

  /**
   * Quad height in world units. The visible frame area is normalised to 4.0, so
   * in portrait (view height 2.667) this puts the drawn letter — which fills
   * 80% of the quad — at ~1.30% of frame height, with centre-to-centre spacing
   * of ~2.1 glyph heights and roughly 760 glyphs visible.
   *
   * That baseline ratio is a budget, not just a look: inside the hero band the
   * lateral compression multiplies spacing by (1 - compress) = 0.72 while
   * heroScale multiplies glyph size by 1.7, so the local ratio lands near
   * 2.1 * 0.72 / 1.7 = 0.89. Glyphs there just touch, and the lanes stay
   * readable. Start from a tighter baseline and the S turns into a solid mass.
   */
  glyphSize: 0.050,
  /** Hero glyphs stay within 2x baseline; the form is not carried by scale alone. */
  heroScale: 1.9,
  /** +-20% — restrained, so background size noise never competes with the hero lift. */
  sizeVariance: 0.2,


  /**
   * Target spacing, as a multiple of hero glyph *quad* height. The drawn ink is
   * about 78% of the quad, so 0.85 puts roughly 1.1 ink-heights between
   * neighbours: the strokes read as continuous lanes with every silhouette
   * still separate. Much below this they fuse into a solid mass; much above and
   * the character goes sparser than the field it is supposed to stand out from.
   */
  targetSpacing: 0.85,
  /** Leaves most instances in the surrounding field, as the references show. */
  maxTargetFraction: 0.45,
  /** ~8% of the interval: organic, but still one coordinated sweep. */
  waveDelay: 0.08,

  warpAmp: 0.075,
  warpScale: 0.62,
  curlAmp: 0.16,
  curlScale: 0.9,
  flowAlong: 0.6,

  driftSpeed: 0.055,
  /** Field travels toward the top-left, i.e. entering from bottom-right. */
  driftAngle: (TAU * 143) / 360,

  /**
   * Baseline glyphs barely follow the flow. Hero glyphs turn toward the S
   * tangent, but only part way: at full alignment a horizontal stretch of the
   * waist would lay every glyph on its side and they would stop reading as
   * letters, which is the opposite of the point.
   */
  alignBase: 0.1,
  alignHero: 0.62,
  /** Resting orientation spread, radians (~+-37 degrees). */
  rotChaos: 0.5,
  /** Per-glyph deterministic jitter, radians (~+-7 degrees). */
  rotJitter: 0.24,
  /** Ceiling on tilt from upright, radians (~40 degrees). Keeps glyphs legible. */
  maxTilt: 0.7,

  brightness: 1.0,
  dimLevel: 0.3,
  /** Peak brightness of a fully formed hero glyph. */
  heroBrightness: 1.0,
  brightVariance: 0.11,
  opacity: 1.0,

  /** Off: the references show crisp glyphs throughout. */
  smear: 0.0,
  trail: 0.0,

  animationSpeed: 1.0,
}

export const defaultConfig = (): AnimationConfig => ({ ...CONFIG })
