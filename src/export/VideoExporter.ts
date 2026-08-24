import type { AnimationController } from '../animation/AnimationController'
import { ASPECTS, type AspectKey } from '../composition/AspectRatio'
import type { Renderer } from '../rendering/Renderer'

export interface ExportOptions {
  aspect: AspectKey
  fps: number
  duration: number
  bitrate: number
}

export interface ExportProgress {
  frame: number
  totalFrames: number
  fraction: number
}

/**
 * Two export paths, because they solve different problems.
 *
 * 1. `record` — MediaRecorder, wall-clock paced.
 *    MediaRecorder timestamps frames by real time. Stepping a virtual clock and
 *    calling requestFrame() therefore produces a file whose duration is however
 *    long the encode took, not the animation's length (measured: 1s of
 *    animation came out as a 3.1s file). So this path plays the animation at
 *    true speed and lets captureStream(fps) sample it. The result is correctly
 *    timed, and because renderAtTime is pure the content is still reproducible
 *    for a given seed.
 *
 * 2. `captureFrames` — deterministic frame stepping.
 *    Renders exactly `duration * fps` frames at t = frame/fps with no reliance
 *    on wall time, and hands each finished canvas to a callback. This is the
 *    frame-exact path: `writePngSequence` uses it to emit a numbered sequence
 *    for ffmpeg, and it is the hook a WebCodecs VideoEncoder would attach to,
 *    since that API accepts explicit per-frame timestamps.
 */
export class VideoExporter {
  private controller: AnimationController
  private renderer: Renderer
  private cancelled = false
  private running = false

  constructor(controller: AnimationController, renderer: Renderer) {
    this.controller = controller
    this.renderer = renderer
  }

  get isRunning(): boolean {
    return this.running
  }

  cancel(): void {
    this.cancelled = true
  }

  static supportedMimeType(): string | null {
    const candidates = [
      'video/webm;codecs=vp9',
      'video/webm;codecs=vp8',
      'video/webm',
      'video/mp4',
    ]
    for (const type of candidates) {
      if (typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(type)) return type
    }
    return null
  }

  /** True when a WebCodecs encoder could be driven from `captureFrames`. */
  static hasWebCodecs(): boolean {
    return typeof (globalThis as { VideoEncoder?: unknown }).VideoEncoder !== 'undefined'
  }

  /** True when a PNG sequence can be written straight to a folder. */
  static hasDirectoryPicker(): boolean {
    return typeof (globalThis as { showDirectoryPicker?: unknown }).showDirectoryPicker === 'function'
  }

  private beginOffscreen(aspect: AspectKey): () => void {
    const previousAspect = this.controller.getAspect()
    const wasPlaying = this.controller.isPlaying
    this.controller.pause()
    // A changing instance count mid-capture would break reproducibility.
    this.controller.setAdaptive(false)
    this.controller.setAspect(aspect)
    if (previousAspect === aspect) this.controller.rebuild()
    this.controller.reset()
    return () => {
      this.controller.setAspect(previousAspect)
      this.controller.setAdaptive(true)
      this.controller.reset()
      if (wasPlaying) this.controller.play()
    }
  }

  /**
   * Render every frame of the cycle in order at exact times, invoking `onFrame`
   * once the canvas holds that frame. Yields to the event loop so the page stays
   * responsive.
   */
  async captureFrames(
    options: ExportOptions,
    onFrame: (frame: number, total: number) => void | Promise<void>,
  ): Promise<number> {
    const total = Math.round(options.duration * options.fps)
    const restore = this.beginOffscreen(options.aspect)
    let written = 0
    try {
      for (let frame = 0; frame < total; frame++) {
        if (this.cancelled) break
        // Sequential stepping keeps the trail pass deterministic too.
        this.controller.renderAtTime(frame / options.fps, true)
        await onFrame(frame, total)
        written++
        if ((frame & 3) === 0) await new Promise((r) => setTimeout(r, 0))
      }
    } finally {
      restore()
    }
    return written
  }

  /**
   * Encode the cycle to a WebM blob at true speed.
   *
   * Playback is driven from performance.now() rather than a fixed step so the
   * recorder's own timestamps line up with the animation's timeline.
   */
  async record(
    options: ExportOptions,
    onProgress?: (p: ExportProgress) => void,
  ): Promise<Blob | null> {
    const mimeType = VideoExporter.supportedMimeType()
    if (!mimeType) throw new Error('No MediaRecorder codec available in this browser')
    if (this.running) return null
    // Never silently fall back to another face: if the glyph assets are not
    // installed, the export would not be the thing the user is looking at.
    if (!this.controller.isReady) {
      throw new Error('Glyph assets are still loading — export aborted')
    }

    this.running = true
    this.cancelled = false

    const previousAspect = this.controller.getAspect()
    const wasPlaying = this.controller.isPlaying
    const previousSpeed = this.controller.getConfig().animationSpeed

    this.controller.pause()
    this.controller.setAdaptive(false)
    this.controller.setAspect(options.aspect)
    if (previousAspect === options.aspect) this.controller.rebuild()
    this.controller.getConfig().animationSpeed = 1
    this.controller.reset()
    this.controller.renderAtTime(0, true)

    const stream = this.renderer.canvas.captureStream(options.fps)
    const chunks: Blob[] = []
    const recorder = new MediaRecorder(stream, {
      mimeType,
      videoBitsPerSecond: options.bitrate,
    })
    recorder.ondataavailable = (e) => {
      if (e.data.size > 0) chunks.push(e.data)
    }
    const finished = new Promise<void>((resolve) => {
      recorder.onstop = () => resolve()
    })

    const totalFrames = Math.round(options.duration * options.fps)

    try {
      recorder.start()
      const start = performance.now()
      await new Promise<void>((resolve) => {
        const step = () => {
          const elapsed = (performance.now() - start) / 1000
          if (this.cancelled || elapsed >= options.duration) {
            // Land exactly on the final frame so the loop closes cleanly.
            this.controller.renderAtTime(options.duration, true)
            resolve()
            return
          }
          this.controller.renderAtTime(elapsed, true)
          onProgress?.({
            frame: Math.min(totalFrames, Math.round(elapsed * options.fps) + 1),
            totalFrames,
            fraction: elapsed / options.duration,
          })
          requestAnimationFrame(step)
        }
        requestAnimationFrame(step)
      })
      // Let the recorder sample the last frame before it shuts down.
      await new Promise((r) => setTimeout(r, 1000 / options.fps + 60))
    } finally {
      if (recorder.state !== 'inactive') recorder.stop()
      await finished
      for (const track of stream.getTracks()) track.stop()

      this.controller.getConfig().animationSpeed = previousSpeed
      this.controller.setAspect(previousAspect)
      this.controller.setAdaptive(true)
      this.controller.reset()
      if (wasPlaying) this.controller.play()
      this.running = false
    }

    if (this.cancelled) return null
    return new Blob(chunks, { type: mimeType })
  }

  /**
   * Frame-exact PNG sequence written straight into a folder the user picks.
   * `ffmpeg -framerate 30 -i frame_%05d.png -c:v libx264 -crf 16 out.mp4`
   */
  async writePngSequence(
    options: ExportOptions,
    onProgress?: (p: ExportProgress) => void,
  ): Promise<number> {
    if (!VideoExporter.hasDirectoryPicker()) {
      throw new Error('PNG sequence needs the File System Access API (Chromium)')
    }
    if (this.running) return 0
    this.running = true
    this.cancelled = false

    const picker = (globalThis as unknown as {
      showDirectoryPicker: () => Promise<FileSystemDirectoryHandle>
    }).showDirectoryPicker
    const dir = await picker()
    const canvas = this.renderer.canvas

    try {
      return await this.captureFrames(options, async (frame, total) => {
        const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/png'))
        if (!blob) return
        const name = `frame_${String(frame).padStart(5, '0')}.png`
        const file = await dir.getFileHandle(name, { create: true })
        const writable = await file.createWritable()
        await writable.write(blob)
        await writable.close()
        onProgress?.({ frame: frame + 1, totalFrames: total, fraction: (frame + 1) / total })
      })
    } finally {
      this.running = false
    }
  }

  /** Grab a single frame as a PNG blob. */
  async captureStill(time: number): Promise<Blob | null> {
    this.controller.renderAtTime(time)
    return new Promise((resolve) => this.renderer.canvas.toBlob(resolve, 'image/png'))
  }

  /** Pixel dimensions the given aspect exports at. */
  static dimensions(aspect: AspectKey): { width: number; height: number } {
    const p = ASPECTS[aspect]
    return { width: p.width, height: p.height }
  }
}

export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 5000)
}
