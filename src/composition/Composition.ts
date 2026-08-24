import { ASPECTS, type AspectKey } from './AspectRatio'

export interface Rect {
  minX: number
  minY: number
  maxX: number
  maxY: number
  width: number
  height: number
}

/**
 * Per-aspect compositional intent.
 *
 * The two formats are not the same frame cropped. World units are chosen so the
 * *visible area* is constant (VISIBLE_AREA), which keeps on-screen glyph density
 * and glyph size identical between formats — then each format re-proportions the
 * structure itself:
 *
 *   16:9  the form widens slightly and the field spreads further horizontally,
 *         so the loop reads as a wide band with air either side.
 *   9:16  the form stretches vertically and the field gains vertical extent,
 *         so the composition is built around a tall central column.
 */
export interface CompositionLayout {
  aspect: AspectKey
  ratio: number
  /** Rect the camera sees, in world units. */
  view: Rect
  /** Rect the glyph lattice tiles, always larger than `view`. */
  domain: Rect
  /**
   * Scale of the capital-S centreline. The curve spans 2.0 units in shape
   * space, so world height = 2 * shapeScale * shapeStretchY.
   */
  shapeScale: number
  /** Non-uniform stretch applied in shape space, before the world transform. */
  shapeStretchX: number
  shapeStretchY: number
  /** Centre of the macro form, world units. */
  centerX: number
  centerY: number
  /** Resting orientation of the form (radians). */
  shapeAxis: number
  /** Extra multiplier on instance count so density survives the area change. */
  countScale: number
}

const VISIBLE_AREA = 4.0

function makeRect(cx: number, cy: number, w: number, h: number): Rect {
  return {
    minX: cx - w / 2,
    minY: cy - h / 2,
    maxX: cx + w / 2,
    maxY: cy + h / 2,
    width: w,
    height: h,
  }
}

export function buildLayout(aspect: AspectKey, overscan: number): CompositionLayout {
  const ratio = ASPECTS[aspect].ratio

  // Constant visible area => constant apparent glyph density across formats.
  const viewH = Math.sqrt(VISIBLE_AREA / ratio)
  const viewW = viewH * ratio
  const view = makeRect(0, 0, viewW, viewH)

  const landscape = ratio > 1

  // Overscan is biased along the drift axis so the field never runs dry at the
  // edge the glyphs stream in from.
  const overX = landscape ? overscan * 1.35 : overscan
  const overY = landscape ? overscan : overscan * 1.35
  const domain = makeRect(0, 0, viewW * (1 + overX * 2), viewH * (1 + overY * 2))

  if (landscape) {
    // Landscape is a recomposition, not a crop: the S keeps close to its
    // natural proportions and the extra width goes to the surrounding field,
    // which spreads outward past both edges. It sits shorter than in portrait
    // so the breathing wobble never pushes the upper lobe off the top edge.
    return {
      aspect,
      ratio,
      view,
      domain,
      shapeScale: (viewH * 0.70) / 2,
      shapeStretchX: 1.2,
      shapeStretchY: 1.0,
      centerX: viewW * -0.01,
      centerY: viewH * 0.005,
      shapeAxis: 0,
      countScale: 1.0,
    }
  }

  // Portrait is the primary reference. At full formation the S stands about
  // 68% of frame height and its widest sections reach roughly 76% of frame
  // width, leaving background glyphs on all four sides with both lobes
  // uncropped. The centreline spans 2.0 units in shape space, hence the /2.
  return {
    aspect,
    ratio,
    view,
    domain,
    shapeScale: (viewH * 0.68) / 2,
    shapeStretchX: 1.12,
    shapeStretchY: 1.0,
    centerX: viewW * 0.005,
    centerY: viewH * 0.005,
    shapeAxis: 0,
    countScale: 1.0,
  }
}

/** Pixels per world unit at a given backing-store size — used for glyph dilation. */
export function pixelsPerUnit(layout: CompositionLayout, pixelHeight: number): number {
  return pixelHeight / layout.view.height
}
