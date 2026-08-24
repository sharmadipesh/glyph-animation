import { AnimationController } from './animation/AnimationController'
import { ASPECTS, ASPECT_KEYS, type AspectKey } from './composition/AspectRatio'
import { MAX_INSTANCES, defaultConfig } from './config/animationConfig'
import { CSS } from './config/palette'
import { DebugControls } from './debug/DebugControls'
import { VideoExporter, downloadBlob } from './export/VideoExporter'
import { DebugOverlay, type OverlayFlags } from './rendering/DebugOverlay'
import { GlyphRenderer } from './rendering/GlyphRenderer'
import { Renderer } from './rendering/Renderer'

const sceneCanvas = document.getElementById('scene') as HTMLCanvasElement
const overlayCanvas = document.getElementById('overlay') as HTMLCanvasElement
const frame = document.getElementById('frame') as HTMLDivElement

const config = defaultConfig()

const renderer = new Renderer(sceneCanvas)
const glyphs = new GlyphRenderer(MAX_INSTANCES)
renderer.scene.add(glyphs.mesh)

const controller = new AnimationController(renderer, glyphs, config)
const overlay = new DebugOverlay(overlayCanvas)
const exporter = new VideoExporter(controller, renderer)

const flags: OverlayFlags = { vectorField: false, contour: false, density: false }
let renderMode = false
let strokeWeight = 0.19
let blendMax = true
let exportFps = 30

/* --- layout ---------------------------------------------------------------- */

/**
 * The canvas backing store is always the exact export resolution; CSS scales it
 * to fit the window. What you see is what gets exported.
 */
function fitToWindow(): void {
  const preset = ASPECTS[controller.getAspect()]
  const pad = renderMode ? 0 : 48
  const availW = window.innerWidth - pad * 2
  const availH = window.innerHeight - pad * 2
  const scale = Math.min(availW / preset.width, availH / preset.height)
  frame.style.width = `${Math.round(preset.width * scale)}px`
  frame.style.height = `${Math.round(preset.height * scale)}px`
  overlay.resize(Math.round(preset.width * scale), Math.round(preset.height * scale))
}

function setAspect(aspect: AspectKey): void {
  controller.setAspect(aspect)
}

// Any rebuild (aspect switch, overscan change, export) refits the CSS frame and
// the overlay, so the two can never drift apart.
controller.onLayoutChange = () => fitToWindow()

window.addEventListener('resize', fitToWindow)

/* --- debug panel ------------------------------------------------------------ */

const gui = new DebugControls()

gui.section('composition')
gui.buttons(
  ASPECT_KEYS.map((key) => ({
    label: key,
    onClick: () => setAspect(key),
    active: () => controller.getAspect() === key,
  })),
)

gui.section('transport')
gui.buttons([
  { label: '▶ play', onClick: () => controller.play(), active: () => controller.isPlaying },
  { label: '❚❚ pause', onClick: () => controller.pause(), active: () => !controller.isPlaying },
])
gui.buttons([
  { label: '↺ reset', onClick: () => controller.reset() },
  { label: '⇥ next state', onClick: () => controller.nextState() },
])
gui.scrubber(
  () => controller.localTime,
  (v) => {
    controller.pause()
    controller.seek(v)
  },
  controller.timeline.duration,
)
gui.slider({
  key: 'animationSpeed', label: 'animation speed', min: 0, max: 3, step: 0.01,
  get: () => config.animationSpeed, set: (v) => (config.animationSpeed = v),
})

gui.section('field')
gui.slider({
  key: 'particleCount', label: 'particle count', min: 1000, max: MAX_INSTANCES, step: 100,
  get: () => controller.stats.instances,
  set: (v) => controller.setParticleCount(Math.round(v)),
})
gui.slider({
  key: 'seed', label: 'seed', min: 1, max: 99999, step: 1,
  get: () => config.seed, set: (v) => controller.setSeed(Math.round(v)),
})
gui.slider({
  key: 'glyphSize', label: 'glyph size', min: 0.02, max: 0.22, step: 0.002,
  get: () => config.glyphSize, set: (v) => (config.glyphSize = v),
})
gui.slider({
  key: 'stroke', label: 'glyph weight', min: 0.1, max: 0.3, step: 0.005,
  get: () => strokeWeight,
  set: (v) => { strokeWeight = v; glyphs.setGlyphStroke(v) },
})
gui.slider({
  key: 'heroScale', label: 'hero scale', min: 1, max: 7, step: 0.05,
  get: () => config.heroScale, set: (v) => (config.heroScale = v),
})

gui.section('density')
gui.slider({
  key: 'band', label: 'hero band', min: 0.02, max: 0.4, step: 0.002,
  get: () => config.band, set: (v) => (config.band = v),
})
gui.slider({
  key: 'jitter', label: 'lattice jitter', min: 0, max: 0.5, step: 0.01,
  get: () => config.jitter,
  set: (v) => { config.jitter = v; controller.setParticleCount(controller.stats.instances) },
})
gui.slider({
  key: 'sizeVariance', label: 'size variance', min: 0, max: 0.5, step: 0.01,
  get: () => config.sizeVariance, set: (v) => (config.sizeVariance = v),
})

gui.section('form')
gui.slider({
  key: 'formation', label: 'formation (morph)', min: 0, max: 1, step: 0.01,
  get: () => controller.overrides.formation ?? controller.state.formation,
  set: (v) => (controller.overrides.formation = v),
})
gui.buttons([
  { label: 'release formation to timeline', onClick: () => (controller.overrides.formation = null) },
])
gui.slider({
  key: 'sExtent', label: 'S extent', min: 0.3, max: 1.8, step: 0.01,
  get: () => controller.overrides.loopRadius,
  set: (v) => (controller.overrides.loopRadius = v),
})
gui.slider({
  key: 'compress', label: 'lateral compression', min: 0, max: 0.85, step: 0.01,
  get: () => config.compress, set: (v) => (config.compress = v),
})
gui.slider({
  key: 'sigma', label: 'influence width', min: 0.1, max: 1.2, step: 0.01,
  get: () => config.sigma, set: (v) => (config.sigma = v),
})
gui.slider({
  key: 'warpAmp', label: 'noise strength', min: 0, max: 0.4, step: 0.002,
  get: () => config.warpAmp, set: (v) => (config.warpAmp = v),
})

gui.section('motion')
gui.slider({
  key: 'driftSpeed', label: 'drift speed', min: 0, max: 0.5, step: 0.002,
  get: () => config.driftSpeed,
  set: (v) => { config.driftSpeed = v; controller.timeline.rebuild(config) },
})
gui.slider({
  key: 'alignHero', label: 'hero tangent align', min: 0, max: 1, step: 0.01,
  get: () => config.alignHero, set: (v) => (config.alignHero = v),
})
gui.slider({
  key: 'alignBase', label: 'field flow align', min: 0, max: 0.6, step: 0.01,
  get: () => config.alignBase, set: (v) => (config.alignBase = v),
})
gui.slider({
  key: 'rotChaos', label: 'rotation spread (rad)', min: 0, max: 1.4, step: 0.01,
  get: () => config.rotChaos, set: (v) => (config.rotChaos = v),
})
gui.slider({
  key: 'rotJitter', label: 'rotation jitter (rad)', min: 0, max: 0.8, step: 0.01,
  get: () => config.rotJitter, set: (v) => (config.rotJitter = v),
})
gui.slider({
  key: 'maxTilt', label: 'max tilt (rad)', min: 0.1, max: 1.57, step: 0.01,
  get: () => config.maxTilt, set: (v) => (config.maxTilt = v),
})
gui.slider({
  key: 'smear', label: 'motion blur', min: 0, max: 2, step: 0.01,
  get: () => config.smear, set: (v) => (config.smear = v),
})
gui.slider({
  key: 'trail', label: 'trail', min: 0, max: 1, step: 0.01,
  get: () => config.trail, set: (v) => (config.trail = v),
})

gui.section('tone')
gui.slider({
  key: 'brightness', label: 'brightness', min: 0.2, max: 1.6, step: 0.01,
  get: () => config.brightness, set: (v) => (config.brightness = v),
})
gui.slider({
  key: 'opacity', label: 'opacity', min: 0.1, max: 1, step: 0.01,
  get: () => config.opacity, set: (v) => (config.opacity = v),
})
gui.slider({
  key: 'dimLevel', label: 'background level', min: 0, max: 1, step: 0.01,
  get: () => config.dimLevel, set: (v) => (config.dimLevel = v),
})
gui.toggle({
  label: 'max blending',
  get: () => blendMax,
  set: (v) => { blendMax = v; glyphs.setBlendMode(v ? 'max' : 'normal') },
})

gui.section('debug view')
gui.toggle({ label: 'show vector field', get: () => flags.vectorField, set: (v) => (flags.vectorField = v) })
gui.toggle({ label: 'show contour', get: () => flags.contour, set: (v) => (flags.contour = v) })
gui.toggle({ label: 'show density', get: () => flags.density, set: (v) => (flags.density = v) })
gui.toggle({
  label: 'render mode (hide UI)',
  get: () => renderMode,
  set: (v) => setRenderMode(v),
})

gui.section('export')
const exportStatus = document.createElement('div')
Object.assign(exportStatus.style, {
  color: CSS.low, margin: '4px 0', minHeight: '26px', whiteSpace: 'pre-wrap',
})
exportStatus.textContent = [
  VideoExporter.supportedMimeType() ? 'webm ready' : 'no encoder',
  VideoExporter.hasDirectoryPicker() ? 'png seq ready' : 'no fs access',
].join(' · ')
gui.element(exportStatus)

gui.buttons([
  { label: '30 fps', onClick: () => (exportFps = 30), active: () => exportFps === 30 },
  { label: '60 fps', onClick: () => (exportFps = 60), active: () => exportFps === 60 },
])
gui.buttons([
  { label: '⏺ record webm', onClick: () => runExport() },
  { label: '⛔', onClick: () => exporter.cancel() },
])
gui.buttons([{ label: '⤓ png sequence (frame-exact)', onClick: () => runPngSequence() }])
gui.buttons([{ label: '⤓ still frame (png)', onClick: () => saveStill() }])

gui.section('status')
gui.readout(() => {
  const s = controller.stats
  const st = controller.state
  const preset = ASPECTS[controller.getAspect()]
  return [
    `${preset.width}×${preset.height}  ${s.tier}`,
    `${s.fps.toFixed(1)} fps   ${s.frameMs.toFixed(1)} ms`,
    `${s.instances.toLocaleString()} glyphs`,
    `t ${s.time.toFixed(2)}s  ·  ${st.phaseName}`,
    `formation ${st.formation.toFixed(2)}  extent ${(st.shapeScale / Math.max(controller.getLayout().shapeScale, 1e-6)).toFixed(2)}`,
    `spacing ${(glyphs.field.spacing / Math.max(st.glyphSize * 0.8, 1e-6)).toFixed(2)} glyph heights`,
  ].join('\n')
})

const glyphPreview = glyphs.glyphPreview
Object.assign(glyphPreview.style, {
  display: 'block',
  margin: '6px auto 0',
  width: '48px',
  height: '48px',
  imageRendering: 'pixelated',
  opacity: '0.85',
} satisfies Partial<CSSStyleDeclaration>)
gui.element(glyphPreview)

/* --- render mode ------------------------------------------------------------ */

function setRenderMode(on: boolean): void {
  renderMode = on
  document.body.classList.toggle('render-mode', on)
  gui.setVisible(!on)
  overlayCanvas.style.display = on ? 'none' : 'block'
  if (on) {
    flags.vectorField = false
    flags.contour = false
    flags.density = false
    overlay.clear()
  }
  fitToWindow()
}

/* --- export ----------------------------------------------------------------- */

async function runExport(): Promise<void> {
  if (exporter.isRunning) return
  const aspect = controller.getAspect()
  const wasRenderMode = renderMode
  setRenderMode(true)
  try {
    const blob = await exporter.record(
      {
        aspect,
        fps: exportFps,
        duration: controller.timeline.duration,
        bitrate: aspect === '16:9' ? 24_000_000 : 20_000_000,
      },
      (p) => {
        exportStatus.textContent = `recording ${p.frame}/${p.totalFrames} · ${(p.fraction * 100).toFixed(0)}%`
      },
    )
    if (blob) {
      downloadBlob(blob, `s-animation_${aspect.replace(':', 'x')}_${exportFps}fps.webm`)
      const d = VideoExporter.dimensions(aspect)
      exportStatus.textContent = `saved ${d.width}×${d.height}\n${(blob.size / 1_000_000).toFixed(1)} MB · ${exportFps}fps`
    } else {
      exportStatus.textContent = 'cancelled'
    }
  } catch (err) {
    exportStatus.textContent = err instanceof Error ? err.message : 'export failed'
  } finally {
    if (!wasRenderMode) setRenderMode(false)
  }
}

/**
 * Frame-exact alternative to the WebM path: every frame is rendered at exactly
 * frame/fps and written to a folder, ready for
 *   ffmpeg -framerate <fps> -i frame_%05d.png -c:v libx264 -crf 16 out.mp4
 */
async function runPngSequence(): Promise<void> {
  if (exporter.isRunning) return
  const aspect = controller.getAspect()
  const wasRenderMode = renderMode
  setRenderMode(true)
  try {
    const written = await exporter.writePngSequence(
      { aspect, fps: exportFps, duration: controller.timeline.duration, bitrate: 0 },
      (p) => {
        exportStatus.textContent = `frame ${p.frame}/${p.totalFrames} · ${(p.fraction * 100).toFixed(0)}%`
      },
    )
    exportStatus.textContent = `wrote ${written} frames @ ${exportFps}fps`
  } catch (err) {
    exportStatus.textContent = err instanceof Error ? err.message : 'sequence failed'
  } finally {
    if (!wasRenderMode) setRenderMode(false)
  }
}

async function saveStill(): Promise<void> {
  const blob = await exporter.captureStill(controller.time)
  if (blob) downloadBlob(blob, `s-animation_${controller.localTime.toFixed(2)}s.png`)
}

/* --- keyboard --------------------------------------------------------------- */

window.addEventListener('keydown', (e) => {
  if (e.target instanceof HTMLInputElement) return
  switch (e.key) {
    case ' ': e.preventDefault(); controller.toggle(); break
    case 'r': controller.reset(); break
    case 'n': controller.nextState(); break
    case 'h': setRenderMode(!renderMode); break
    case '1': setAspect('16:9'); break
    case '2': setAspect('9:16'); break
  }
})

/* --- loop -------------------------------------------------------------------- */

let last = performance.now()

function loop(now: number): void {
  const dt = Math.min((now - last) / 1000, 1 / 15)
  last = now

  // Panel edits mutate `config` in place; the controller reads it each frame and
  // AnimationController.overrides is folded in before the uniforms are pushed.
  controller.setConfig(config)
  controller.tick(dt)

  const st = controller.state
  if (!renderMode) {
    overlay.draw(st, controller.getLayout(), glyphs.curve, flags, (config.seed % 997) * 0.137)
    gui.update()
  }

  requestAnimationFrame(loop)
}

fitToWindow()
requestAnimationFrame(loop)

// Public handles for scripted capture / experimentation from the console.
Object.assign(window as unknown as Record<string, unknown>, {
  controller,
  glyphs,
  renderer,
  exporter,
  config,
  renderAtTime: (t: number) => controller.renderAtTime(t),
})
