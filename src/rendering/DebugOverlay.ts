import type { AnimationState } from '../animation/AnimationState'
import type { DensityParams, DensitySample } from '../animation/DensityField'
import { createDensitySample, densityAt, sampleDensity } from '../animation/DensityField'
import { CURVE_SAMPLES, type SCurve, type WarpParams } from '../animation/ShapeField'
import { flowAt, type FlowParams } from '../animation/VectorField'
import type { CompositionLayout } from '../composition/Composition'
import { CSS } from '../config/palette'

export interface OverlayFlags {
  vectorField: boolean
  contour: boolean
  density: boolean
}

/**
 * Development-only visualisations, drawn on a 2D canvas above the WebGL frame.
 *
 * They read the same SCurve instance the renderer uploads to the GPU and the
 * same CPU twins of the shader's maths (DensityField / VectorField), so what is
 * drawn is the field actually being rendered, not a stand-in. Never enabled in
 * a final render: main.ts hides the overlay canvas in render mode and the
 * exporter captures the WebGL canvas only.
 */
export class DebugOverlay {
  private canvas: HTMLCanvasElement
  private ctx: CanvasRenderingContext2D

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('2D context unavailable for the debug overlay')
    this.ctx = ctx
  }

  resize(width: number, height: number): void {
    this.canvas.width = width
    this.canvas.height = height
  }

  clear(): void {
    this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height)
  }

  draw(
    state: AnimationState,
    layout: CompositionLayout,
    curve: SCurve,
    flags: OverlayFlags,
    seedValue: number,
  ): void {
    this.clear()
    if (!flags.vectorField && !flags.contour && !flags.density) return

    const wp: WarpParams = {
      amp: state.warpAmp,
      scale: state.warpScale,
      time: state.warpTime,
      seed: seedValue,
    }
    const dp: DensityParams = {
      compress: state.compress,
      sigma: state.sigma,
      band: state.band,
      formation: state.formation,
    }
    const fl: FlowParams = {
      driftX: state.driftDirX,
      driftY: state.driftDirY,
      flowAlong: state.flowAlong,
      curlAmp: state.curlAmp,
      curlScale: state.curlScale,
      curlTime: state.warpTime,
      seed: seedValue,
    }

    if (flags.density) this.drawDensity(layout, curve, wp, dp)
    if (flags.contour) this.drawCentreline(layout, curve, state)
    if (flags.vectorField) this.drawVectors(layout, curve, wp, dp, fl)
  }

  /* --- projection --------------------------------------------------------- */

  private sx(x: number, layout: CompositionLayout): number {
    return ((x - layout.view.minX) / layout.view.width) * this.canvas.width
  }

  private sy(y: number, layout: CompositionLayout): number {
    return (1 - (y - layout.view.minY) / layout.view.height) * this.canvas.height
  }

  /* --- density: compression lift + hero band -------------------------------- */

  private drawDensity(
    layout: CompositionLayout,
    curve: SCurve,
    wp: WarpParams,
    dp: DensityParams,
  ): void {
    const cols = 88
    const rows = Math.round((cols * layout.view.height) / layout.view.width)
    const cw = this.canvas.width / cols + 1
    const chh = this.canvas.height / rows + 1
    const s: DensitySample = createDensitySample()

    for (let j = 0; j < rows; j++) {
      for (let i = 0; i < cols; i++) {
        const x = layout.view.minX + ((i + 0.5) / cols) * layout.view.width
        const y = layout.view.minY + ((j + 0.5) / rows) * layout.view.height
        sampleDensity(x, y, curve, wp, dp, s)
        const lift = densityAt(s.d, dp)
        if (lift < 0.02 && s.hero < 0.02) continue
        this.ctx.fillStyle =
          s.hero > 0.05
            ? `rgba(255,96,40,${Math.min(s.hero, 1) * 0.5})`
            : `rgba(60,140,255,${lift * 0.42})`
        this.ctx.fillRect(this.sx(x, layout) - cw / 2, this.sy(y, layout) - chh / 2, cw, chh)
      }
    }
  }

  /* --- the S centreline itself ---------------------------------------------- */

  private drawCentreline(
    layout: CompositionLayout,
    curve: SCurve,
    state: AnimationState,
  ): void {
    this.ctx.strokeStyle = CSS.peak
    this.ctx.lineWidth = 1.4
    this.ctx.globalAlpha = 0.35 + state.formation * 0.65
    this.ctx.beginPath()
    for (let i = 0; i < CURVE_SAMPLES; i++) {
      const x = this.sx(curve.data[i * 4], layout)
      const y = this.sy(curve.data[i * 4 + 1], layout)
      if (i === 0) this.ctx.moveTo(x, y)
      else this.ctx.lineTo(x, y)
    }
    this.ctx.stroke()

    // Band edges: where the hero weight falls to 1/e.
    this.ctx.lineWidth = 1
    this.ctx.globalAlpha *= 0.4
    for (const side of [1, -1]) {
      this.ctx.beginPath()
      for (let i = 0; i < CURVE_SAMPLES; i++) {
        const nx = -curve.data[i * 4 + 3]
        const ny = curve.data[i * 4 + 2]
        const x = this.sx(curve.data[i * 4] + nx * state.band * side, layout)
        const y = this.sy(curve.data[i * 4 + 1] + ny * state.band * side, layout)
        if (i === 0) this.ctx.moveTo(x, y)
        else this.ctx.lineTo(x, y)
      }
      this.ctx.stroke()
    }
    this.ctx.globalAlpha = 1
  }

  /* --- vector field ---------------------------------------------------------- */

  private drawVectors(
    layout: CompositionLayout,
    curve: SCurve,
    wp: WarpParams,
    dp: DensityParams,
    fl: FlowParams,
  ): void {
    const cols = 26
    const rows = Math.round((cols * layout.view.height) / layout.view.width)
    const s: DensitySample = createDensitySample()
    const flow = { x: 0, y: 0 }
    const len = (this.canvas.width / cols) * 0.4

    this.ctx.lineWidth = 1
    for (let j = 0; j < rows; j++) {
      for (let i = 0; i < cols; i++) {
        const x = layout.view.minX + ((i + 0.5) / cols) * layout.view.width
        const y = layout.view.minY + ((j + 0.5) / rows) * layout.view.height
        sampleDensity(x, y, curve, wp, dp, s)
        flowAt(s, fl, flow)
        const m = Math.hypot(flow.x, flow.y) || 1
        const px = this.sx(s.px, layout)
        const py = this.sy(s.py, layout)
        const dx = (flow.x / m) * len
        const dy = (-flow.y / m) * len
        this.ctx.strokeStyle = `rgba(120,220,160,${0.25 + s.hero * 0.6})`
        this.ctx.beginPath()
        this.ctx.moveTo(px, py)
        this.ctx.lineTo(px + dx, py + dy)
        this.ctx.stroke()
        this.ctx.fillStyle = `rgba(120,220,160,${0.35 + s.hero * 0.6})`
        this.ctx.fillRect(px + dx - 1.2, py + dy - 1.2, 2.4, 2.4)
      }
    }
  }
}
