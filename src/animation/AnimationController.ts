import type { AspectKey } from '../composition/AspectRatio'
import { ASPECTS } from '../composition/AspectRatio'
import { buildLayout, type CompositionLayout } from '../composition/Composition'
import { QUALITY, REFERENCE_COUNT, type AnimationConfig, type QualityTier } from '../config/animationConfig'
import type { GlyphDefinition } from '../glyph/GlyphDefinition'
import { DEFAULT_GLYPH, glyphHash, glyphKey } from '../glyph/GlyphDefinition'
import { GlyphRenderer } from '../rendering/GlyphRenderer'
import { Renderer } from '../rendering/Renderer'
import { createState, type AnimationState } from './AnimationState'
import {
  assignTargets,
  buildCharacterField,
  type CharacterFieldResult,
} from './CharacterField'
import { PEAK_TIME, Timeline } from './Timeline'

export interface ControllerStats {
  fps: number
  frameMs: number
  instances: number
  targets: number
  tier: QualityTier
  time: number
  phaseName: string
}

const TIER_ORDER: QualityTier[] = ['LOW', 'MEDIUM', 'HIGH']

/**
 * Drives the animation: owns time, composition, quality, the glyph definition
 * and the render call.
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

  private glyph: GlyphDefinition = DEFAULT_GLYPH
  private character: CharacterFieldResult | null = null
  private targetCount = 0
  /** False while assets are being rebuilt; export refuses to start until true. */
  private ready = false

  /** Adaptive quality. Pinned when the user picks a count or during export. */
  private tierIndex = TIER_ORDER.indexOf('HIGH')
  private adaptive = true
  private countOverride: number | null = null
  private frameTimes: number[] = []
  private tierCooldown = 0
  private pendingTier: number | null = null

  private fps = 0
  private frameMs = 0
  private instances = 0
  private sizeCompensation = 1

  /**
   * Live overrides from the debug panel, applied on top of the timeline's
   * result *before* the uniforms are pushed, so a slider takes effect on the
   * same frame it is moved. null means "let the timeline drive it".
   */
  readonly overrides: {
    extent: number
    formation: number | null
  } = { extent: 1, formation: null }

  constructor(renderer: Renderer, glyphs: GlyphRenderer, config: AnimationConfig) {
    this.renderer = renderer
    this.glyphs = glyphs
    this.config = config
    this.timeline = new Timeline(config)
    this.layout = buildLayout(this.aspect, config.overscan)
    this.rebuild()
    this.ready = true
  }

  /* --- glyph -------------------------------------------------------------- */

  getGlyph(): GlyphDefinition {
    return this.glyph
  }

  get isReady(): boolean {
    return this.ready
  }

  get characterInfo(): CharacterFieldResult['info'] | null {
    return this.character?.info ?? null
  }

  /** The macro-character target set, for the debug overlay. */
  get characterField(): CharacterFieldResult | null {
    return this.character
  }

  /**
   * Install a new character. The caller is responsible for having loaded the
   * font first; this call is synchronous and atomic — the atlas and the target
   * field are both replaced before the next frame renders, so a frame can never
   * show a new glyph against the old macro shape.
   */
  setGlyph(def: GlyphDefinition): void {
    this.ready = false
    try {
      this.glyphs.setGlyph(def)
      this.glyph = def
      this.rebuildTargets()
      this.ready = true
    } catch (err) {
      this.ready = true
      throw err
    }
    this.lastRenderedTime = -1
  }

  /* --- composition -------------------------------------------------------- */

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

  /** Recompute layout, resize the surface, regenerate the lattice and targets. */
  rebuild(): void {
    this.layout = buildLayout(this.aspect, this.config.overscan)

    const preset = ASPECTS[this.aspect]
    this.renderer.setRenderSize(preset.width, preset.height)
    this.renderer.frame(this.layout)

    this.instances = this.glyphs.rebuildLattice(
      this.layout,
      this.targetInstanceCount(),
      this.config.seed,
      this.config.jitter,
    )
    this.updateSizeCompensation()
    this.rebuildTargets()
    this.lastRenderedTime = -1
  }

  /**
   * Regenerate the macro-character targets and their assignment.
   *
   * Runs only when the character, font, seed, aspect or instance count changes
   * — never per frame. Assignment is baked against the drift offset at peak
   * formation, so travel is shortest exactly where the character is readable.
   */
  rebuildTargets(): void {
    const heroHeight = this.config.glyphSize * this.sizeCompensation * this.config.heroScale
    const spacing = Math.max(heroHeight * this.config.targetSpacing, 1e-4)

    try {
      this.character = buildCharacterField({
        def: this.glyph,
        extentHeight: this.layout.charHeight,
        maxWidth: this.layout.charMaxWidth,
        centerX: this.layout.centerX,
        centerY: this.layout.centerY,
        spacing,
        maxTargets: Math.floor(this.instances * this.config.maxTargetFraction),
        seed: this.config.seed ^ glyphHash(this.glyph),
        maxTilt: this.config.maxTilt,
      })
    } catch (err) {
      this.character = null
      this.targetCount = 0
      this.glyphs.field.clearTargets()
      throw err
    }

    // Assignment happens in the frame the character is readable, so instance
    // positions are evaluated with the drift offset they will actually have.
    const drift = this.timeline.driftAt(PEAK_TIME)
    const base = this.glyphs.field.basePositions
    const domain = this.layout.domain
    const positions = new Float32Array(this.instances * 2)
    for (let i = 0; i < this.instances; i++) {
      let x = base[i * 2] + drift.x
      let y = base[i * 2 + 1] + drift.y
      x = domain.minX + mod(x - domain.minX, domain.width)
      y = domain.minY + mod(y - domain.minY, domain.height)
      positions[i * 2] = x
      positions[i * 2 + 1] = y
    }

    const assignment = assignTargets({
      positions,
      count: this.instances,
      domain,
      targets: this.character.targets,
    })

    this.glyphs.field.clearTargets()
    let assigned = 0
    for (let i = 0; i < this.instances; i++) {
      const ti = assignment[i]
      if (ti < 0) continue
      const t = this.character.targets[ti]
      this.glyphs.field.setTarget(i, t.x, t.y, 1, t.angle, t.scale, t.wave)
      assigned++
    }
    this.glyphs.field.markTargetsDirty()
    this.glyphs.setCharacterCenter(this.layout.centerX, this.layout.centerY)
    this.targetCount = assigned
  }

  private targetInstanceCount(): number {
    const base = this.countOverride ?? QUALITY[TIER_ORDER[this.tierIndex]]
    return Math.round(base * this.layout.countScale)
  }

  /* --- configuration ------------------------------------------------------- */

  setConfig(config: AnimationConfig): void {
    this.config = config
  }

  getConfig(): AnimationConfig {
    return this.config
  }

  setParticleCount(count: number | null): void {
    this.countOverride = count
    this.adaptive = count === null
    this.instances = this.glyphs.rebuildLattice(
      this.layout,
      this.targetInstanceCount(),
      this.config.seed,
      this.config.jitter,
    )
    this.updateSizeCompensation()
    this.rebuildTargets()
  }

  setSeed(seed: number): void {
    this.config.seed = seed
    this.instances = this.glyphs.rebuildLattice(
      this.layout,
      this.targetInstanceCount(),
      seed,
      this.config.jitter,
    )
    this.updateSizeCompensation()
    this.rebuildTargets()
  }

  setAdaptive(enabled: boolean): void {
    this.adaptive = enabled && this.countOverride === null
    this.frameTimes.length = 0
  }

  /* --- transport ----------------------------------------------------------- */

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

  nextState(): void {
    const loops = Math.floor(this.clock / this.timeline.duration)
    const next = this.timeline.nextCue(this.clock)
    this.seek(loops * this.timeline.duration + next + 0.001)
  }

  /* --- frame --------------------------------------------------------------- */

  /**
   * Advance by `dt` seconds of wall time and render.
   *
   * `dt` is clamped by the caller; a tab switch or a long stall must not be
   * integrated as one enormous step or the field lurches on return.
   */
  tick(dt: number): void {
    const start = performance.now()
    if (this.playing) this.clock += dt * this.config.animationSpeed
    this.renderAtTime(this.clock, true)
    this.frameMs = performance.now() - start
    this.trackPerformance(dt)
  }

  /**
   * Render the frame for an absolute time. Pure with respect to `time`: the
   * same value always produces the same image.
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

    if (this.overrides.formation !== null) state.formation = this.overrides.formation
    if (this.overrides.extent !== 1) state.extent *= this.overrides.extent
    state.glyphSize *= this.sizeCompensation

    this.glyphs.apply(state, this.layout, this.renderer.pixelHeight)
    this.renderer.render(0)
    return state
  }

  /* --- adaptive quality ----------------------------------------------------- */

  private trackPerformance(dt: number): void {
    if (dt > 0) this.fps = this.fps === 0 ? 1 / dt : this.fps * 0.9 + (1 / dt) * 0.1

    // A tier change rebuilds the lattice and every target, which is far too
    // much work to do mid-formation — and it would visibly reshuffle the
    // character. Defer until the field is back at baseline.
    if (this.pendingTier !== null && this.canRebuildNow()) {
      this.tierIndex = this.pendingTier
      this.pendingTier = null
      this.applyTier()
      return
    }

    if (!this.adaptive) return
    this.frameTimes.push(this.frameMs)
    if (this.frameTimes.length < 90) return

    const avg = this.frameTimes.reduce((a, b) => a + b, 0) / this.frameTimes.length
    this.frameTimes.length = 0
    if (this.tierCooldown > 0) {
      this.tierCooldown--
      return
    }

    if (avg > 20 && this.tierIndex > 0) this.pendingTier = this.tierIndex - 1
    else if (avg < 9 && this.tierIndex < TIER_ORDER.length - 1) this.pendingTier = this.tierIndex + 1
  }

  /** Only safe while the character is fully dissolved. */
  private canRebuildNow(): boolean {
    return this.state.formation < 0.001
  }

  private applyTier(): void {
    this.tierCooldown = 4
    this.instances = this.glyphs.rebuildLattice(
      this.layout,
      this.targetInstanceCount(),
      this.config.seed,
      this.config.jitter,
    )
    this.updateSizeCompensation()
    this.rebuildTargets()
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
      targets: this.targetCount,
      tier: TIER_ORDER[this.tierIndex],
      time: this.localTime,
      phaseName: this.state.phaseName,
    }
  }

  get glyphLabel(): string {
    return glyphKey(this.glyph)
  }
}

const mod = (a: number, n: number): number => ((a % n) + n) % n
