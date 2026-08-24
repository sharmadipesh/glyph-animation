import type { AspectKey } from '../composition/AspectRatio'
import { ASPECTS } from '../composition/AspectRatio'
import { buildLayout, type CompositionLayout } from '../composition/Composition'
import { QUALITY, REFERENCE_COUNT, type AnimationConfig, type QualityTier } from '../config/animationConfig'
import { GlyphRenderer } from '../rendering/GlyphRenderer'
import { Renderer } from '../rendering/Renderer'
import { createState, type AnimationState } from './AnimationState'
import { Timeline } from './Timeline'

export interface ControllerStats {
  fps: number
  frameMs: number
  instances: number
  tier: QualityTier
  time: number
  phaseName: string
}

const TIER_ORDER: QualityTier[] = ['LOW', 'MEDIUM', 'HIGH']

/**
 * Drives the animation: owns time, composition, quality and the render call.
 *
 * The only mutable animation state is the clock. Everything else is derived
 * from it through Timeline.evaluate, which is why renderAtTime(t) reproduces a
 * frame exactly regardless of how the playhead got there.
 */
export class AnimationController {
  readonly timeline: Timeline
  readonly state: AnimationState = createState()

  private renderer: Renderer
  private glyphs: GlyphRenderer
  private config: AnimationConfig

  private aspect: AspectKey = '9:16'
  private layout: CompositionLayout
  private clock = 0
  private lastRenderedTime = -1
  private playing = true

  /** Adaptive quality. Pinned when the user picks a count or during export. */
  private tierIndex = TIER_ORDER.indexOf('HIGH')
  private adaptive = true
  private countOverride: number | null = null
  private frameTimes: number[] = []
  private tierCooldown = 0

  /** Fired after any layout rebuild so the host can refit the CSS frame. */
  onLayoutChange: ((layout: CompositionLayout) => void) | null = null

  private fps = 0
  private frameMs = 0
  private instances = 0
  /** Keeps coverage constant when the adaptive tier changes the glyph count. */
  private sizeCompensation = 1

  /**
   * Live overrides from the debug panel. They are applied on top of the
   * timeline's result *before* the uniforms are pushed, so a slider takes effect
   * on the same frame it is moved. null means "let the timeline drive it".
   */
  readonly overrides: {
    /** Multiplier on the S extent. */
    loopRadius: number
    /** Force the formation amount, bypassing the timeline. */
    formation: number | null
  } = { loopRadius: 1, formation: null }

  constructor(renderer: Renderer, glyphs: GlyphRenderer, config: AnimationConfig) {
    this.renderer = renderer
    this.glyphs = glyphs
    this.config = config
    this.timeline = new Timeline(config)
    this.layout = buildLayout(this.aspect, config.overscan)
    this.rebuild()
  }

  /* --- composition ------------------------------------------------------- */

  getAspect(): AspectKey {
    return this.aspect
  }

  getLayout(): CompositionLayout {
    return this.layout
  }

  setAspect(aspect: AspectKey): void {
    if (this.aspect === aspect) return
    this.aspect = aspect
    this.rebuild()
  }

  /** Recompute layout, resize the surface and regenerate the lattice. */
  rebuild(): void {
    this.layout = buildLayout(this.aspect, this.config.overscan)

    const preset = ASPECTS[this.aspect]
    this.renderer.setRenderSize(preset.width, preset.height)
    this.renderer.frame(this.layout)

    this.instances = this.glyphs.rebuildLattice(
      this.layout,
      this.targetCount(),
      this.config.seed,
      this.config.jitter,
    )
    this.updateSizeCompensation()
    this.lastRenderedTime = -1
    this.onLayoutChange?.(this.layout)
  }

  private targetCount(): number {
    const base = this.countOverride ?? QUALITY[TIER_ORDER[this.tierIndex]]
    return Math.round(base * this.layout.countScale)
  }

  /* --- configuration ------------------------------------------------------ */

  setConfig(config: AnimationConfig, opts: { relayout?: boolean; retimeline?: boolean } = {}): void {
    this.config = config
    if (opts.retimeline) this.timeline.rebuild(config)
    if (opts.relayout) this.rebuild()
  }

  getConfig(): AnimationConfig {
    return this.config
  }

  setParticleCount(count: number | null): void {
    this.countOverride = count
    this.adaptive = count === null
    this.instances = this.glyphs.rebuildLattice(
      this.layout,
      this.targetCount(),
      this.config.seed,
      this.config.jitter,
    )
    this.updateSizeCompensation()
  }

  setSeed(seed: number): void {
    this.config.seed = seed
    this.instances = this.glyphs.rebuildLattice(
      this.layout,
      this.targetCount(),
      seed,
      this.config.jitter,
    )
    this.updateSizeCompensation()
  }

  setAdaptive(enabled: boolean): void {
    this.adaptive = enabled && this.countOverride === null
    this.frameTimes.length = 0
  }

  /* --- transport ---------------------------------------------------------- */

  get isPlaying(): boolean {
    return this.playing
  }

  play(): void {
    this.playing = true
  }

  pause(): void {
    this.playing = false
  }

  toggle(): void {
    this.playing = !this.playing
  }

  reset(): void {
    this.clock = 0
    this.renderer.motionBlur.reset()
    this.lastRenderedTime = -1
  }

  seek(time: number): void {
    this.clock = time
    this.renderer.motionBlur.reset()
    this.lastRenderedTime = -1
  }

  get time(): number {
    return this.clock
  }

  get localTime(): number {
    return this.clock - Math.floor(this.clock / this.timeline.duration) * this.timeline.duration
  }

  /** Jump to the next topology cut. */
  nextState(): void {
    const loops = Math.floor(this.clock / this.timeline.duration)
    const next = this.timeline.nextCue(this.clock)
    this.seek(loops * this.timeline.duration + next + 0.001)
  }

  /* --- frame -------------------------------------------------------------- */

  /** Advance by `dt` seconds of wall time and render. */
  tick(dt: number): void {
    const start = performance.now()
    if (this.playing) this.clock += dt * this.config.animationSpeed
    this.renderAtTime(this.clock, true)
    this.frameMs = performance.now() - start
    this.trackPerformance(dt)
  }

  /**
   * Render the frame for an absolute time. Pure with respect to `time`: the same
   * value always produces the same image (trails excepted — the history is
   * cleared whenever the playhead jumps).
   */
  renderAtTime(time: number, sequential = false): AnimationState {
    if (!sequential) {
      const delta = time - this.lastRenderedTime
      if (this.lastRenderedTime < 0 || delta < 0 || delta > 0.5) {
        this.renderer.motionBlur.reset()
      }
    }
    this.clock = time
    this.lastRenderedTime = time

    const state = this.timeline.evaluate(time, this.layout, this.state)

    if (this.overrides.loopRadius !== 1) state.shapeScale *= this.overrides.loopRadius
    if (this.overrides.formation !== null) {
      // Keep the derived quantities consistent with the forced value so the
      // panel cannot produce a state the timeline could not.
      const f = this.overrides.formation
      state.formation = f
      state.heroScale = 1 + (this.config.heroScale - 1) * f
      state.dimLevel = 1 + (this.config.dimLevel - 1) * f
      state.wobble = this.layout.shapeScale * 0.055 * f
    }
    state.glyphSize *= this.sizeCompensation

    this.glyphs.apply(state, this.layout, this.renderer.pixelHeight)
    this.renderer.render(state.trail)
    return state
  }

  /* --- adaptive quality ---------------------------------------------------- */

  private trackPerformance(dt: number): void {
    if (dt > 0) this.fps = this.fps === 0 ? 1 / dt : this.fps * 0.9 + (1 / dt) * 0.1

    if (!this.adaptive) return
    this.frameTimes.push(this.frameMs)
    if (this.frameTimes.length < 90) return

    const avg = this.frameTimes.reduce((a, b) => a + b, 0) / this.frameTimes.length
    this.frameTimes.length = 0
    if (this.tierCooldown > 0) {
      this.tierCooldown--
      return
    }

    // 20ms average frame cost => we are missing 60fps; shed instances.
    if (avg > 20 && this.tierIndex > 0) {
      this.tierIndex--
      this.applyTier()
    } else if (avg < 9 && this.tierIndex < TIER_ORDER.length - 1) {
      this.tierIndex++
      this.applyTier()
    }
  }

  private applyTier(): void {
    this.tierCooldown = 4
    this.instances = this.glyphs.rebuildLattice(
      this.layout,
      this.targetCount(),
      this.config.seed,
      this.config.jitter,
    )
    this.updateSizeCompensation()
  }

  /** Fewer glyphs => larger glyphs, so apparent coverage barely shifts. */
  private updateSizeCompensation(): void {
    this.sizeCompensation = Math.sqrt(REFERENCE_COUNT / Math.max(this.instances, 1))
  }

  get stats(): ControllerStats {
    return {
      fps: this.fps,
      frameMs: this.frameMs,
      instances: this.instances,
      tier: TIER_ORDER[this.tierIndex],
      time: this.localTime,
      phaseName: this.state.phaseName,
    }
  }
}
