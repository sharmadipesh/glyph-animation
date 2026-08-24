/**
 * The references are monochrome and near-black, with glyphs as a restrained
 * off-white. The renderer therefore works with a single narrow luminance ramp
 * rather than an RGB palette: every glyph picks a value between LUMA.floor and
 * LUMA.peak. Colour management is disabled in Renderer.ts so these values land
 * on screen untouched.
 *
 * The floor sits high on purpose. Background glyphs in the references are still
 * clearly white — the visual hierarchy comes from size, spacing and density,
 * not from fading the field to grey.
 */
export const PALETTE = {
  background: 0x050505,

  peak: 0xf2f2f2, // hero glyphs, on the S
  high: 0xe8e8e8,
  mid: 0xd4d4d4,
  low: 0xbcbcbc,
  floor: 0x8c8c8c, // dimmest background glyph — still clearly off-white
} as const

const srgb = (hex: number): number => ((hex >> 16) & 0xff) / 255

/** Luminance endpoints handed to the shader; everything lerps between them. */
export const LUMA = {
  background: srgb(PALETTE.background),
  floor: srgb(PALETTE.floor),
  peak: srgb(PALETTE.peak),
} as const

export const CSS = {
  bg: '#050505',
  peak: '#f2f2f2',
  high: '#e8e8e8',
  mid: '#959595',
  low: '#6a6a6a',
  floor: '#404040',
  panel: 'rgba(14,14,14,0.92)',
  line: '#2a2a2a',
} as const
