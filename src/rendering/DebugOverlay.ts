import type { AnimationState } from '../animation/AnimationState'
import type { CharacterFieldResult } from '../animation/CharacterField'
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
 * The macro form is now an explicit set of target points rather than an
 * implicit field, so the overlay draws the very data the shader consumes:
 * the same target positions, angles and scales the instances are travelling
 * toward. Never enabled in a final render — main.ts hides the overlay canvas in
 * render mode and the exporter captures the WebGL canvas only.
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
    character: CharacterFieldResult | null,
    flags: OverlayFlags,
  ): void {
    this.clear()
    if (!flags.vectorField && !flags.contour && !flags.density) return
    if (!character) return

    const extent = state.extent
    const cx = layout.centerX
    const cy = layout.centerY

    if (flags.density) this.drawTargets(layout, character, state, cx, cy, extent)
    if (flags.contour) this.drawBounds(layout, character, cx, cy, extent)
    if (flags.vectorField) this.drawAngles(layout, character, state, cx, cy, extent)
  }

  private sx(x: number, layout: CompositionLayout): number {
    return ((x - layout.view.minX) / layout.view.width) * this.canvas.width
  }

  private sy(y: number, layout: CompositionLayout): number {
    return (1 - (y - layout.view.minY) / layout.view.height) * this.canvas.height
  }

  /** Target points, sized by their scale factor and faded by formation. */
  private drawTargets(
    layout: CompositionLayout,
    character: CharacterFieldResult,
    state: AnimationState,
    cx: number,
    cy: number,
    extent: number,
  ): void {
    const alpha = 0.25 + state.formation * 0.6
    for (const t of character.targets) {
      const x = this.sx(cx + (t.x - cx) * extent, layout)
      const y = this.sy(cy + (t.y - cy) * extent, layout)
      const r = 1.5 + t.scale * 2
      this.ctx.fillStyle = `rgba(255,96,40,${alpha})`
      this.ctx.beginPath()
      this.ctx.arc(x, y, r, 0, Math.PI * 2)
      this.ctx.fill()
    }
  }

  /** The character's world ink bounds. */
  private drawBounds(
    layout: CompositionLayout,
    character: CharacterFieldResult,
    cx: number,
    cy: number,
    extent: number,
  ): void {
    const b = character.bounds
    const x0 = this.sx(cx + (b.minX - cx) * extent, layout)
    const x1 = this.sx(cx + (b.maxX - cx) * extent, layout)
    const y0 = this.sy(cy + (b.maxY - cy) * extent, layout)
    const y1 = this.sy(cy + (b.minY - cy) * extent, layout)
    this.ctx.strokeStyle = CSS.peak
    this.ctx.globalAlpha = 0.5
    this.ctx.lineWidth = 1
    this.ctx.strokeRect(x0, y0, x1 - x0, y1 - y0)
    this.ctx.globalAlpha = 1
  }

  /** Per-target stroke direction, as the shader will apply it. */
  private drawAngles(
    layout: CompositionLayout,
    character: CharacterFieldResult,
    state: AnimationState,
    cx: number,
    cy: number,
    extent: number,
  ): void {
    const len = 9
    this.ctx.lineWidth = 1
    this.ctx.strokeStyle = 'rgba(120,220,160,0.75)'
    for (const t of character.targets) {
      const x = this.sx(cx + (t.x - cx) * extent, layout)
      const y = this.sy(cy + (t.y - cy) * extent, layout)
      // Glyph local +Y is its long axis; angle 0 is upright.
      const a = Math.max(-state.maxTilt, Math.min(state.maxTilt, t.angle * state.alignHero))
      const dx = -Math.sin(a) * len
      const dy = -Math.cos(a) * len
      this.ctx.beginPath()
      this.ctx.moveTo(x - dx, y - dy)
      this.ctx.lineTo(x + dx, y + dy)
      this.ctx.stroke()
    }
  }
}
