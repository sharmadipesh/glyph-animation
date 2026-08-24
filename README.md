# S — procedural glyph field

A real-time Three.js motion piece: a field of repeated capital-S glyphs that
bends into a large capital S and releases back to rest. 18s, seamless loop,
deterministic, exports at 1920×1080 and 1080×1920.

```bash
npm install
npm run dev        # http://localhost:5180
npm run build
npm run typecheck
```

Keys: `space` play/pause · `r` reset · `n` next phase · `h` hide UI · `1`/`2` aspect.

## The macro-S model

The form is an **open capital-S centreline**, not a closed contour. A signed
distance field can only make rings, lobes and figure eights — it cannot express
a letter with open terminals and a diagonal waist.

`ShapeField.ts` samples 16 Catmull-Rom control points into a 64-point polyline,
in **world space**, with the composition transform and breathing wobble already
baked in. That polyline is uploaded as a small float texture each frame, so the
vertex shader does no shape maths — it just walks the samples, projects onto the
nearest segment, and gets back `(signed lateral offset d, arclength s, tangent)`.

### Spacing-preserving deformation

The field is **warped**, never collapsed:

```
d' = d · (1 − k · exp(−d² / σ²))          k = compress · formation · endTaper(s)
p' = p + normal · (d' − d)                 // pure lateral move
```

This is strictly monotonic in `d`. Its derivative at the centreline is `(1 − k)`
and never reaches zero, so two distinct lateral offsets can never map to the same
place: neighbouring glyphs keep their order, their lanes and their separation.
At `compress = 0.34` the centreline spacing is 66% of baseline — a ~1.5× density
lift, not a pile-up. Longitudinal position is untouched.

Hierarchy comes from four things together, none of them extreme:
`hero = exp(−d'²/band²)` drives moderate scale (1.72×), brightness, and partial
tangent alignment, on top of that moderate compression.

### Spacing budget

The baseline ratio is a budget, not just a look:

| | value |
|---|---|
| instances (portrait, HIGH) | 1860 total, ~760 visible |
| lattice | jittered hex-offset grid, 44% cell jitter, exact torus tiling |
| centre-to-centre | 0.0724 world units |
| drawn letter height | 0.040 world units ≈ **1.5% of frame height** |
| baseline ratio | **~1.8 glyph heights** |
| inside the hero band | 1.8 × 0.66 / 1.72 ≈ **0.7** — glyphs just touch, lanes stay readable |

Start from a tighter baseline and the S becomes a solid mass. `REFERENCE_COUNT`
rescales glyph size if the count changes, so the ratio holds anywhere the panel
or the adaptive tier puts it.

## Timeline

Continuous throughout — no topology cuts, no hard resets. Only `formation`
(how strongly the field bends into the S) and `extent` (how large it is) change.
Every branch agrees with its neighbour in value *and* velocity at the boundary.

| phase | t | |
|---|---|---|
| 1 baseline field | 0.0–3.0 | formation 0 — no hidden contour |
| 2 S emergence | 3.0–7.0 | formation → 0.6 |
| 3 readable capital S | 7.0–10.5 | formation → 1.0 at t≈9.5 |
| 4 central contraction | 10.5–13.5 | extent → 0.42, field relaxes to baseline |
| 5 release | 13.5–18.0 | formation → 0, loops seamlessly into phase 1 |

## Architecture

```
animation/   AnimationController · Timeline · AnimationState
             ShapeField (S centreline + CPU twin) · DensityField · VectorField · GlyphField
rendering/   Renderer · GlyphRenderer · GlyphShader · GlyphAtlas · MotionBlur · DebugOverlay
composition/ Composition · AspectRatio
export/      VideoExporter
debug/       DebugControls
```

All per-glyph state is computed in the vertex shader from `(aBase, aRand,
uniforms)`. The CPU never touches a glyph after the lattice is built, so the
whole field is one draw call and `renderAtTime(t)` is exact.

**Determinism.** Nothing is integrated frame-to-frame. Quantities that must
accumulate (drift distance, noise time, wobble phase) are integrated once at
construction into 240 Hz tracks and sampled by time. Verified: the same `t`
produces a bit-identical frame from three different playhead histories.

**The glyph** is drawn procedurally — no font — as a stroked S-spine with round
caps, converted to a true SDF via an exact euclidean distance transform, so one
190×256 texture stays crisp from 8px to 300px. Atlas rows are written bottom-up:
the raster is y-down but UV `v` runs up, and a vertically mirrored S is a
backwards S that still reads as "a glyph" at field size.

**Aspect** is a recomposition, not a crop. World units are chosen so the visible
*area* is constant, keeping glyph size and density identical between formats;
each format then re-proportions the S and the overscan independently.

**Export.** `VideoExporter` steps the controller to exactly `frame/fps` and
drives a manually-clocked capture stream, so output is frame-accurate regardless
of machine speed. `captureFrames()` is the hook for a WebCodecs or PNG-sequence
encoder.
