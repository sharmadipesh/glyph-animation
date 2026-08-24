import type { GlyphDefinition } from './GlyphDefinition'
import { cssFont } from './GlyphDefinition'

/**
 * Google Fonts loading.
 *
 * The URL is user input, so it is parsed and re-validated rather than trusted:
 * only https, only the Google Fonts CSS hosts, and only the parsed `family`
 * values are used. Nothing the user types is ever injected as CSS text — the
 * sole thing that reaches the DOM is the `href` of a single managed <link>,
 * after `new URL()` has proved it points at an allowed host.
 */

const ALLOWED_HOSTS = new Set(['fonts.googleapis.com', 'fonts.gstatic.com'])
const LINK_ID = 'glyph-font-stylesheet'
const LOAD_TIMEOUT_MS = 12000

export interface FontVariant {
  weight: number
  style: 'normal' | 'italic'
}

export interface ParsedFamily {
  name: string
  variants: FontVariant[]
}

export interface ParsedFontUrl {
  href: string
  families: ParsedFamily[]
}

export class FontUrlError extends Error {}

/** Parse and validate a Google Fonts CSS URL. Throws FontUrlError on anything unexpected. */
export function parseGoogleFontUrl(raw: string): ParsedFontUrl {
  const trimmed = raw.trim()
  if (!trimmed) throw new FontUrlError('Enter a Google Fonts CSS URL')

  let url: URL
  try {
    url = new URL(trimmed)
  } catch {
    throw new FontUrlError('Not a valid URL')
  }

  if (url.protocol !== 'https:') throw new FontUrlError('URL must use https')
  if (!ALLOWED_HOSTS.has(url.hostname)) {
    throw new FontUrlError(`Host not allowed: ${url.hostname}. Use fonts.googleapis.com`)
  }

  // URLSearchParams already decodes "+" to a space, which is exactly the
  // encoding Google Fonts uses for family names.
  const rawFamilies = url.searchParams.getAll('family')
  if (rawFamilies.length === 0) throw new FontUrlError('URL has no "family" parameter')

  const families = rawFamilies.map(parseFamilySpec).filter((f) => f.name.length > 0)
  if (families.length === 0) throw new FontUrlError('Could not read a family name from the URL')

  return { href: url.toString(), families }
}

/**
 * `Playfair Display:ital,wght@0,400;1,700` -> name plus the variants it offers.
 * Handles the legacy `Family:400,700italic` form too.
 */
function parseFamilySpec(spec: string): ParsedFamily {
  const decoded = spec.replace(/\+/g, ' ')
  const colon = decoded.indexOf(':')
  const name = (colon === -1 ? decoded : decoded.slice(0, colon)).trim()
  if (colon === -1) return { name, variants: [{ weight: 400, style: 'normal' }] }

  const rest = decoded.slice(colon + 1)
  const at = rest.indexOf('@')
  const variants: FontVariant[] = []

  if (at !== -1) {
    // css2 form: axes before @, tuples after.
    const axes = rest.slice(0, at).split(',').map((a) => a.trim())
    const tuples = rest.slice(at + 1).split(';')
    const italIndex = axes.indexOf('ital')
    const wghtIndex = axes.indexOf('wght')
    for (const tuple of tuples) {
      const parts = tuple.split(',').map((p) => p.trim())
      const weight = wghtIndex >= 0 ? Number(parts[wghtIndex]) : 400
      const ital = italIndex >= 0 ? Number(parts[italIndex]) : 0
      if (Number.isFinite(weight)) {
        variants.push({ weight, style: ital === 1 ? 'italic' : 'normal' })
      }
    }
  } else {
    // css (v1) form: "400,700italic"
    for (const part of rest.split(',')) {
      const m = /^(\d{3})?(italic)?$/.exec(part.trim())
      if (!m) continue
      variants.push({ weight: m[1] ? Number(m[1]) : 400, style: m[2] ? 'italic' : 'normal' })
    }
  }

  if (variants.length === 0) variants.push({ weight: 400, style: 'normal' })
  // Deduplicate and order predictably so the UI readout is stable.
  const seen = new Set<string>()
  const unique = variants.filter((v) => {
    const k = `${v.weight}-${v.style}`
    if (seen.has(k)) return false
    seen.add(k)
    return true
  })
  unique.sort((a, b) => a.weight - b.weight || a.style.localeCompare(b.style))
  return { name, variants: unique }
}

/**
 * Install (or re-point) the single managed stylesheet link and wait for it.
 *
 * Exactly one <link> is ever kept, so repeatedly changing fonts cannot
 * accumulate elements. Note the browser keeps previously fetched faces alive in
 * the document's font set even after the href changes, which is harmless and is
 * what lets the previous glyph stay visible while a new one loads.
 */
export function installStylesheet(href: string): Promise<void> {
  let link = document.getElementById(LINK_ID) as HTMLLinkElement | null
  if (!link) {
    link = document.createElement('link')
    link.id = LINK_ID
    link.rel = 'stylesheet'
    document.head.appendChild(link)
  }
  if (link.href === href && link.dataset.loaded === 'true') return Promise.resolve()

  return new Promise<void>((resolve, reject) => {
    const el = link as HTMLLinkElement
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      cleanup()
      reject(new FontUrlError('Timed out fetching the stylesheet'))
    }, LOAD_TIMEOUT_MS)

    const onLoad = () => {
      if (settled) return
      settled = true
      el.dataset.loaded = 'true'
      cleanup()
      resolve()
    }
    const onError = () => {
      if (settled) return
      settled = true
      cleanup()
      reject(new FontUrlError('Could not load the stylesheet (network or blocked request)'))
    }
    function cleanup() {
      clearTimeout(timer)
      el.removeEventListener('load', onLoad)
      el.removeEventListener('error', onError)
    }

    el.addEventListener('load', onLoad)
    el.addEventListener('error', onError)
    el.dataset.loaded = 'false'
    el.href = href
  })
}

/**
 * Wait for the exact face to be usable for this grapheme.
 *
 * `document.fonts.load` resolves with the faces it matched; an empty array
 * means the family is not present at that weight/style, which we surface rather
 * than silently rendering in a fallback face.
 */
export async function awaitFace(def: GlyphDefinition): Promise<void> {
  if (!('fonts' in document)) return
  const spec = cssFont(def, 64)
  const faces = await withTimeout(
    document.fonts.load(spec, def.grapheme),
    LOAD_TIMEOUT_MS,
    'Timed out loading the font face',
  )
  if (Array.isArray(faces) && faces.length === 0) {
    // An empty match is ambiguous: either the family/weight/style combination
    // does not exist, or it exists but has no glyph for this grapheme. Probing
    // with a character every Latin face carries tells the two apart, so the
    // message points at the real problem.
    const probe = await withTimeout(
      document.fonts.load(spec, 'A'),
      LOAD_TIMEOUT_MS,
      'Timed out loading the font face',
    )
    if (Array.isArray(probe) && probe.length > 0) {
      throw new FontUrlError(
        `"${def.fontFamily}" has no glyph for "${def.grapheme}" — try a font that covers it`,
      )
    }
    throw new FontUrlError(
      `"${def.fontFamily}" is not available at weight ${def.fontWeight} ${def.fontStyle}`,
    )
  }
  await withTimeout(document.fonts.ready, LOAD_TIMEOUT_MS, 'Timed out waiting for fonts')
}

function withTimeout<T>(p: Promise<T>, ms: number, message: string): Promise<T> {
  return Promise.race([
    p,
    new Promise<T>((_, reject) => setTimeout(() => reject(new FontUrlError(message)), ms)),
  ])
}

/**
 * Monotonic request tokens.
 *
 * A slow earlier font request must never overwrite a newer selection, so every
 * load takes a token and checks it is still current before installing anything.
 */
export class RequestToken {
  private current = 0
  next(): number {
    return ++this.current
  }
  isCurrent(token: number): boolean {
    return token === this.current
  }
}
