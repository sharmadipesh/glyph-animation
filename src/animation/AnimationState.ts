/**
 * The complete animated state for one instant. Every field here is a pure
 * function of time (see Timeline.ts) — nothing is integrated frame-to-frame —
 * which is what makes renderAtTime(t) exact and the export reproducible.
 */
export interface AnimationState {
  time: number
  phase: number
  phaseName: string

  // --- macro form: the capital-S centreline --------------------------------
  /** Master formation amount, 0 = untouched field, 1 = fully formed S. */
  formation: number
  shapeScale: number
  shapeStretchX: number
  shapeStretchY: number
  shapeRot: number
  centerX: number
  centerY: number
  /** Perpendicular breathing amplitude of the centreline, world units. */
  wobble: number
  wobblePhase: number

  // --- density / hierarchy --------------------------------------------------
  compress: number
  sigma: number
  band: number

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
  flowAlong: number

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
  opacity: number
  smear: number
  trail: number
}

export function createState(): AnimationState {
  return {
    time: 0, phase: 0, phaseName: '',
    formation: 0,
    shapeScale: 1, shapeStretchX: 1, shapeStretchY: 1, shapeRot: 0,
    centerX: 0, centerY: 0, wobble: 0, wobblePhase: 0,
    compress: 0, sigma: 0.5, band: 0.115,
    driftX: 0, driftY: 0, driftDist: 0, driftDirX: 0, driftDirY: 1,
    warpAmp: 0, warpScale: 1, warpTime: 0, curlAmp: 0, curlScale: 1, flowAlong: 0,
    glyphSize: 0.05, heroScale: 1.85, sizeVariance: 0.22,
    alignBase: 0.1, alignHero: 0.66, rotChaos: 0.65, rotJitter: 0.24, maxTilt: 0.7,
    dimLevel: 0.55, brightness: 1, brightVariance: 0.11, opacity: 1,
    smear: 0, trail: 0,
  }
}
