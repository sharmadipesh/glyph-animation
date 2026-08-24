import { AnimationController } from './animation/AnimationController'
import { ASPECTS, ASPECT_KEYS, type AspectKey } from './composition/AspectRatio'
import { MAX_INSTANCES, defaultConfig } from './config/animationConfig'
import { CSS } from './config/palette'
import { DebugControls } from './debug/DebugControls'
import { VideoExporter, downloadBlob } from './export/VideoExporter'
import {
  FontUrlError,
  RequestToken,
  awaitFace,
  installStylesheet,
  parseGoogleFontUrl,
  type ParsedFamily,
} from './glyph/FontLoader'
import {
  DEFAULT_GLYPH,
  firstGrapheme,
  hasSegmenter,
  type GlyphDefinition,
} from './glyph/GlyphDefinition'
import { hasGlyph } from './glyph/GlyphRasterizer'
import { DebugOverlay, type OverlayFlags } from './rendering/DebugOverlay'
import { GlyphRenderer } from './rendering/GlyphRenderer'
import { Renderer } from './rendering/Renderer'

const sceneCanvas = document.getElementById('scene') as HTMLCanvasElement
const overlayCanvas = document.getElementById('overlay') as HTMLCanvasElement
const frame = document.getElementById('frame') as HTMLDivElement

const config = defaultConfig()

const renderer = new Renderer(sceneCanvas)
const glyphs = new GlyphRenderer(MAX_INSTANCES, DEFAULT_GLYPH)
renderer.scene.add(glyphs.mesh)

const controller = new AnimationController(renderer, glyphs, config)
const overlay = new DebugOverlay(overlayCanvas)
const exporter = new VideoExporter(controller, renderer)

const flags: OverlayFlags = { vectorField: false, contour: false, density: false }
let renderMode = false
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
  fitToWindow()
}

window.addEventListener('resize', fitToWindow)

/* --- debug panel ------------------------------------------------------------ */

const gui = new DebugControls()

/* --- glyph ------------------------------------------------------------------ */

gui.section('glyph')

const glyphState = {
  grapheme: DEFAULT_GLYPH.grapheme,
  url: '',
  families: [] as ParsedFamily[],
  familyIndex: 0,
  weight: String(DEFAULT_GLYPH.fontWeight),
  style: DEFAULT_GLYPH.fontStyle as 'normal' | 'italic',
  loading: false,
}

const charField = gui.text({
  label: 'character',
  value: glyphState.grapheme,
  placeholder: 'any single character',
  onEnter: () => void applyGlyph(),
})

const urlField = gui.text({
  label: 'google fonts css url',
  value: '',
  placeholder: 'https://fonts.googleapis.com/css2?family=...',
  onEnter: () => void applyGlyph(),
})

const familySelect = gui.select({
  label: 'family',
  options: [{ value: '0', label: DEFAULT_GLYPH.fontFamily }],
  onChange: (v) => {
    glyphState.familyIndex = Number(v)
    syncVariantOptions()
  },
})

const weightSelect = gui.select({
  label: 'weight',
  options: [{ value: '700', label: '700' }],
  value: '700',
  onChange: (v) => (glyphState.weight = v),
})

const styleSelect = gui.select({
  label: 'style',
  options: [
    { value: 'normal', label: 'normal' },
    { value: 'italic', label: 'italic' },
  ],
  value: 'normal',
  onChange: (v) => (glyphState.style = v as 'normal' | 'italic'),
})

const glyphStatus = gui.status()
glyphStatus.set(
  hasSegmenter() ? 'Default glyph loaded' : 'Default glyph loaded (no Intl.Segmenter)',
  'ok',
)

gui.buttons([
  { label: 'apply', onClick: () => void applyGlyph() },
  { label: 'reset', onClick: () => void resetGlyph() },
])

// Previews: the rasterised small glyph, which is exactly what the atlas holds.
const previewWrap = document.createElement('div')
Object.assign(previewWrap.style, {
  display: 'flex',
  gap: '8px',
  alignItems: 'center',
  justifyContent: 'center',
  margin: '6px 0 2px',
  padding: '6px',
  background: '#0b0b0b',
  border: `1px solid ${CSS.line}`,
  borderRadius: '3px',
  minHeight: '58px',
} satisfies Partial<CSSStyleDeclaration>)
gui.element(previewWrap)

function refreshPreview(): void {
  previewWrap.textContent = ''
  const c = glyphs.glyphPreview
  const scale = 46 / Math.max(c.width, c.height)
  const img = document.createElement('canvas')
  img.width = Math.max(1, Math.round(c.width * scale))
  img.height = Math.max(1, Math.round(c.height * scale))
  const ctx = img.getContext('2d')
  if (ctx) ctx.drawImage(c, 0, 0, img.width, img.height)
  Object.assign(img.style, { imageRendering: 'auto', opacity: '0.95' })
  previewWrap.appendChild(img)

  const info = controller.characterInfo
  const label = document.createElement('div')
  label.style.color = CSS.low
  label.style.fontSize = '9px'
  label.style.lineHeight = '1.5'
  label.textContent = info
    ? `${controller.stats.targets} targets\n${info.maskWidth}x${info.maskHeight} mask`
    : 'no targets'
  label.style.whiteSpace = 'pre'
  previewWrap.appendChild(label)
}

function syncVariantOptions(): void {
  const fam = glyphState.families[glyphState.familyIndex]
  if (!fam) return
  const weights = [...new Set(fam.variants.map((v) => v.weight))].sort((a, b) => a - b)
  const styles = [...new Set(fam.variants.map((v) => v.style))]
  weightSelect.set(
    weights.map((w) => ({ value: String(w), label: String(w) })),
    weights.includes(Number(glyphState.weight)) ? glyphState.weight : String(weights[0]),
  )
  glyphState.weight = weights.includes(Number(glyphState.weight))
    ? glyphState.weight
    : String(weights[0])
  styleSelect.set(
    styles.map((s) => ({ value: s, label: s })),
    styles.includes(glyphState.style) ? glyphState.style : styles[0],
  )
  glyphState.style = styles.includes(glyphState.style) ? glyphState.style : styles[0]
}

const fontToken = new RequestToken()

/**
 * Validate, load, build and install — in that order, and only ever all of it.
 *
 * The previous character stays on screen for the whole of this, and nothing is
 * installed unless every step succeeded, so a frame can never show the new
 * glyph against the old macro shape or a fallback face.
 */
async function applyGlyph(): Promise<void> {
  if (glyphState.loading) return
  const token = fontToken.next()

  const check = firstGrapheme(charField.input.value)
  if (!check.ok) {
    glyphStatus.set(check.message ?? 'Invalid character', 'error')
    return
  }
  if (check.truncated) charField.set(check.grapheme)

  const url = urlField.input.value.trim()
  let family = DEFAULT_GLYPH.fontFamily
  let weight: string | number = glyphState.weight
  let style = glyphState.style

  glyphState.loading = true
  try {
    if (url) {
      glyphStatus.set('Loading font…', 'busy')
      const parsed = parseGoogleFontUrl(url)
      glyphState.families = parsed.families
      if (glyphState.familyIndex >= parsed.families.length) glyphState.familyIndex = 0
      familySelect.set(
        parsed.families.map((f, i) => ({ value: String(i), label: f.name })),
        String(glyphState.familyIndex),
      )
      syncVariantOptions()
      family = parsed.families[glyphState.familyIndex].name
      weight = glyphState.weight
      style = glyphState.style

      await installStylesheet(parsed.href)
      if (!fontToken.isCurrent(token)) return // a newer selection won

      await awaitFace({ grapheme: check.grapheme, fontFamily: family, fontWeight: weight, fontStyle: style })
      if (!fontToken.isCurrent(token)) return
    }

    const def: GlyphDefinition = {
      grapheme: check.grapheme,
      fontFamily: family,
      fontWeight: weight,
      fontStyle: style,
    }

    if (!hasGlyph(def)) {
      glyphStatus.set(`"${check.grapheme}" is not in ${family} — showing the previous glyph`, 'error')
      return
    }

    if (!fontToken.isCurrent(token)) return
    controller.setGlyph(def)
    controller.reset()
    refreshPreview()
    // The truncation note has to survive into the final message; overwriting it
    // with the success line would hide that input was silently dropped.
    const trimmed = check.truncated ? ' · kept only the first character' : ''
    glyphStatus.set(
      `"${def.grapheme}" · ${family} ${weight} ${style} · ${controller.stats.targets} targets${trimmed}`,
      'ok',
    )
  } catch (err) {
    const msg = err instanceof FontUrlError || err instanceof Error ? err.message : String(err)
    glyphStatus.set(msg, 'error')
  } finally {
    glyphState.loading = false
  }
}

async function resetGlyph(): Promise<void> {
  fontToken.next()
  charField.set(DEFAULT_GLYPH.grapheme)
  urlField.set('')
  glyphState.families = []
  glyphState.familyIndex = 0
  glyphState.weight = String(DEFAULT_GLYPH.fontWeight)
  glyphState.style = 'normal'
  familySelect.set([{ value: '0', label: DEFAULT_GLYPH.fontFamily }], '0')
  weightSelect.set([{ value: '700', label: '700' }], '700')
  styleSelect.set(
    [
      { value: 'normal', label: 'normal' },
      { value: 'italic', label: 'italic' },
    ],
    'normal',
  )
  controller.setGlyph(DEFAULT_GLYPH)
  controller.reset()
  refreshPreview()
  glyphStatus.set('Reset to default glyph', 'ok')
}

/* --- composition ----------------------------------------------------------- */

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
  { label: 'play', onClick: () => controller.play(), active: () => controller.isPlaying },
  { label: 'pause', onClick: () => controller.pause(), active: () => !controller.isPlaying },
])
gui.buttons([
  { label: 'reset', onClick: () => controller.reset() },
  { label: 'next phase', onClick: () => controller.nextState() },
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
  key: 'particleCount', label: 'particle count', min: 600, max: MAX_INSTANCES, step: 50,
  get: () => controller.stats.instances,
  set: (v) => controller.setParticleCount(Math.round(v)),
})
gui.slider({
  key: 'seed', label: 'seed', min: 1, max: 99999, step: 1,
  get: () => config.seed, set: (v) => controller.setSeed(Math.round(v)),
})
gui.slider({
  key: 'glyphSize', label: 'glyph size', min: 0.02, max: 0.14, step: 0.001,
  get: () => config.glyphSize,
  set: (v) => { config.glyphSize = v; controller.rebuildTargets() },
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

gui.section('macro character')
gui.slider({
  key: 'formation', label: 'formation', min: 0, max: 1, step: 0.01,
  get: () => controller.overrides.formation ?? controller.state.formation,
  set: (v) => (controller.overrides.formation = v),
})
gui.buttons([
  { label: 'release formation to timeline', onClick: () => (controller.overrides.formation = null) },
])
gui.slider({
  key: 'extent', label: 'extent', min: 0.3, max: 1.5, step: 0.01,
  get: () => controller.overrides.extent, set: (v) => (controller.overrides.extent = v),
})
gui.slider({
  key: 'heroScale', label: 'hero scale', min: 1, max: 3, step: 0.01,
  get: () => config.heroScale,
  set: (v) => { config.heroScale = v; controller.rebuildTargets() },
})
gui.slider({
  key: 'targetSpacing', label: 'target spacing', min: 0.4, max: 1.6, step: 0.01,
  get: () => config.targetSpacing,
  set: (v) => { config.targetSpacing = v; controller.rebuildTargets() },
})
gui.slider({
  key: 'maxTargetFraction', label: 'max target share', min: 0.1, max: 0.9, step: 0.01,
  get: () => config.maxTargetFraction,
  set: (v) => { config.maxTargetFraction = v; controller.rebuildTargets() },
})
gui.slider({
  key: 'waveDelay', label: 'formation wave', min: 0, max: 0.25, step: 0.005,
  get: () => config.waveDelay, set: (v) => (config.waveDelay = v),
})

gui.section('motion')
gui.slider({
  key: 'driftSpeed', label: 'drift speed', min: 0, max: 0.3, step: 0.002,
  get: () => config.driftSpeed,
  set: (v) => { config.driftSpeed = v; controller.timeline.rebuild(config) },
})
gui.slider({
  key: 'warpAmp', label: 'noise strength', min: 0, max: 0.4, step: 0.002,
  get: () => config.warpAmp, set: (v) => (config.warpAmp = v),
})
gui.slider({
  key: 'alignHero', label: 'hero stroke align', min: 0, max: 1, step: 0.01,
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
  get: () => config.maxTilt,
  set: (v) => { config.maxTilt = v; controller.rebuildTargets() },
})

gui.section('tone')
gui.slider({
  key: 'brightness', label: 'brightness', min: 0.2, max: 1.6, step: 0.01,
  get: () => config.brightness, set: (v) => (config.brightness = v),
})
gui.slider({
  key: 'dimLevel', label: 'background level', min: 0, max: 1, step: 0.01,
  get: () => config.dimLevel, set: (v) => (config.dimLevel = v),
})
gui.slider({
  key: 'opacity', label: 'opacity', min: 0.1, max: 1, step: 0.01,
  get: () => config.opacity, set: (v) => (config.opacity = v),
})
gui.toggle({
  label: 'max blending',
  get: () => blendMax,
  set: (v) => { blendMax = v; glyphs.setBlendMode(v ? 'max' : 'normal') },
})

gui.section('debug view')
gui.toggle({ label: 'show targets', get: () => flags.density, set: (v) => (flags.density = v) })
gui.toggle({ label: 'show bounds', get: () => flags.contour, set: (v) => (flags.contour = v) })
gui.toggle({ label: 'show angles', get: () => flags.vectorField, set: (v) => (flags.vectorField = v) })
gui.toggle({
  label: 'render mode (hide UI)',
  get: () => renderMode,
  set: (v) => setRenderMode(v),
})

gui.section('export')
const exportStatus = gui.status()
exportStatus.set(
  VideoExporter.supportedMimeType()
    ? `webm ready${VideoExporter.hasWebCodecs() ? ' · webcodecs available' : ''}`
    : 'no encoder available',
)
gui.buttons([
  { label: '30 fps', onClick: () => (exportFps = 30), active: () => exportFps === 30 },
  { label: '60 fps', onClick: () => (exportFps = 60), active: () => exportFps === 60 },
])
gui.buttons([
  { label: 'record cycle', onClick: () => void runExport() },
  { label: 'cancel', onClick: () => exporter.cancel() },
])
gui.buttons([{ label: 'still frame (png)', onClick: () => void saveStill() }])

gui.section('status')
gui.readout(() => {
  const s = controller.stats
  const st = controller.state
  const preset = ASPECTS[controller.getAspect()]
  const spacingRatio = glyphs.field.spacing / Math.max(st.glyphSize * 0.78, 1e-6)
  return [
    `${preset.width}x${preset.height}  ${s.tier}`,
    `${s.fps.toFixed(1)} fps   ${s.frameMs.toFixed(2)} ms`,
    `${s.instances.toLocaleString()} glyphs · ${s.targets} in character`,
    `t ${s.time.toFixed(2)}s  ·  ${st.phaseName}`,
    `formation ${st.formation.toFixed(2)}  extent ${st.extent.toFixed(2)}`,
    `spacing ${spacingRatio.toFixed(2)} glyph heights`,
  ].join('\n')
})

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
  if (glyphState.loading || !controller.isReady) {
    exportStatus.set('Assets are still loading — export cancelled', 'error')
    return
  }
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
        exportStatus.set(
          `recording ${p.frame}/${p.totalFrames} · ${(p.fraction * 100).toFixed(0)}%`,
          'busy',
        )
      },
    )
    if (blob) {
      downloadBlob(blob, `glyph-field_${exportName()}_${aspect.replace(':', 'x')}_${exportFps}fps.webm`)
      exportStatus.set(`saved · ${(blob.size / 1_000_000).toFixed(1)} MB`, 'ok')
    } else {
      exportStatus.set('cancelled')
    }
  } catch (err) {
    exportStatus.set(err instanceof Error ? err.message : 'export failed', 'error')
  } finally {
    if (!wasRenderMode) setRenderMode(false)
  }
}

/** Filename-safe tag from the current character, so exports are identifiable. */
function exportName(): string {
  const g = controller.getGlyph().grapheme
  const safe = g.replace(/[^A-Za-z0-9]/g, '')
  return safe || `u${g.codePointAt(0)?.toString(16) ?? 'x'}`
}

async function saveStill(): Promise<void> {
  if (!controller.isReady) {
    exportStatus.set('Assets are still loading', 'error')
    return
  }
  const blob = await exporter.captureStill(controller.time)
  if (blob) downloadBlob(blob, `glyph-field_${exportName()}_${controller.localTime.toFixed(2)}s.png`)
}

/* --- keyboard --------------------------------------------------------------- */

window.addEventListener('keydown', (e) => {
  // Never steal keystrokes from the character or URL fields.
  const t = e.target as HTMLElement | null
  if (t && (t.dataset?.typing === 'true' || t.tagName === 'INPUT' || t.tagName === 'SELECT')) return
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

/**
 * Monotonic clock with a clamped delta. After a tab switch or a GC stall the
 * browser hands back a huge gap; integrating it would lurch the field forward,
 * so long frames are treated as one slow frame instead.
 */
const MAX_DELTA = 1 / 20
let last = performance.now()

function loop(now: number): void {
  const dt = Math.min(Math.max((now - last) / 1000, 0), MAX_DELTA)
  last = now

  controller.setConfig(config)
  controller.tick(dt)

  if (!renderMode) {
    // The debug chrome must never be able to take the animation down with it.
    try {
      overlay.draw(controller.state, controller.getLayout(), controller.characterField, flags)
      gui.update()
    } catch (err) {
      console.error('debug overlay/panel error (animation continues):', err)
    }
  }

  requestAnimationFrame(loop)
}

refreshPreview()
fitToWindow()
requestAnimationFrame(loop)

// Public handles for scripted capture and experimentation from the console.
Object.assign(window as unknown as Record<string, unknown>, {
  controller,
  glyphs,
  renderer,
  exporter,
  config,
  applyGlyph,
  renderAtTime: (t: number) => controller.renderAtTime(t),
})
