import type { CompositionLayout } from '../composition/Composition'
import { DURATION, type AnimationConfig } from '../config/animationConfig'
import { lerp, span } from '../core/math'
import type { AnimationState } from './AnimationState'

/**
 * The timeline.
 *
 * Everything is continuous. There are no topology cuts and no hard resets: the
 * form is one macro character throughout, and only two things move — how
 * strongly the field is bent into it (`formation`) and how large that character
 * is (`extent`).
 *
 * Boundaries are the usual source of one-frame pops, so the shared curves below
 * are written once as pure functions of t and every consumer calls them. Each
 * uses smootherstep, whose first *and* second derivatives vanish at both ends,
 * so a branch change can never produce a velocity step either.
 *
 *   P1  0.0 - 3.0   baseline distributed field   formation 0
 *   P2  3.0 - 7.0   character emergence          formation rising
 *   P3  7.0 - 10.5  readable macro character     formation reaches 1 at 9.5
 *   P4 10.5 - 13.5  central contraction          extent 1 -> 0.55
 *   P5 13.5 - 18.0  release to baseline          formation -> 0, loops cleanly
 */
const P1 = 0.0
const P2 = 3.0
const P3 = 7.0
const P4 = 10.5
const P5 = 13.5
const END = DURATION

/** Formation is fully arrived here; used to bake target assignment. */
export const PEAK_TIME = 9.5

export const PHASES = [
  { index: 0, name: 'baseline field', start: P1, end: P2 },
  { index: 1, name: 'emergence', start: P2, end: P3 },
  { index: 2, name: 'macro character', start: P3, end: P4 },
  { index: 3, name: 'contraction', start: P4, end: P5 },
  { index: 4, name: 'release', start: P5, end: END },
]

export const CUE_POINTS = [P1, P2, P3, P4, P5]

/** Quintic smootherstep: zero first AND second derivative at both ends. */
export function smoother(t: number): number {
  const x = t < 0 ? 0 : t > 1 ? 1 : t
  return x * x * x * (x * (x * 6 - 15) + 10)
}

/** Eased ramp a -> b across [t0,t1], with continuous velocity at both ends. */
function ease(t: number, t0: number, t1: number, a: number, b: number): number {
  return lerp(a, b, smoother(span(t, t0, t1)))
}

/* --- shared continuous curves --------------------------------------------
 * Single definitions, called by both the rate integration and evaluate(), so
 * the two can never disagree about the state at a given instant.
 * ------------------------------------------------------------------------ */

const RELEASE_START = 13.9

/** Master formation, 0..1. Zero at both ends of the cycle so the loop is seamless. */
export function formationAt(t: number): number {
  if (t < P2) return 0
  if (t < PEAK_TIME) return ease(t, P2, PEAK_TIME, 0, 1)
  if (t < RELEASE_START) return 1
  return ease(t, RELEASE_START, END, 1, 0)
}

/** Character extent, contracting through phase 4 and relaxing back by the loop point. */
export function extentAt(t: number): number {
  if (t < P4) return 1
  if (t < P5) return ease(t, P4, P5, 1, 0.55)
  return ease(t, P5, END, 0.55, 1)
}

/** Gentle tempo curve — the piece breathes rather than accelerating hard. */
function tempoAt(t: number): number {
  if (t < P2) return ease(t, P1, P2, 0.85, 1.0)
  if (t < P3) return ease(t, P2, P3, 1.0, 1.1)
  if (t < P4) return ease(t, P3, P4, 1.1, 1.0)
  if (t < P5) return ease(t, P4, P5, 1.0, 1.1)
  return ease(t, P5, END, 1.1, 0.85)
}

/**
 * Drift eases down as the character forms and back up as it releases — smoothly,
 * never stopped in one frame, and never fully stopped: a little residual travel
 * keeps the macro character alive at peak.
 */
const driftRate = (t: number, c: AnimationConfig): number =>
  c.driftSpeed * tempoAt(t) * lerp(1, 0.12, formationAt(t))

const warpRate = (t: number): number => 0.05 * tempoAt(t) * lerp(1, 0.55, formationAt(t))

interface Track {
  values: Float32Array
  total: number
}

const STEPS_PER_SECOND = 240

function integrate(fn: (t: number) => number): Track {
  const n = Math.round(END * STEPS_PER_SECOND) + 1
  const dt = END / (n - 1)
  const values = new Float32Array(n)
  let acc = 0
  let prev = fn(0)
  for (let i = 1; i < n; i++) {
    const cur = fn(i * dt)
    acc += ((prev + cur) * 0.5) * dt
    values[i] = acc
    prev = cur
  }
  return { values, total: acc }
}

function sampleTrack(track: Track, t: number): number {
  const x = (t / END) * (track.values.length - 1)
  const i = Math.floor(x)
  if (i <= 0) return track.values[0]
  if (i >= track.values.length - 1) return track.values[track.values.length - 1]
  return lerp(track.values[i], track.values[i + 1], x - i)
}

/* ------------------------------------------------------------------------- */

export class Timeline {
  readonly duration = END

  private drift!: Track
  private warp!: Track
  private config: AnimationConfig

  constructor(config: AnimationConfig) {
    this.config = config
    this.rebuild(config)
  }

  rebuild(config: AnimationConfig): void {
    this.config = config
    this.drift = integrate((t) => driftRate(t, config))
    this.warp = integrate(warpRate)
  }

  /** Wrap an absolute time into the cycle while keeping accumulators monotonic. */
  private accumulate(track: Track, absolute: number): number {
    const loops = Math.floor(absolute / END)
    return loops * track.total + sampleTrack(track, absolute - loops * END)
  }

  /**
   * Drift offset at a given cycle time. Target assignment bakes the value at
   * PEAK_TIME so travel is shortest exactly where the character is readable.
   */
  driftAt(cycleTime: number): { x: number; y: number } {
    const dist = sampleTrack(this.drift, cycleTime)
    const angle = this.driftAngleAt(cycleTime)
    return { x: Math.cos(angle) * dist, y: Math.sin(angle) * dist }
  }

  private driftAngleAt(cycleTime: number): number {
    return this.config.driftAngle + Math.sin(sampleTrack(this.warp, cycleTime) * 1.4) * 0.16
  }

  evaluate(absoluteTime: number, layout: CompositionLayout, out: AnimationState): AnimationState {
    const c = this.config
    const loops = Math.floor(absoluteTime / END)
    const t = absoluteTime - loops * END

    out.time = t
    const p = PHASES.find((ph) => t >= ph.start && t < ph.end) ?? PHASES[PHASES.length - 1]
    out.phase = p.index
    out.phaseName = p.name

    const formation = formationAt(t)
    const extent = extentAt(t)
    out.formation = formation
    out.extent = extent

    /* --- easing channels ---------------------------------------------------
       Each property is eased across its own sub-interval of formation, so the
       character becomes legible through coordinated movement before any glyph
       has finished growing or brightening. */
    out.waveDelay = c.waveDelay
    out.posSpan[0] = 0.0
    out.posSpan[1] = 1.0
    out.rotSpan[0] = 0.05
    out.rotSpan[1] = 0.9
    out.scaleSpan[0] = 0.2
    out.scaleSpan[1] = 1.0
    out.brightSpan[0] = 0.3
    out.brightSpan[1] = 1.0

    /* --- motion ------------------------------------------------------------ */
    const warpTime = this.accumulate(this.warp, absoluteTime)
    const angle = c.driftAngle + Math.sin(warpTime * 1.4) * 0.16
    out.driftDirX = Math.cos(angle)
    out.driftDirY = Math.sin(angle)
    out.driftDist = this.accumulate(this.drift, absoluteTime)
    out.driftX = out.driftDirX * out.driftDist
    out.driftY = out.driftDirY * out.driftDist

    out.warpTime = warpTime
    out.warpAmp = c.warpAmp * lerp(1, 0.7, formation)
    out.warpScale = c.warpScale
    out.curlScale = c.curlScale
    // Residual churn stays alive at peak, just quieter.
    out.curlAmp = c.curlAmp * tempoAt(t) * lerp(1, 0.35, formation)

    /* --- glyph appearance ---------------------------------------------------
       The contraction shrinks target spacing by `extent`, so hero size follows
       most of the way down; letting it stay put would pile the glyphs up. */
    out.glyphSize = c.glyphSize
    out.heroScale = c.heroScale * lerp(1, extent, 0.8)
    out.sizeVariance = c.sizeVariance
    out.alignBase = c.alignBase
    out.alignHero = c.alignHero
    out.rotChaos = c.rotChaos * lerp(1, 0.82, formation)
    out.rotJitter = c.rotJitter
    out.maxTilt = c.maxTilt
    out.dimLevel = lerp(1, c.dimLevel, formation)
    out.brightness = c.brightness
    out.brightVariance = c.brightVariance
    out.heroBrightness = c.heroBrightness
    out.opacity = c.opacity

    // Unused by the field itself but read by the debug overlay.
    void layout
    return out
  }

  /** Wall-clock position of the next cue point after `t`. */
  nextCue(t: number): number {
    const local = t - Math.floor(t / END) * END
    for (const cue of CUE_POINTS) if (cue > local + 0.05) return cue
    return END
  }
}

export { P1, P2, P3, P4, P5 }
