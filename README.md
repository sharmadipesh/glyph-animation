# Procedural Glyph Field

A real-time Three.js motion piece: a field of one repeated character that bends
into a large version of *that same character* and releases back to rest. Any
grapheme, any Google Font. 18s, seamless loop, deterministic, exports at
1920×1080 and 1080×1920.

```bash
npm install
npm run dev        # http://localhost:5180
npm run build
npm run typecheck
```

Keys: `space` play/pause · `r` reset · `n` next phase · `h` hide UI · `1`/`2` aspect.
(Shortcuts are suppressed while typing in the character or URL fields.)

## Architecture

```
glyph/       GlyphDefinition · FontLoader · GlyphRasterizer · DistanceTransform
animation/   AnimationController · Timeline · AnimationState
             CharacterField (macro targets + assignment) · GlyphField (lattice)
rendering/   Renderer · GlyphRenderer · GlyphShader · GlyphAtlas · MotionBlur · DebugOverlay
composition/ Composition · AspectRatio
export/      VideoExporter
debug/       DebugControls
```

One `GlyphDefinition` — `{ grapheme, fontFamily, fontWeight, fontStyle }` —
feeds every rasterisation step, so the small instanced glyph and the large macro
form can never disagree about which face they are drawing. Its `glyphKey` is the
atlas cache key and its `glyphHash` is folded into the seed for target sampling.

## Loading Google Fonts safely

The URL is user input, so it is parsed and re-validated rather than trusted:

1. `new URL()` must succeed, and the protocol must be `https:`.
2. The host must be on an allowlist (`fonts.googleapis.com` / `fonts.gstatic.com`).
3. Only the parsed `family` query values are used. **No user text is ever
   injected as CSS** — the only thing that reaches the DOM is the `href` of one
   managed `<link>`, after validation.
4. `family` handles both `css2` (`Playfair+Display:ital,wght@0,400;1,700`) and
   legacy (`Family:400,700italic`) forms; `URLSearchParams` already decodes `+`
   to a space. Multiple families populate a picker.
5. Exactly one `<link id="glyph-font-stylesheet">` exists, re-pointed on each
   change, so repeated edits cannot accumulate elements.
6. The stylesheet load is awaited, then `document.fonts.load(spec, grapheme)`.
   An empty match is probed against `'A'` to tell "family unavailable" apart
   from "family has no glyph for this character".
7. A `RequestToken` guards every await: a slow earlier request that resolves
   after a newer selection is discarded instead of overwriting it.
8. Nothing is installed unless every step succeeds. On failure the previous
   valid character stays on screen and the status line says why.

## Macro-character targets

The old capital-S centreline is gone. Rather than defining a curve per
character, targets are sampled from the font's own rasterised glyph, so counters
and disconnected parts come along for free — the hole in an **A** is simply an
area with no ink, so no sample lands there, and the tittle of an **i** is its own
little cluster.

`CharacterField.buildCharacterField`:

1. Rasterise the grapheme to a ~640px mask via `GlyphRasterizer`, cropped to real
   ink bounds with equal padding on all sides.
2. Signed distance transform of the mask. It answers two questions at once: how
   thick the stroke is here (→ target scale, 0.68–1.0) and which way it runs
   (→ target angle, perpendicular to the gradient, folded upward and clamped).
3. Jittered grid over the ink, cell size = desired spacing, jitter bounded to 30%
   of a cell. Deterministic RNG seeded from `seed ^ glyphHash(def)`.
4. **Thin-stroke snapping**: when a cell centre misses the ink but is within
   0.75 cells of it, the sample steps along the distance-field gradient onto the
   stroke instead of being dropped. Without this, italic swashes and hairlines
   vanish — the Playfair italic `&` went from 70 to 134 targets.
5. Minimum separation (0.55 cells) via a spatial hash, so snapping cannot turn a
   thin stroke into a clump.

`assignTargets` then matches targets to instances by nearest-available search
over a uniform grid, visiting targets in **Morton order** so neighbouring targets
claim neighbouring instances. Travel stays short and, more importantly,
spatially coherent — adjacent glyphs move together instead of crossing. The
search wraps at the domain edges because the field is a torus.

Assignment is baked against the drift offset at `PEAK_TIME`, so travel is
shortest exactly where the character is readable. Targets are rebuilt **only** on
a change of character, font, weight, style, seed, aspect ratio or instance
count — never per frame.

## Easing: why the character does not pop

The shader gets one master `formation` and four independent sub-intervals. Each
is remapped and then eased with quintic smootherstep — `6t⁵ − 15t⁴ + 10t³`,
whose first *and* second derivatives vanish at both ends:

| channel | span of formation | why |
|---|---|---|
| position | 0.00 – 1.00 | leads; uses the whole interval, toroidal shortest path |
| rotation | 0.05 – 0.90 | follows; shortest angular difference, never the long way round |
| scale | 0.20 – 1.00 | arrives late, so the letter is legible from movement first |
| brightness | 0.30 – 1.00 | later still, so nothing flashes white |

A per-instance delay of up to 8% of the interval, derived from where the glyph
sits *in the character* rather than from chance, makes it assemble as one
coordinated sweep. Drift eases down to 12% during formation and back up on
release — never stopped in a frame, never fully stopped.

## Timeline

Continuous throughout; no topology cuts. `formationAt(t)` and `extentAt(t)` are
single shared pure functions called by both the rate integration and
`evaluate()`, so the two cannot disagree at a boundary.

| phase | t | |
|---|---|---|
| 1 baseline field | 0.0–3.0 | formation 0 |
| 2 emergence | 3.0–7.0 | formation rising |
| 3 macro character | 7.0–10.5 | formation reaches 1 at 9.5 |
| 4 contraction | 10.5–13.5 | extent 1 → 0.55, scaled about the centre |
| 5 release | 13.5–18.0 | formation → 0, loops seamlessly |

## Spacing budget

| | portrait, HIGH tier |
|---|---|
| instances | 1860 total, ~760 visible |
| lattice | jittered hex-offset grid, 44% cell jitter, exact torus tiling |
| baseline spacing | ~1.8 glyph heights |
| target spacing | 0.85 × hero quad height ≈ 1.1 ink heights |
| hero scale | 1.9× baseline |

`targetSpacing` is a budget, not a look: much below 0.85 the strokes fuse into a
solid mass, much above and the character goes sparser than the field it is meant
to stand out from.

## Determinism and frame time

Nothing is integrated frame-to-frame. Accumulating quantities (drift distance,
noise time) are integrated once into 240 Hz tracks and sampled by time, so
`renderAtTime(t)` reproduces a frame exactly regardless of how the playhead got
there — verified by hashing the same `t` reached from three different histories.

The render loop uses `requestAnimationFrame` with a monotonic
`performance.now()` clock and clamps `dt` to 1/20 s, so a tab switch or GC stall
becomes one slow frame rather than a lurch. Adaptive quality tier changes rebuild
the lattice and every target, so they are deferred until `formation < 0.001` —
never mid-formation. The per-frame path allocates nothing and rebuilds no
textures.

## Export

`VideoExporter` steps the controller to exactly `frame/fps` and drives a
manually-clocked capture stream, so output is frame-accurate regardless of
machine speed. It refuses to start unless glyph assets are installed — an export
must never silently fall back to another face. Filenames carry the character.

## Known limitations

- **Colour emoji** rasterise through the browser's colour font path and are then
  thresholded to a monochrome mask, so they become silhouettes. Not a supported
  target.
- Very light weights at small extents can yield few targets; the sampler raises
  a clear error rather than emitting an unreadable letter.
- The `hasGlyph` tofu check compares against U+10FFFF's `.notdef`. A font whose
  `.notdef` is blank will pass the check and render nothing visible; the
  rasteriser's empty-ink guard catches that case separately.
- `Intl.Segmenter` is used where available; without it the fallback splits by
  code point, so some ZWJ sequences would be cut short.
