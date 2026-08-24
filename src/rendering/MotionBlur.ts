import * as THREE from 'three'
import { LUMA } from '../config/palette'

/**
 * Temporal trail pass.
 *
 * A decayed copy of the previous frame is laid down before the glyphs are drawn
 * with MAX blending, so bright glyphs leave a short streak. It is used as an
 * accent during the acceleration phase only — at strength 0 the pass is bypassed
 * entirely and the glyphs render straight to the canvas, which keeps the default
 * path free of frame-to-frame state and therefore exactly reproducible.
 *
 * Frame-sequential export drives frames in order from t=0, so trails are
 * deterministic there too; only random-access seeking will differ, and
 * AnimationController.renderAtTime clears the history when it detects a jump.
 */
export class MotionBlur {
  private targets: THREE.WebGLRenderTarget[] = []
  private index = 0
  private decayScene: THREE.Scene
  private decayQuad: THREE.Mesh
  private decayMaterial: THREE.RawShaderMaterial
  private blitScene: THREE.Scene
  private blitMaterial: THREE.MeshBasicMaterial
  private camera: THREE.OrthographicCamera
  private width = 1
  private height = 1
  private dirty = true

  constructor() {
    this.camera = new THREE.OrthographicCamera(-0.5, 0.5, 0.5, -0.5, 0, 1)

    this.decayMaterial = new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3,
      uniforms: {
        uPrev: { value: null },
        uDecay: { value: 0.0 },
        uFloor: { value: LUMA.background },
      },
      vertexShader: /* glsl */ `
        precision highp float;
        in vec3 position; in vec2 uv;
        uniform mat4 modelViewMatrix; uniform mat4 projectionMatrix;
        out vec2 vUv;
        void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }
      `,
      fragmentShader: /* glsl */ `
        precision highp float;
        in vec2 vUv;
        uniform sampler2D uPrev;
        uniform float uDecay;
        uniform float uFloor;
        out vec4 fragColor;
        void main(){
          vec3 prev = texture(uPrev, vUv).rgb;
          // Decay toward the backdrop, never below it, so trails fade cleanly.
          vec3 c = max(vec3(uFloor), prev * uDecay);
          fragColor = vec4(c, 1.0);
        }
      `,
      depthTest: false,
      depthWrite: false,
    })

    const quad = new THREE.PlaneGeometry(1, 1)
    this.decayQuad = new THREE.Mesh(quad, this.decayMaterial)
    this.decayQuad.frustumCulled = false
    this.decayScene = new THREE.Scene()
    this.decayScene.add(this.decayQuad)

    this.blitMaterial = new THREE.MeshBasicMaterial({ depthTest: false, depthWrite: false })
    const blitQuad = new THREE.Mesh(quad, this.blitMaterial)
    blitQuad.frustumCulled = false
    this.blitScene = new THREE.Scene()
    this.blitScene.add(blitQuad)
  }

  setSize(width: number, height: number): void {
    if (this.width === width && this.height === height && this.targets.length === 2) return
    this.width = width
    this.height = height
    for (const t of this.targets) t.dispose()
    this.targets = [0, 1].map(
      () =>
        new THREE.WebGLRenderTarget(width, height, {
          minFilter: THREE.LinearFilter,
          magFilter: THREE.LinearFilter,
          format: THREE.RGBAFormat,
          type: THREE.UnsignedByteType,
          depthBuffer: false,
          stencilBuffer: false,
        }),
    )
    this.dirty = true
  }

  /** Discard accumulated history — call on seek, resize or aspect change. */
  reset(): void {
    this.dirty = true
  }

  /**
   * Render one frame with trails. Returns true if the pass ran; when it returns
   * false the caller should render directly to the canvas.
   */
  render(
    renderer: THREE.WebGLRenderer,
    scene: THREE.Scene,
    camera: THREE.Camera,
    strength: number,
    clearColor: number,
  ): boolean {
    if (strength <= 0.001 || this.targets.length !== 2) return false

    const current = this.targets[this.index]
    const previous = this.targets[1 - this.index]

    renderer.setRenderTarget(current)
    renderer.setClearColor(clearColor, 1)
    renderer.clear(true, true, true)

    if (!this.dirty) {
      this.decayMaterial.uniforms.uPrev.value = previous.texture
      // strength 0..1 -> decay 0.55..0.94; higher strength = longer trail.
      this.decayMaterial.uniforms.uDecay.value = 0.55 + Math.min(strength, 1) * 0.39
      renderer.render(this.decayScene, this.camera)
    }
    this.dirty = false

    renderer.render(scene, camera)

    renderer.setRenderTarget(null)
    this.blitMaterial.map = current.texture
    this.blitMaterial.needsUpdate = true
    renderer.render(this.blitScene, this.camera)

    this.index = 1 - this.index
    return true
  }

  dispose(): void {
    for (const t of this.targets) t.dispose()
    this.targets = []
    this.decayMaterial.dispose()
    this.blitMaterial.dispose()
    ;(this.decayQuad.geometry as THREE.BufferGeometry).dispose()
  }
}
