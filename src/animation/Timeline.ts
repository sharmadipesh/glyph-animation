import type { CompositionLayout } from '../composition/Composition'
import { DURATION, type AnimationConfig } from '../config/animationConfig'
import { lerp, span } from '../core/math'
import type { AnimationState } from './AnimationState'

/**
 * The timeline.
 *
 * Everything is continuous. There are no topology cuts and no hard resets: the
 * form is a single capital-S centreline throughout, and the only thing that
 * changes is how strongly the field is bent into it (`formation`) and how large
 * that S is (`shapeScale`). Because both are smooth functions of t with
 * continuous velocity, scrubbing anywhere shows no jump in position, rotation,
 * size or brightness.
 *
 *   P1  0.0 - 3.0   baseline scrambled field   formation 0
 *   P2  3.0 - 7.0   broad S emergence          formation 0 -> 0.72
 *   P3  7.0 - 10.5  readable large S           formation ~1, full extent
 *   P4 10.5 - 13.5  central contraction        extent shrinks, stays formed
 *   P5 13.5 - 18.0  release to baseline        formation -> 0, loops to P1
 */
const P1 = 0.0
const P2 = 3.0
const P3 = 7.0
const P4 = 10.5
const P5 = 13.5
const END = DURATION

export const PHASES = [
  { index: 0, name: 'baseline field', start: P1, end: P2 },
  { index: 1, name: 'S emergence', start: P2, end: P3 },
  { index: 2, name: 'capital S', start: P3, end: P4 },
  { index: 3, name: 'contraction', start: P4, end: P5 },
  { index: 4, name: 'release', start: P5, end: END },
]

/** Phase starts, so [Next State] can step through the sequence. */
export const CUE_POINTS = [P1, P2, P3, P4, P5]

/** Smootherstep: zero first *and* second derivative at both ends. */
function smoother(t: number): number {
  const x = t < 0 ? 0 : t > 1 ? 1 : t
  return x * x * x * (x * (x * 6 - 15) + 10)
}

/** Eased ramp a -> b across [t0,t1], with continuous velocity at both ends. */
function ease(t: number, t0: number, t1: number, a: number, b: number): number {
  return lerp(a, b, smoother(span(t, t0, t1)))
}

/* ---------------------------------------------------------------------------
 * Rate functions, integrated once at construction so quantities that must
 * accumulate (drift distance, noise time, wobble phase) stay exact for any t
 * without frame-to-frame state.
 * ------------------------------------------------------------------------- */

/** Gentle tempo curve — the piece breathes rather than accelerating hard. */
function tempo(t: number): number {
  if (t < P2) return ease(t, P1, P2, 0.85, 1.0)
  if (t < P3) return ease(t, P2, P3, 1.0, 1.15)
  if (t < P4) return ease(t, P3, P4, 1.15, 1.0)
  if (t < P5) return ease(t, P4, P5, 1.0, 1.2)
  return ease(t, P5, END, 1.2, 0.85)
}

const driftRate = (t: number, c: AnimationConfig): number => c.driftSpeed * tempo(t)
const warpRate = (t: number): number => 0.05 * tempo(t)
const wobbleRate = (t: number): number => 0.34 * tempo(t)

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
  private wobble!: Track
  private config: AnimationConfig

  constructor(config: AnimationConfig) {
    this.config = config
    this.rebuild(config)
  }

  rebuild(config: AnimationConfig): void {
    this.config = config
    this.drift = integrate((t) => driftRate(t, config))
    this.warp = integrate(warpRate)
    this.wobble = integrate(wobbleRate)
  }

  /** Wrap an absolute time into the cycle while keeping accumulators monotonic. */
  private accumulate(track: Track, absolute: number): number {
    const loops = Math.floor(absolute / END)
    return loops * track.total + sampleTrack(track, absolute - loops * END)
  }

  evaluate(absoluteTime: number, layout: CompositionLayout, out: AnimationState): AnimationState {
    const c = this.config
    const loops = Math.floor(absoluteTime / END)
    const t = absoluteTime - loops * END

    out.time = t
    const p = PHASES.find((ph) => t >= ph.start && t < ph.end) ?? PHASES[PHASES.length - 1]
    out.phase = p.index
    out.phaseName = p.name

    /* --- formation -------------------------------------------------------
       One continuous curve across the whole cycle. Each branch is written so
       its value agrees with its neighbour at the boundary — a piecewise
       definition whose pieces merely *look* adjacent will step by a fraction on
       the boundary frame, which is visible as a flicker when scrubbing. */
    let formation: number
    if (t < P2) {
      formation = 0
    } else if (t < P3) {
      // Phase 2 lands at the "broad emergence" character: the S is readable as
      // a flow but the field has not yet gathered into it.
      formation = ease(t, P2, P3, 0, 0.6)
    } else if (t < P5) {
      formation = ease(t, P3, P3 + 2.5, 0.6, 1)
    } else {
      formation = ease(t, P5 + 0.4, END, 1, 0)
    }
    out.formation = formation

    /* --- extent ----------------------------------------------------------
       Phase 4 contracts the S toward the centre without changing its shape:
       the same curve, smaller. The compression influence shrinks with it, so
       the surrounding field relaxes back to baseline spacing on its own.
       Returns to 1 by the loop point, where formation is 0 and it is unobservable. */
    const extent =
      t < P4
        ? 1.0
        : t < P5
          ? ease(t, P4, P5 - 0.2, 1.0, 0.42)
          : ease(t, P5, END, 0.42, 1.0)

    const wobblePhase = this.accumulate(this.wobble, absoluteTime)
    out.wobblePhase = wobblePhase

    // Slow organic breathing so the letter is never mechanically static.
    const breathe = Math.sin(wobblePhase * 0.62) * 0.5 + Math.sin(wobblePhase * 0.27) * 0.5
    out.shapeScale = layout.shapeScale * extent * (1 + breathe * 0.035)
    out.shapeStretchX = layout.shapeStretchX * (1 + Math.sin(wobblePhase * 0.41) * 0.04)
    out.shapeStretchY = layout.shapeStretchY * (1 + Math.cos(wobblePhase * 0.33) * 0.03)
    out.shapeRot = layout.shapeAxis + Math.sin(wobblePhase * 0.21) * 0.05
    out.centerX = layout.centerX + Math.sin(wobblePhase * 0.19) * layout.view.width * 0.012
    out.centerY = layout.centerY + Math.cos(wobblePhase * 0.24) * layout.view.height * 0.012
    out.wobble = layout.shapeScale * 0.055 * formation

    /* --- density / hierarchy --------------------------------------------- */
    // Compression rises with formation and lifts slightly through the
    // contraction, where the lanes gather but must still stay separate. The
    // lift eases back out over the release rather than snapping at P5.
    const compressLift =
      t < P4 ? 1.0 : t < P5 ? ease(t, P4, P5, 1.0, 1.12) : ease(t, P5, END, 1.12, 1.0)
    out.compress = c.compress * compressLift
    out.sigma = c.sigma * lerp(1.0, extent, 0.7)
    out.band = c.band * lerp(1.0, extent, 0.45)

    /* --- motion ----------------------------------------------------------- */
    const warpTime = this.accumulate(this.warp, absoluteTime)
    const angle = c.driftAngle + Math.sin(warpTime * 1.4) * 0.16
    out.driftDirX = Math.cos(angle)
    out.driftDirY = Math.sin(angle)
    out.driftDist = this.accumulate(this.drift, absoluteTime)
    out.driftX = out.driftDirX * out.driftDist
    out.driftY = out.driftDirY * out.driftDist

    out.warpTime = warpTime
    out.warpAmp = c.warpAmp * lerp(1.0, 0.72, formation)
    out.warpScale = c.warpScale
    out.curlScale = c.curlScale
    out.curlAmp = c.curlAmp * tempo(t)
    out.flowAlong = c.flowAlong

    /* --- glyph appearance -------------------------------------------------- */
    out.glyphSize = c.glyphSize
    out.heroScale = lerp(1.0, c.heroScale, formation)
    out.sizeVariance = c.sizeVariance
    out.alignBase = c.alignBase
    out.alignHero = c.alignHero
    out.rotChaos = c.rotChaos * lerp(1.0, 0.82, formation)
    out.rotJitter = c.rotJitter
    out.maxTilt = c.maxTilt
    out.dimLevel = lerp(1.0, c.dimLevel, formation)
    out.brightness = c.brightness
    out.brightVariance = c.brightVariance
    out.opacity = c.opacity

    // Crisp throughout: the references show no smear or trails.
    out.smear = c.smear
    out.trail = c.trail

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
