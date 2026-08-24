import { CURVE_SAMPLES } from '../animation/ShapeField'

/**
 * The glyph shader.
 *
 * All per-instance state is computed here from (aBase, aRand, uniforms). The CPU
 * never touches a glyph after the lattice is built, so renderAtTime(t) is exact
 * and the whole field costs one draw call.
 *
 * Pipeline per glyph:
 *
 *   base lattice   -> + diagonal drift, wrapped on the domain torus
 *                  -> slow coherent domain warp (small: spacing must survive)
 *                  -> nearest point on the capital-S centreline
 *                  -> MONOTONIC lateral compression (never a collapse)
 *                  -> hero = exp(-d'^2 / band^2)  -> scale / brightness / align
 *                  -> flow = drift + S tangent + curl  -> rotation
 *
 * The centreline arrives as a world-space polyline in `uCurve`, rebuilt each
 * frame by SCurve in ShapeField.ts, which is also the CPU twin used by the
 * debug overlays.
 */

export const GLYPH_VERT = /* glsl */ `
precision highp float;

#define CURVE_N ${CURVE_SAMPLES}
#define TAU 6.283185307179586
#define HALF_PI 1.5707963267948966

in vec3 position;
in vec2 uv;
in vec2 aBase;
in vec4 aRand;

uniform float uTime;
uniform vec2  uDomainMin;
uniform vec2  uDomainSize;
uniform vec2  uDrift;
uniform vec2  uDriftDir;

uniform sampler2D uCurve;
uniform float uFormation;
uniform float uCompress;
uniform float uSigma;
uniform float uBand;

uniform float uWarpAmp;
uniform float uWarpScale;
uniform float uWarpTime;
uniform float uCurlAmp;
uniform float uCurlScale;
uniform float uFlowAlong;

uniform float uBaseSize;
uniform float uHeroScale;
uniform float uSizeVar;
uniform float uAlignBase;
uniform float uAlignHero;
uniform float uRotChaos;
uniform float uRotFieldScale;
uniform float uRotJitter;
uniform float uMaxTilt;
uniform float uDimLevel;
uniform float uBrightness;
uniform float uBrightVar;
uniform float uOpacity;
uniform float uSmear;
uniform float uPxPerUnit;
uniform float uDilateRef;
uniform float uGlyphAspect;
uniform float uSeed;

uniform mat4 modelViewMatrix;
uniform mat4 projectionMatrix;

out vec2  vUv;
out float vBright;
out float vAlpha;
out float vDilate;

/* --- Ashima simplex noise (mirrored in core/noise.ts) --------------------- */
vec3 mod289_3(vec3 x){ return x - floor(x * (1.0 / 289.0)) * 289.0; }
vec2 mod289_2(vec2 x){ return x - floor(x * (1.0 / 289.0)) * 289.0; }
vec3 permute3(vec3 x){ return mod289_3(((x * 34.0) + 1.0) * x); }

float snoise(vec2 v) {
  const vec4 C = vec4(0.211324865405187, 0.366025403784439,
                     -0.577350269189626, 0.024390243902439);
  vec2 i  = floor(v + dot(v, C.yy));
  vec2 x0 = v - i + dot(i, C.xx);
  vec2 i1 = (x0.x > x0.y) ? vec2(1.0, 0.0) : vec2(0.0, 1.0);
  vec4 x12 = x0.xyxy + C.xxzz;
  x12.xy -= i1;
  i = mod289_2(i);
  vec3 p = permute3(permute3(i.y + vec3(0.0, i1.y, 1.0)) + i.x + vec3(0.0, i1.x, 1.0));
  vec3 m = max(0.5 - vec3(dot(x0, x0), dot(x12.xy, x12.xy), dot(x12.zw, x12.zw)), 0.0);
  m = m * m; m = m * m;
  vec3 x = 2.0 * fract(p * C.www) - 1.0;
  vec3 h = abs(x) - 0.5;
  vec3 ox = floor(x + 0.5);
  vec3 a0 = x - ox;
  m *= 1.79284291400159 - 0.85373472095314 * (a0 * a0 + h * h);
  vec3 g;
  g.x  = a0.x  * x0.x  + h.x  * x0.y;
  g.yz = a0.yz * x12.xz + h.yz * x12.yw;
  return 130.0 * dot(m, g);
}

mat2 rot2(float a){ float s = sin(a), c = cos(a); return mat2(c, -s, s, c); }

/**
 * Nearest point on the S centreline.
 * Returns (signed lateral offset, arclength 0..1, tangent.xy).
 * Exact twin of SCurve.nearest() on the CPU.
 */
vec4 nearestOnCurve(vec2 q) {
  float best = 1e9;
  float bd = 0.0, bs = 0.0;
  vec2  bt = vec2(0.0, 1.0);

  vec2 a = texelFetch(uCurve, ivec2(0, 0), 0).xy;
  for (int i = 1; i < CURVE_N; i++) {
    vec2 b = texelFetch(uCurve, ivec2(i, 0), 0).xy;
    vec2 ab = b - a;
    float l2 = max(dot(ab, ab), 1e-9);
    float h = clamp(dot(q - a, ab) / l2, 0.0, 1.0);
    vec2 diff = q - (a + ab * h);
    float dist2 = dot(diff, diff);
    if (dist2 < best) {
      best = dist2;
      vec2 t = ab * inversesqrt(l2);
      bt = t;
      bd = dot(diff, vec2(-t.y, t.x));
      bs = (float(i - 1) + h) / float(CURVE_N - 1);
    }
    a = b;
  }
  return vec4(bd, bs, bt);
}

/** Fade the influence at the open terminals so the S ends cleanly. */
float endTaper(float s) {
  return min(smoothstep(0.0, 0.05, s), smoothstep(1.0, 0.95, s)) * 0.85 + 0.15;
}

void main() {
  /* 1. lattice position + diagonal drift, wrapped on the torus. The lattice
        tiles the domain exactly, so mod() wraps seamlessly. */
  vec2 p = uDomainMin + mod(aBase + uDrift - uDomainMin, uDomainSize);

  /* 2. slow coherent domain warp. Deliberately small: the baseline field has to
        stay evenly spaced, so this bends the field rather than stirring it. */
  vec2 warp = vec2(
    snoise(vec2(p.x * uWarpScale + uWarpTime,       p.y * uWarpScale + uSeed)),
    snoise(vec2(p.x * uWarpScale - uWarpTime * 0.8, p.y * uWarpScale + uSeed + 31.7))
  ) * uWarpAmp;
  p += warp;

  /* 3. project onto the capital-S centreline. */
  vec4 nc = nearestOnCurve(p);
  float d = nc.x;
  float s = nc.y;
  vec2  tang = nc.zw;
  vec2  norm = vec2(-tang.y, tang.x);

  /* 4. lateral compression.
        Strictly monotonic in d, so neighbouring glyphs keep their order and
        their spacing: the derivative at the centreline is (1 - k) and never
        reaches zero. This is a coordinate warp, not an attractor — several
        lattice lanes stay several lanes instead of piling onto one contour. */
  float k = uCompress * uFormation * endTaper(s);
  float g = exp(-(d * d) / (uSigma * uSigma));
  float d2 = d * (1.0 - k * g);
  vec2  p2 = p + norm * (d2 - d);

  /* 5. hierarchy weight. */
  float hb = d2 / max(uBand, 1e-4);
  float hero = exp(-hb * hb) * uFormation * endTaper(s);

  /* 6. flow field -> glyph orientation. */
  float ce = 0.08;
  float c1 = snoise(vec2(p2.x * uCurlScale + uWarpTime * 0.5, p2.y * uCurlScale + ce + uSeed * 0.3));
  float c2 = snoise(vec2(p2.x * uCurlScale + uWarpTime * 0.5, p2.y * uCurlScale - ce + uSeed * 0.3));
  float c3 = snoise(vec2(p2.x * uCurlScale + ce + uWarpTime * 0.5, p2.y * uCurlScale + uSeed * 0.3));
  float c4 = snoise(vec2(p2.x * uCurlScale - ce + uWarpTime * 0.5, p2.y * uCurlScale + uSeed * 0.3));
  vec2 curl = vec2(c1 - c2, -(c3 - c4)) / (2.0 * ce);

  vec2 flow = uDriftDir + tang * uFlowAlong * hero + curl * uCurlAmp;

  /* 7. rotation.
        Resting orientation comes from a smooth spatial noise so neighbours
        agree — the references show a coherent directional field, not particles
        spinning independently. Hero glyphs rotate toward the S tangent, but
        only partially, and a small deterministic jitter keeps them from
        locking into a single angle. Directions are blended as vectors, never
        as angles, so there is no wrap discontinuity. */
  float restAngle = snoise(vec2(p.x * uRotFieldScale + uSeed, p.y * uRotFieldScale - uSeed))
                  * uRotChaos;
  vec2 restDir = vec2(-sin(restAngle), cos(restAngle));
  vec2 flowDir = normalize(flow + vec2(1e-6, 0.0));
  vec2 tangDir = tang;
  // Keep the tangent pointing the same way as the resting direction so the
  // glyph never flips 180 degrees as hero rises.
  tangDir *= (dot(tangDir, restDir) < 0.0) ? -1.0 : 1.0;

  vec2 target = normalize(mix(flowDir, tangDir, hero));
  float alignAmt = clamp(mix(uAlignBase, uAlignHero, hero), 0.0, 1.0);
  vec2 blended = mix(restDir, target, alignAmt);
  vec2 dir = length(blended) < 1e-3 ? target : normalize(blended);

  float ang = atan(dir.y, dir.x) - HALF_PI;
  ang += (aRand.w - 0.5) * uRotJitter;

  // The glyph has 180-degree rotational symmetry, so fold the angle into
  // (-90, 90] first — that costs nothing visually — then clamp the tilt. Where
  // the S waist runs horizontal, unclamped tangent alignment would lay every
  // hero glyph on its side and it would stop reading as a letter. Clamping
  // keeps the flow legible as flow.
  ang = mod(ang + HALF_PI, 3.14159265) - HALF_PI;
  ang = clamp(ang, -uMaxTilt, uMaxTilt);

  /* 8. scale. Restrained variation so every glyph stays legible, with a
        moderate hero lift — the form is carried by compression and alignment,
        not by inflating a few glyphs. */
  float sv = mix(1.0 - uSizeVar, 1.0 + uSizeVar, aRand.x);
  float size = uBaseSize * sv * mix(1.0, uHeroScale, hero);

  /* 9. brightness. Restrained: the references are near-uniform off-white, with
        hierarchy carried mostly by size and density. */
  float br = mix(uDimLevel, 1.0, hero);
  br *= mix(1.0 - uBrightVar, 1.0 + uBrightVar, aRand.y);
  br *= uBrightness;

  /* 10. quad expansion, plus an optional directional smear (off by default). */
  vec2 corner = position.xy * vec2(uGlyphAspect, 1.0) * size;
  corner = rot2(ang) * corner;

  float sm = uSmear * clamp(length(flow) * 0.5, 0.0, 3.0) * hero;
  if (sm > 0.001) {
    vec2 sdir = flowDir;
    vec2 sperp = vec2(-sdir.y, sdir.x);
    corner = sdir * (dot(corner, sdir) * (1.0 + sm)) + sperp * dot(corner, sperp);
    br *= 1.0 / (1.0 + sm * 0.55);
  }

  vec2 world = p2 + corner;

  // Sub-pixel glyphs thin out and flicker; nudge the SDF threshold outward as
  // they shrink so the field stays legible at export resolution.
  float px = size * uPxPerUnit;
  vDilate = 0.10 * clamp(1.0 - px / max(uDilateRef, 1.0), 0.0, 1.0);

  vUv = uv;
  vBright = br;
  vAlpha = uOpacity;

  gl_Position = projectionMatrix * modelViewMatrix * vec4(world, 0.0, 1.0);
}
`

export const GLYPH_FRAG = /* glsl */ `
precision highp float;

in vec2  vUv;
in float vBright;
in float vAlpha;
in float vDilate;

uniform sampler2D uGlyph;
uniform float uLumaFloor;
uniform float uLumaPeak;
uniform float uAA;

out vec4 fragColor;

void main() {
  // Signed distance, 0.5 encoded at the glyph edge.
  float sd = texture(uGlyph, vUv).r - 0.5 + vDilate;
  float w = max(fwidth(sd), 0.0009) * uAA;
  float a = smoothstep(-w, w, sd);
  if (a < 0.004) discard;

  // Monochrome: one restrained luminance ramp across the off-white palette.
  float luma = mix(uLumaFloor, uLumaPeak, clamp(vBright, 0.0, 1.0));
  float alpha = a * vAlpha;
  fragColor = vec4(vec3(luma * alpha), alpha);
}
`
