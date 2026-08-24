import * as THREE from 'three'
import type { AnimationState } from '../animation/AnimationState'
import { GlyphField } from '../animation/GlyphField'
import type { CompositionLayout } from '../composition/Composition'
import { pixelsPerUnit } from '../composition/Composition'
import { LUMA } from '../config/palette'
import type { GlyphDefinition } from '../glyph/GlyphDefinition'
import { DEFAULT_GLYPH } from '../glyph/GlyphDefinition'
import { GlyphAtlasCache, type GlyphAtlas } from './GlyphAtlas'
import { GLYPH_FRAG, GLYPH_VERT } from './GlyphShader'

export type BlendMode = 'max' | 'normal'

/**
 * Owns the instanced draw and the small-glyph atlas.
 *
 * One InstancedBufferGeometry, one RawShaderMaterial, one draw call for the
 * whole field, whatever the character is.
 *
 * Blending defaults to MAX. It is order-independent (so no per-frame depth sort
 * and no non-determinism) and cannot blow out where glyphs meet. It is not
 * doing any work to hide overlap — at reference density the baseline field has
 * essentially none.
 */
export class GlyphRenderer {
  readonly field: GlyphField
  readonly mesh: THREE.Mesh
  readonly material: THREE.RawShaderMaterial

  private uniforms: Record<string, THREE.IUniform>
  private atlasCache = new GlyphAtlasCache()
  private atlas: GlyphAtlas

  constructor(capacity: number, def: GlyphDefinition = DEFAULT_GLYPH) {
    this.field = new GlyphField(capacity)
    this.atlas = this.atlasCache.get(def)

    this.uniforms = {
      uTime: { value: 0 },
      uDomainMin: { value: new THREE.Vector2() },
      uDomainSize: { value: new THREE.Vector2(1, 1) },
      uDrift: { value: new THREE.Vector2() },
      uDriftDir: { value: new THREE.Vector2(0, 1) },

      uFormation: { value: 0 },
      uWaveDelay: { value: 0.1 },
      uCharCenter: { value: new THREE.Vector2() },
      uExtent: { value: 1 },
      uPosSpan: { value: new THREE.Vector4(0, 1, 0.05, 0.9) },
      uScaleSpan: { value: new THREE.Vector4(0.2, 1, 0.3, 1) },

      uWarpAmp: { value: 0.075 },
      uWarpScale: { value: 0.62 },
      uWarpTime: { value: 0 },
      uCurlAmp: { value: 0.16 },
      uCurlScale: { value: 0.9 },

      uBaseSize: { value: 0.05 },
      uHeroScale: { value: 1.7 },
      uSizeVar: { value: 0.26 },
      uAlignBase: { value: 0.1 },
      uAlignHero: { value: 0.62 },
      uRotChaos: { value: 0.5 },
      uRotFieldScale: { value: 0.8 },
      uRotJitter: { value: 0.24 },
      uMaxTilt: { value: 0.7 },
      uDimLevel: { value: 0.44 },
      uBrightness: { value: 1 },
      uBrightVar: { value: 0.11 },
      uHeroBright: { value: 1 },
      uOpacity: { value: 1 },
      uPxPerUnit: { value: 600 },
      uDilateRef: { value: 5 },
      uGlyphAspect: { value: this.atlas.aspect },
      uSeed: { value: 0 },

      uGlyph: { value: this.atlas.texture },
      uLumaFloor: { value: LUMA.floor },
      uLumaPeak: { value: LUMA.peak },
      uAA: { value: 1.0 },
    }

    this.material = new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3,
      vertexShader: GLYPH_VERT,
      fragmentShader: GLYPH_FRAG,
      uniforms: this.uniforms,
      transparent: true,
      depthTest: false,
      depthWrite: false,
    })
    this.setBlendMode('max')

    this.mesh = new THREE.Mesh(this.field.geometry, this.material)
    this.mesh.frustumCulled = false
    this.mesh.renderOrder = 1
  }

  get currentAtlas(): GlyphAtlas {
    return this.atlas
  }

  get glyphPreview(): HTMLCanvasElement {
    return this.atlas.preview
  }

  /**
   * Swap the small-glyph atlas. The aspect uniform moves with it — a constant
   * ratio would squeeze an I and stretch a W.
   */
  setGlyph(def: GlyphDefinition, dilate = 0): GlyphAtlas {
    const next = this.atlasCache.get(def, dilate)
    this.atlas = next
    this.uniforms.uGlyph.value = next.texture
    this.uniforms.uGlyphAspect.value = next.aspect
    return next
  }

  setBlendMode(mode: BlendMode): void {
    this.material.blending = THREE.CustomBlending
    if (mode === 'max') {
      this.material.blendEquation = THREE.MaxEquation
      this.material.blendSrc = THREE.OneFactor
      this.material.blendDst = THREE.OneFactor
      this.material.blendEquationAlpha = THREE.MaxEquation
      this.material.blendSrcAlpha = THREE.OneFactor
      this.material.blendDstAlpha = THREE.OneFactor
    } else {
      // Premultiplied source-over.
      this.material.blendEquation = THREE.AddEquation
      this.material.blendSrc = THREE.OneFactor
      this.material.blendDst = THREE.OneMinusSrcAlphaFactor
      this.material.blendEquationAlpha = THREE.AddEquation
      this.material.blendSrcAlpha = THREE.OneFactor
      this.material.blendDstAlpha = THREE.OneMinusSrcAlphaFactor
    }
    this.material.needsUpdate = true
  }

  /** Centre the macro character contracts toward. */
  setCharacterCenter(x: number, y: number): void {
    ;(this.uniforms.uCharCenter.value as THREE.Vector2).set(x, y)
  }

  rebuildLattice(layout: CompositionLayout, count: number, seed: number, jitter: number): number {
    const realised = this.field.build(layout.domain, count, seed, jitter)
    const u = this.uniforms
    ;(u.uDomainMin.value as THREE.Vector2).set(layout.domain.minX, layout.domain.minY)
    ;(u.uDomainSize.value as THREE.Vector2).set(layout.domain.width, layout.domain.height)
    u.uSeed.value = (seed % 997) * 0.137
    return realised
  }

  /** Push one frame of animated state into the uniforms. No allocation. */
  apply(state: AnimationState, layout: CompositionLayout, pixelHeight: number): void {
    const u = this.uniforms
    u.uTime.value = state.time
    ;(u.uDrift.value as THREE.Vector2).set(state.driftX, state.driftY)
    ;(u.uDriftDir.value as THREE.Vector2).set(state.driftDirX, state.driftDirY)

    u.uFormation.value = state.formation
    u.uWaveDelay.value = state.waveDelay
    u.uExtent.value = state.extent
    ;(u.uPosSpan.value as THREE.Vector4).set(
      state.posSpan[0],
      state.posSpan[1],
      state.rotSpan[0],
      state.rotSpan[1],
    )
    ;(u.uScaleSpan.value as THREE.Vector4).set(
      state.scaleSpan[0],
      state.scaleSpan[1],
      state.brightSpan[0],
      state.brightSpan[1],
    )

    u.uWarpAmp.value = state.warpAmp
    u.uWarpScale.value = state.warpScale
    u.uWarpTime.value = state.warpTime
    u.uCurlAmp.value = state.curlAmp
    u.uCurlScale.value = state.curlScale

    u.uBaseSize.value = state.glyphSize
    u.uHeroScale.value = state.heroScale
    u.uSizeVar.value = state.sizeVariance
    u.uAlignBase.value = state.alignBase
    u.uAlignHero.value = state.alignHero
    u.uRotChaos.value = state.rotChaos
    u.uRotJitter.value = state.rotJitter
    u.uMaxTilt.value = state.maxTilt
    u.uDimLevel.value = state.dimLevel
    u.uBrightness.value = state.brightness
    u.uBrightVar.value = state.brightVariance
    u.uHeroBright.value = state.heroBrightness
    u.uOpacity.value = state.opacity

    u.uPxPerUnit.value = pixelsPerUnit(layout, pixelHeight)
  }

  setUniform(name: string, value: number): void {
    const u = this.uniforms[name]
    if (u) u.value = value
  }

  dispose(): void {
    this.material.dispose()
    this.field.dispose()
    this.atlasCache.dispose()
  }
}
