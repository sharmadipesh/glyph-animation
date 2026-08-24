/**
 * What "the glyph" is: one grapheme in one concrete font face.
 *
 * Everything downstream — the small instanced atlas, the large macro-character
 * mask, both previews and the export — rasterises from this single definition,
 * so the micro and macro forms can never disagree about which face they draw.
 */
export interface GlyphDefinition {
  grapheme: string
  fontFamily: string
  fontWeight: string | number
  fontStyle: 'normal' | 'italic' | 'oblique'
}

export const DEFAULT_GLYPH: GlyphDefinition = {
  grapheme: 'S',
  fontFamily: 'Helvetica Neue, Helvetica, Arial, sans-serif',
  fontWeight: 700,
  fontStyle: 'normal',
}

/** CSS `font` shorthand for a canvas 2D context at a given pixel size. */
export function cssFont(def: GlyphDefinition, pixelSize: number): string {
  const family = def.fontFamily.includes(',') ? def.fontFamily : `"${def.fontFamily}"`
  return `${def.fontStyle} ${def.fontWeight} ${pixelSize}px ${family}`
}

/**
 * Stable identity for caching and for seeding deterministic target generation.
 * Two definitions that render identically must hash identically, and a change
 * to any field must change the hash.
 */
export function glyphKey(def: GlyphDefinition): string {
  return `${def.grapheme} ${def.fontFamily} ${def.fontWeight} ${def.fontStyle}`
}

/** 32-bit hash of the key, folded into the animation seed for target sampling. */
export function glyphHash(def: GlyphDefinition): number {
  const s = glyphKey(def)
  let h = 0x811c9dc5
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return h >>> 0
}

export function sameGlyph(a: GlyphDefinition, b: GlyphDefinition): boolean {
  return glyphKey(a) === glyphKey(b)
}

/* --- grapheme handling ---------------------------------------------------- */

type SegmenterCtor = new (
  locales?: string | string[],
  options?: { granularity?: 'grapheme' | 'word' | 'sentence' },
) => { segment(input: string): Iterable<{ segment: string }> }

const SegmenterImpl: SegmenterCtor | null =
  typeof Intl !== 'undefined' && 'Segmenter' in Intl
    ? ((Intl as unknown as { Segmenter: SegmenterCtor }).Segmenter)
    : null

const segmenter = SegmenterImpl ? new SegmenterImpl(undefined, { granularity: 'grapheme' }) : null

/**
 * Split into user-perceived characters. `Intl.Segmenter` keeps combining marks,
 * regional-indicator pairs and ZWJ sequences together; the fallback only splits
 * by code point, which is still better than indexing UTF-16 units.
 */
export function splitGraphemes(input: string): string[] {
  if (!input) return []
  if (segmenter) {
    const out: string[] = []
    for (const s of segmenter.segment(input)) out.push(s.segment)
    return out
  }
  return Array.from(input)
}

export interface GraphemeCheck {
  ok: boolean
  grapheme: string
  /** True when the input held more than one grapheme and the rest was dropped. */
  truncated: boolean
  message?: string
}

export function firstGrapheme(input: string): GraphemeCheck {
  const parts = splitGraphemes(input)
  if (parts.length === 0) {
    return { ok: false, grapheme: '', truncated: false, message: 'Enter a character' }
  }
  const g = parts[0]
  if (g.trim().length === 0) {
    return { ok: false, grapheme: g, truncated: false, message: 'Whitespace has no visible glyph' }
  }
  return { ok: true, grapheme: g, truncated: parts.length > 1 }
}

export const graphemeCount = (input: string): number => splitGraphemes(input).length

export const hasSegmenter = (): boolean => segmenter !== null
