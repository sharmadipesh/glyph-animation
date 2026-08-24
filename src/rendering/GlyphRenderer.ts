import * as THREE from 'three'
import type { AnimationState } from '../animation/AnimationState'
import { GlyphField } from '../animation/GlyphField'
import { SCurve } from '../animation/ShapeField'
import type { CompositionLayout } from '../composition/Composition'
import { pixelsPerUnit } from '../composition/Composition'
import { LUMA } from '../config/palette'
import { buildGlyphAtlas, GLYPH_ASPECT } from './GlyphAtlas'
import { GLYPH_FRAG, GLYPH_VERT } from './GlyphShader'

export type BlendMode = 'max' | 'normal'

/**
 * Owns the instanced draw and the capital-S centreline.
 *
 * One InstancedBufferGeometry, one RawShaderMaterial, one draw call for the
 * whole field. The centreline polyline is rebuilt on the CPU each frame by
 * SCurve and uploaded as a small float texture, so the vertex shader can find
 * its nearest point without any shape maths of its own.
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
  readonly curve: SCurve
  readonly glyphPreview: HTMLCanvasElement

  private uniforms: Record<string, THREE.IUniform>

  constructor(capacity: number, strokeWeight = 0.19) {
    this.field = new GlyphField(capacity)
    this.curve = new SCurve()
    const atlas = buildGlyphAtlas(strokeWeight)
    this.glyphPreview = atlas.preview

    this.uniforms = {
      uTime: { value: 0 },
      uDomainMin: { value: new THREE.Vector2() },
      uDomainSize: { value: new THREE.Vector2(1, 1) },
      uDrift: { value: new THREE.Vector2() },
      uDriftDir: { value: new THREE.Vector2(0, 1) },

      uCurve: { value: this.curve.texture },
      uFormation: { value: 0 },
      uCompress: { value: 0.44 },
      uSigma: { value: 0.5 },
      uBand: { value: 0.115 },

      uWarpAmp: { value: 0.075 },
      uWarpScale: { value: 0.62 },
      uWarpTime: { value: 0 },
      uCurlAmp: { value: 0.16 },
      uCurlScale: { value: 0.9 },
      uFlowAlong: { value: 0.6 },

      uBaseSize: { value: 0.052 },
      uHeroScale: { value: 1.85 },
      uSizeVar: { value: 0.22 },
      uAlignBase: { value: 0.1 },
      uAlignHero: { value: 0.66 },
      uRotChaos: { value: 0.65 },
      uRotFieldScale: { value: 0.8 },
      uRotJitter: { value: 0.24 },
      uMaxTilt: { value: 0.7 },
      uDimLevel: { value: 0.55 },
      uBrightness: { value: 1 },
      uBrightVar: { value: 0.11 },
      uOpacity: { value: 1 },
      uSmear: { value: 0 },
      uPxPerUnit: { value: 600 },
      uDilateRef: { value: 5 },
      uGlyphAspect: { value: GLYPH_ASPECT },
      uSeed: { value: 0 },

      uGlyph: { value: atlas.texture },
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

  setGlyphStroke(strokeWeight: number): void {
    this.uniforms.uGlyph.value = buildGlyphAtlas(strokeWeight).texture
  }

  rebuildLattice(
    layout: CompositionLayout,
    count: number,
    seed: number,
    jitter: number,
  ): number {
    const realised = this.field.build(layout.domain, count, seed, jitter)
    const u = this.uniforms
    ;(u.uDomainMin.value as THREE.Vector2).set(layout.domain.minX, layout.domain.minY)
    ;(u.uDomainSize.value as THREE.Vector2).set(layout.domain.width, layout.domain.height)
    u.uSeed.value = (seed % 997) * 0.137
    return realised
  }

  /** Push one frame of animated state into the uniforms and rebuild the S curve. */
  apply(state: AnimationState, layout: CompositionLayout, pixelHeight: number): void {
    this.curve.update({
      centerX: state.centerX,
      centerY: state.centerY,
      scale: state.shapeScale,
      stretchX: state.shapeStretchX,
      stretchY: state.shapeStretchY,
      rot: state.shapeRot,
      wobble: state.wobble,
      phase: state.wobblePhase,
    })

    const u = this.uniforms
    u.uTime.value = state.time
    ;(u.uDrift.value as THREE.Vector2).set(state.driftX, state.driftY)
    ;(u.uDriftDir.value as THREE.Vector2).set(state.driftDirX, state.driftDirY)

    u.uFormation.value = state.formation
    u.uCompress.value = state.compress
    u.uSigma.value = state.sigma
    u.uBand.value = state.band

    u.uWarpAmp.value = state.warpAmp
    u.uWarpScale.value = state.warpScale
    u.uWarpTime.value = state.warpTime
    u.uCurlAmp.value = state.curlAmp
    u.uCurlScale.value = state.curlScale
    u.uFlowAlong.value = state.flowAlong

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
    u.uOpacity.value = state.opacity
    u.uSmear.value = state.smear

    u.uPxPerUnit.value = pixelsPerUnit(layout, pixelHeight)
  }

  setUniform(name: string, value: number): void {
    const u = this.uniforms[name]
    if (u) u.value = value
  }

  dispose(): void {
    this.material.dispose()
    this.field.dispose()
    this.curve.texture.dispose()
  }
}
