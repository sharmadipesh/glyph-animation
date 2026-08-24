import * as THREE from 'three'
import type { CompositionLayout } from '../composition/Composition'
import { PALETTE } from '../config/palette'
import { MotionBlur } from './MotionBlur'

/**
 * WebGL surface, orthographic framing and the trail pass.
 *
 * Colour management is disabled: the palette is authored as literal sRGB hex
 * values and must land on screen untouched. There is no tone mapping, no
 * lighting and no perspective — Three.js is being used purely as a GPU
 * rasteriser for a 2D procedural system.
 */
export class Renderer {
  readonly renderer: THREE.WebGLRenderer
  readonly scene: THREE.Scene
  readonly camera: THREE.OrthographicCamera
  readonly canvas: HTMLCanvasElement
  readonly motionBlur: MotionBlur

  /** Backing-store size in device pixels. */
  pixelWidth = 1
  pixelHeight = 1

  constructor(canvas: HTMLCanvasElement) {
    THREE.ColorManagement.enabled = false

    this.canvas = canvas
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: false, // the glyph SDF antialiases itself, far more cheaply
      alpha: false,
      powerPreference: 'high-performance',
      preserveDrawingBuffer: true, // required for frame grabs during export
    })
    this.renderer.outputColorSpace = THREE.LinearSRGBColorSpace
    this.renderer.toneMapping = THREE.NoToneMapping
    this.renderer.setClearColor(PALETTE.background, 1)
    this.renderer.autoClear = false

    this.scene = new THREE.Scene()
    this.camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 10)
    this.camera.position.z = 1

    this.motionBlur = new MotionBlur()
  }

  get capabilities(): { maxTextureSize: number; isWebGL2: boolean } {
    return {
      maxTextureSize: this.renderer.capabilities.maxTextureSize,
      isWebGL2: this.renderer.capabilities.isWebGL2,
    }
  }

  /**
   * Set the exact backing-store resolution. Export forces 1920x1080 / 1080x1920;
   * on screen the canvas is scaled with CSS to fit the window, so the rendered
   * composition is identical to the exported one.
   */
  setRenderSize(pixelWidth: number, pixelHeight: number): void {
    this.pixelWidth = Math.max(2, Math.round(pixelWidth))
    this.pixelHeight = Math.max(2, Math.round(pixelHeight))
    this.renderer.setPixelRatio(1)
    this.renderer.setSize(this.pixelWidth, this.pixelHeight, false)
    this.motionBlur.setSize(this.pixelWidth, this.pixelHeight)
  }

  /** Frame the camera on the layout's visible rect. The camera never moves. */
  frame(layout: CompositionLayout): void {
    const v = layout.view
    this.camera.left = v.minX
    this.camera.right = v.maxX
    this.camera.top = v.maxY
    this.camera.bottom = v.minY
    this.camera.updateProjectionMatrix()
    this.motionBlur.reset()
  }

  render(trail: number): void {
    const used = this.motionBlur.render(
      this.renderer,
      this.scene,
      this.camera,
      trail,
      PALETTE.background,
    )
    if (!used) {
      this.renderer.setRenderTarget(null)
      this.renderer.setClearColor(PALETTE.background, 1)
      this.renderer.clear(true, true, true)
      this.renderer.render(this.scene, this.camera)
    }
  }

  dispose(): void {
    this.motionBlur.dispose()
    this.renderer.dispose()
  }
}
