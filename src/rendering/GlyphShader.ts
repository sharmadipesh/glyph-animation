/**
 * The glyph shader.
 *
 * All per-instance state is computed here from (aBase, aRand, aTarget, aForm,
 * uniforms). The CPU never touches a glyph per frame, so the whole field is one
 * draw call and renderAtTime(t) is exact.
 *
 * Pipeline per glyph:
 *
 *   base lattice  -> + diagonal drift, wrapped on the domain torus
 *                 -> slow coherent domain warp (small: spacing must survive)
 *                 -> toroidal shortest path toward its macro-character target
 *                 -> position / rotation / scale / brightness each on their own
 *                    remapped, C2-continuous easing channel
 *
 * The character is never revealed by a size jump: position leads, rotation
 * follows, scale arrives late and brightness later still, so the letter is
 * legible from coordinated movement before any glyph has finished growing.
 */

export const GLYPH_VERT = /* glsl */ `
precision highp float;

#define TAU 6.283185307179586
#define PI  3.141592653589793
#define HALF_PI 1.5707963267948966

in vec3 position;
in vec2 uv;
in vec2 aBase;
in vec4 aRand;
in vec2 aTarget;
in vec4 aForm;      // x weight, y stroke angle, z target scale, w wave phase

uniform float uTime;
uniform vec2  uDomainMin;
uniform vec2  uDomainSize;
uniform vec2  uDrift;
uniform vec2  uDriftDir;

uniform float uFormation;
uniform float uWaveDelay;
uniform vec2  uCharCenter;
uniform float uExtent;
uniform vec4  uPosSpan;    // xy = position channel span, zw = rotation span
uniform vec4  uScaleSpan;  // xy = scale channel span, zw = brightness span

uniform float uWarpAmp;
uniform float uWarpScale;
uniform float uWarpTime;
uniform float uCurlAmp;
uniform float uCurlScale;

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
uniform float uHeroBright;
uniform float uOpacity;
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

/** Quintic smootherstep: zero first AND second derivative at both ends. */
float smoother(float x) {
  x = clamp(x, 0.0, 1.0);
  return x * x * x * (x * (x * 6.0 - 15.0) + 10.0);
}

/** Remap a sub-interval of the master formation, then ease it independently. */
float channel(float f, float lo, float hi) {
  return smoother((f - lo) / max(hi - lo, 1e-4));
}

void main() {
  /* 1. lattice position + diagonal drift, wrapped on the torus. The lattice
        tiles the domain exactly, so mod() wraps seamlessly. */
  vec2 pField = uDomainMin + mod(aBase + uDrift - uDomainMin, uDomainSize);

  /* 2. slow coherent domain warp. Deliberately small: the baseline field has to
        stay evenly spaced, so this bends the field rather than stirring it. */
  vec2 warp = vec2(
    snoise(vec2(pField.x * uWarpScale + uWarpTime,       pField.y * uWarpScale + uSeed)),
    snoise(vec2(pField.x * uWarpScale - uWarpTime * 0.8, pField.y * uWarpScale + uSeed + 31.7))
  ) * uWarpAmp;
  pField += warp;

  /* 3. formation channels.
        A small per-instance delay, driven by where the glyph sits in the
        character rather than by chance, makes the letter assemble as one
        coordinated sweep instead of a scatter of independent particles. */
  float delay  = aForm.w * uWaveDelay;
  float fLocal = clamp((uFormation - delay) / max(1.0 - uWaveDelay, 1e-3), 0.0, 1.0);

  float w      = aForm.x;
  float fPos   = channel(fLocal, uPosSpan.x,   uPosSpan.y)   * w;
  float fRot   = channel(fLocal, uPosSpan.z,   uPosSpan.w)   * w;
  float fScale = channel(fLocal, uScaleSpan.x, uScaleSpan.y) * w;
  float fBri   = channel(fLocal, uScaleSpan.z, uScaleSpan.w) * w;

  /* 4. travel to the target along the shortest wrapped route. Without this a
        glyph near one edge would sprint across the whole frame to reach a
        target just past the opposite edge. */
  // The contraction scales the character about its centre rather than
  // regenerating targets, which keeps the phase-4 move continuous.
  vec2 target = uCharCenter + (aTarget - uCharCenter) * uExtent;
  vec2 delta = target - pField;
  delta -= uDomainSize * floor(delta / uDomainSize + 0.5);
  vec2 p = pField + delta * fPos;

  /* 5. flow field, used for the resting orientation of unassigned glyphs. */
  float ce = 0.08;
  float c1 = snoise(vec2(p.x * uCurlScale + uWarpTime * 0.5, p.y * uCurlScale + ce + uSeed * 0.3));
  float c2 = snoise(vec2(p.x * uCurlScale + uWarpTime * 0.5, p.y * uCurlScale - ce + uSeed * 0.3));
  float c3 = snoise(vec2(p.x * uCurlScale + ce + uWarpTime * 0.5, p.y * uCurlScale + uSeed * 0.3));
  float c4 = snoise(vec2(p.x * uCurlScale - ce + uWarpTime * 0.5, p.y * uCurlScale + uSeed * 0.3));
  vec2 curl = vec2(c1 - c2, -(c3 - c4)) / (2.0 * ce);
  vec2 flow = uDriftDir + curl * uCurlAmp;

  /* 6. resting orientation from a smooth spatial noise so neighbours agree —
        the field must read as a coherent surface, not as spinning particles. */
  float restAngle = snoise(vec2(pField.x * uRotFieldScale + uSeed,
                                pField.y * uRotFieldScale - uSeed)) * uRotChaos;
  vec2 restDir = vec2(-sin(restAngle), cos(restAngle));
  vec2 flowDir = normalize(flow + vec2(1e-6, 0.0));
  vec2 blended = mix(restDir, flowDir, clamp(uAlignBase, 0.0, 1.0));
  vec2 dir = length(blended) < 1e-3 ? restDir : normalize(blended);

  float ang = atan(dir.y, dir.x) - HALF_PI;
  ang += (aRand.w - 0.5) * uRotJitter;
  ang = clamp(ang, -uMaxTilt, uMaxTilt);

  /* 7. rotate toward the stroke angle by the SHORTEST angular difference, so a
        glyph never spins the long way round to reach an equivalent pose. */
  float wanted = clamp(aForm.y * uAlignHero, -uMaxTilt, uMaxTilt);
  float dAng = wanted - ang;
  dAng -= TAU * floor(dAng / TAU + 0.5);
  ang += dAng * fRot;

  /* 8. scale. Restrained variation so every glyph stays legible, and the hero
        lift arrives late and smoothly — never through a threshold. */
  float sv = mix(1.0 - uSizeVar, 1.0 + uSizeVar, aRand.x);
  float heroTarget = mix(1.0, uHeroScale * aForm.z, fScale);
  float size = uBaseSize * sv * heroTarget;

  /* 9. brightness. Subtler than scale and later in the sequence, so the letter
        resolves rather than flashing white. */
  float br = mix(uDimLevel, uHeroBright, fBri);
  br *= mix(1.0 - uBrightVar, 1.0 + uBrightVar, aRand.y);
  br *= uBrightness;

  /* 10. quad expansion. */
  vec2 corner = position.xy * vec2(uGlyphAspect, 1.0) * size;
  corner = rot2(ang) * corner;
  vec2 world = p + corner;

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
