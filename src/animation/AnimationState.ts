/**
 * The complete animated state for one instant. Every field here is a pure
 * function of time (see Timeline.ts) — nothing is integrated frame-to-frame —
 * which is what makes renderAtTime(t) exact and the export reproducible.
 */
export interface AnimationState {
  time: number
  phase: number
  phaseName: string

  // --- macro character ------------------------------------------------------
  /** Master formation amount, 0 = untouched field, 1 = fully formed character. */
  formation: number
  /** Extent multiplier on the character, for the contraction phase. */
  extent: number
  /** Maximum per-instance formation delay, as a fraction of the interval. */
  waveDelay: number
  /**
   * Sub-intervals of `formation` each property is eased across. Position leads,
   * rotation follows, scale arrives late, brightness later still — so nothing
   * pops into existence at a threshold.
   */
  posSpan: [number, number]
  rotSpan: [number, number]
  scaleSpan: [number, number]
  brightSpan: [number, number]

  // --- motion ---------------------------------------------------------------
  driftX: number
  driftY: number
  driftDist: number
  driftDirX: number
  driftDirY: number
  warpAmp: number
  warpScale: number
  warpTime: number
  curlAmp: number
  curlScale: number

  // --- glyph appearance -----------------------------------------------------
  glyphSize: number
  heroScale: number
  sizeVariance: number
  alignBase: number
  alignHero: number
  rotChaos: number
  rotJitter: number
  /** Hard ceiling on glyph tilt from upright, radians. */
  maxTilt: number
  dimLevel: number
  brightness: number
  brightVariance: number
  heroBrightness: number
  opacity: number
}

export function createState(): AnimationState {
  return {
    time: 0,
    phase: 0,
    phaseName: '',
    formation: 0,
    extent: 1,
    waveDelay: 0.1,
    posSpan: [0, 1],
    rotSpan: [0.05, 0.9],
    scaleSpan: [0.2, 1],
    brightSpan: [0.3, 1],
    driftX: 0,
    driftY: 0,
    driftDist: 0,
    driftDirX: 0,
    driftDirY: 1,
    warpAmp: 0,
    warpScale: 1,
    warpTime: 0,
    curlAmp: 0,
    curlScale: 1,
    glyphSize: 0.05,
    heroScale: 1.7,
    sizeVariance: 0.26,
    alignBase: 0.1,
    alignHero: 0.62,
    rotChaos: 0.5,
    rotJitter: 0.24,
    maxTilt: 0.7,
    dimLevel: 0.44,
    brightness: 1,
    brightVariance: 0.11,
    heroBrightness: 1,
    opacity: 1,
  }
}
