// How a frame of the kit is drawn: the scene, its ink lines, the lens blur, the glow and the grade,
// in that order. Own shaders instead of a post-processing package: one small dependency less, and
// every pass is a pure function of the frame. Sizes are in px of a 1080-wide picture and follow the
// real buffer, so a small preview and the final render look the same.
import * as THREE from "three";
import type { CameraState } from "./camera";
import { SET_SHADOW_SIZE, type SetShadow } from "./card";
import { sunDirection, type Light } from "./light";
import { clamp, rad } from "./math";

/** Objects the ink pass ignores: drawn characters (they carry their own outline), sky, effects. */
export const NO_INK = 1;
/** Pieces of the set that cast a shadow (with ink, or marked `userData.set`), while the set's own shadows are drawn. */
const SET = 3;

export type InkOptions = {
  /** Line width in px at 1080 wide, for things ~6 m away (default 4.2; 0 turns the ink off). */
  width?: number;
  color?: string;
};

/**
 * The finish of the picture, each part a strength (0 off, 1 the default). What each costs: `docs/shorts-3d-api.md`,
 * "Finish". The editor's player draws them with fewer taps.
 */
export type PictureFinish = {
  /** Shade in creases and where things touch: feet on the ground, a hand on a cup, corners. Default 1 in "real", 0 in "toon". */
  occlusion?: number;
  /** Fine film grain, new every frame; it also hides the steps of skies and soft gradients. Default 1. */
  grain?: number;
  /**
   * How much of a frame the shutter is open: 0.25 by default (a quarter frame, so a moving camera stays readable), 0.5
   * a film camera's, 0 no motion blur. Only the camera's own motion blurs, and its trail is capped (12 px at 1440 wide,
   * up to 18 on a whip pan).
   */
  shutter?: number;
  /** Rays of light round a low sun (morning, sunset) in the picture or just off it. Default 1. */
  rays?: number;
  /** How much bright points open into discs in the lens blur (`blur` on the camera). Default 1. */
  bokeh?: number;
};

/** The finish each look starts from. */
export const PICTURE_FINISH: Record<"real" | "toon", Required<PictureFinish>> = {
  real: { occlusion: 1, grain: 1, shutter: 0.25, rays: 1, bokeh: 1 },
  toon: { occlusion: 0, grain: 1, shutter: 0.25, rays: 1, bokeh: 1 },
};

/** What a frame's finish needs besides the camera itself: the frame (for the grain) and the cameras around it (for the blur). */
export type FrameFinish = { finish: Required<PictureFinish>; frame: number; prev?: CameraState; next?: CameraState };

const FS_VERT = /* glsl */ `
out vec2 vUv;
void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`;

const DEPTH_FN = /* glsl */ `
uniform float cNear;
uniform float cFar;
float viewDist(sampler2D t, vec2 uv) {
  float z = textureLod(t, uv, 0.0).x;
  return (cNear * cFar) / max(cFar - z * (cFar - cNear), 1e-6);
}`;

// 1/distance is linear across a flat surface seen in perspective, so its second difference is zero
// on any plane: floors seen at a low angle don't fill with false lines.
const INK_FRAG = /* glsl */ `
precision highp float;
in vec2 vUv;
out vec4 outColor;
uniform sampler2D tNormal;
uniform sampler2D tWorldDepth;
uniform sampler2D tDepth;
uniform vec2 texel;
uniform float width;
uniform vec3 upView;
${DEPTH_FN}
const vec2 DIR[4] = vec2[4](vec2(1.0, 0.0), vec2(0.0, 1.0), vec2(0.7071, 0.7071), vec2(0.7071, -0.7071));
vec3 normalAt(vec2 uv) { return textureLod(tNormal, uv, 0.0).xyz * 2.0 - 1.0; }
void main() {
  float d0 = viewDist(tWorldDepth, vUv);
  // Under a character's soft edge the line goes on: ended at it, the line would stop a pixel short.
  float front = max(max(viewDist(tDepth, vUv + vec2(texel.x, 0.0)), viewDist(tDepth, vUv - vec2(texel.x, 0.0))),
    max(viewDist(tDepth, vUv + vec2(0.0, texel.y)), viewDist(tDepth, vUv - vec2(0.0, texel.y))));
  // Something drawn on top (a character) hides the lines behind it. Compared with the nearest
  // neighbour: the two depths are sampled differently, so on an edge they don't agree.
  float near = min(d0, min(min(viewDist(tWorldDepth, vUv + vec2(texel.x, 0.0)), viewDist(tWorldDepth, vUv - vec2(texel.x, 0.0))),
    min(viewDist(tWorldDepth, vUv + vec2(0.0, texel.y)), viewDist(tWorldDepth, vUv - vec2(0.0, texel.y)))));
  if (front < near * 0.9985 - 0.002) { outColor = vec4(0.0); return; }
  float w = width * clamp(1.12 - 0.16 * log2(max(d0, 1.0) / 6.0), 0.45, 1.3);
  vec4 n0 = textureLod(tNormal, vUv, 0.0);
  // Not on the ground: a long floor seen almost edge-on isn't that exact, and would get false lines.
  float wall = 1.0 - smoothstep(0.8, 0.95, dot(n0.xyz * 2.0 - 1.0, upView));
  float ink = 0.0;
  for (int i = 0; i < 4; i++) {
    for (int k = 1; k <= 2; k++) {
      float r = w * (k == 1 ? 0.28 : 0.5);
      vec2 o = DIR[i] * texel * max(r, 0.75);
      float da = viewDist(tWorldDepth, vUv + o);
      float db = viewDist(tWorldDepth, vUv - o);
      float lap = abs(1.0 / da + 1.0 / db - 2.0 / d0) * min(d0, min(da, db));
      float edge = smoothstep(0.003, 0.009, lap);
      // A small step (a window's glass in its frame) is told from a bend by looking further out: the
      // jump of a step stays the same, a bend's keeps growing.
      vec2 o2 = o * 1.7;
      float ea = viewDist(tWorldDepth, vUv + o2);
      float eb = viewDist(tWorldDepth, vUv - o2);
      float lap2 = abs(1.0 / ea + 1.0 / eb - 2.0 / d0) * min(d0, min(ea, eb));
      edge = max(edge, smoothstep(0.0011, 0.0018, lap) * smoothstep(0.62, 0.85, lap / max(lap2, 1e-6)) * step(lap, 0.012) * wall);
      vec3 na = normalAt(vUv + o);
      vec3 nb = normalAt(vUv - o);
      // Between its two sides, and not against the pixel itself: the side of a frame seen almost edge-on
      // covers a pixel here and there, and would draw the line in pieces.
      float flatness = 1.0 - smoothstep(0.003, 0.012, lap);
      float crease = smoothstep(0.22, 0.55, 1.0 - dot(na, nb)) * flatness * n0.a;
      ink = max(ink, max(edge, crease * (k == 1 ? 0.95 : 0.55)));
    }
  }
  float fade = 1.0 - smoothstep(70.0, 220.0, min(d0, min(viewDist(tWorldDepth, vUv + texel * w), viewDist(tWorldDepth, vUv - texel * w))));
  outColor = vec4(ink * fade, 0.0, 0.0, 1.0);
}`;

/** A fixed scatter of 0..1 per pixel (interleaved gradient noise): the same on every card, no texture. */
const IGN_FN = /* glsl */ `
float ign(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }`;

// Shade in creases and where things touch, from the depth alone, at half the picture's size. Each pair of taps
// across the pixel is compared with the plane through it (1/distance is linear on a plane): only a hollow
// counts, so a floor seen low stays clean, and what stands far in front of it (a silhouette) is left out, so
// nothing gets a dark halo. Adapted from animation-engine's finish pass (Apache-2.0, THIRD_PARTY.md).
const AO_FRAG = /* glsl */ `
precision highp float;
in vec2 vUv;
out vec4 outColor;
uniform sampler2D tDepth;
uniform vec2 texel;
uniform float pxScale;
uniform float tanHalf;
uniform float aspect;
uniform int taps;
uniform float reach;
${DEPTH_FN}
${IGN_FN}
void main() {
  float d0 = viewDist(tDepth, vUv);
  if (d0 > reach) { outColor = vec4(0.0, d0, 0.0, 1.0); return; }
  float mPerUv = 2.0 * d0 * tanHalf;
  float a0 = ign(gl_FragCoord.xy) * 6.2831853;
  float occ = 0.0;
  for (int i = 0; i < 8; i++) {
    if (i >= taps) break;
    float fi = float(i) * 8.0 / float(taps);
    float ang = a0 + float(i) * 2.39996323;
    vec2 o = vec2(cos(ang), sin(ang)) * (3.0 + fi * 2.4) * pxScale * texel;
    float da = viewDist(tDepth, vUv + o);
    float db = viewDist(tDepth, vUv - o);
    float lap = 1.0 / da + 1.0 / db - 2.0 / d0;
    float dn = min(da, db);
    // How far the nearer tap stands out of the plane, in metres, and how steep that is for its distance.
    float e = max(lap, 0.0) * dn * dn;
    float across = length(o * vec2(aspect, 1.0)) * mPerUv;
    occ += smoothstep(0.08, 0.6, e / max(across, 1e-4)) * (1.0 - smoothstep(0.07, 0.45, e));
  }
  occ /= float(taps);
  occ *= 1.0 - smoothstep(reach * 0.6, reach, d0);
  outColor = vec4(occ, d0, 0.0, 1.0);
}`;

// The camera's own motion blur: where each pixel's point was half a shutter before and will be half a shutter
// after, from the depth and the cameras of the frames around it, and the picture gathered along that line. A
// still camera skips the pass (see `Pipeline.motion`); a slow one takes a single tap. Points near the subject
// may move with it (`track`), so what the camera follows stays sharp while the background streaks. The trail is
// capped in px (`maxPx`): faces, hands and what is said must stay readable on a camera that is nearly always moving.
const MOTION_FRAG = /* glsl */ `
precision highp float;
in vec2 vUv;
out vec4 outColor;
uniform sampler2D tColor;
uniform sampler2D tDepth;
uniform mat4 toWorld;
uniform mat4 prevVP;
uniform mat4 nextVP;
uniform float sideA;
uniform float sideB;
uniform vec3 lookNow;
uniform vec3 lookA;
uniform vec3 lookB;
uniform float track;
uniform vec2 outSize;
uniform int maxTaps;
uniform float maxPx;
uniform float reachPx;
${IGN_FN}
vec2 onScreen(mat4 vp, vec3 p, vec2 fallback) {
  vec4 c = vp * vec4(p, 1.0);
  return c.w > 1e-4 ? c.xy / c.w * 0.5 + 0.5 : fallback;
}
void main() {
  // The nearest depth around the pixel: a character's ink outline lies just outside its body and may carry the
  // background's depth, which moves far more; it takes the character's motion instead and keeps its line.
  float z = textureLod(tDepth, vUv, 0.0).x;
  vec2 rp = reachPx / outSize;
  for (int i = 0; i < 8; i++) {
    float an = float(i) * 0.7853982;
    vec2 d = vec2(cos(an), sin(an));
    z = min(z, min(textureLod(tDepth, vUv + d * rp * 0.45, 0.0).x, textureLod(tDepth, vUv + d * rp, 0.0).x));
  }
  vec4 wp = toWorld * vec4(vUv * 2.0 - 1.0, z * 2.0 - 1.0, 1.0);
  vec3 p = wp.xyz / wp.w;
  vec3 dl = p - lookNow;
  float moves = track * (1.0 - smoothstep(1.2, 2.6, length(dl * vec3(1.0, 0.55, 1.0))));
  vec2 a = vUv + (onScreen(prevVP, p + lookA * moves, vUv) - vUv) * sideA;
  vec2 b = vUv + (onScreen(nextVP, p + lookB * moves, vUv) - vUv) * sideB;
  vec2 span = b - a;
  float px = length(span * outSize);
  if (px > maxPx) { vec2 mid = (a + b) * 0.5; span *= maxPx / px; a = mid - span * 0.5; px = maxPx; }
  int n = int(clamp(ceil(px / 1.5), 1.0, float(maxTaps)));
  if (n <= 1) { outColor = vec4(textureLod(tColor, vUv, 0.0).rgb, 1.0); return; }
  float j = ign(gl_FragCoord.xy);
  vec3 acc = vec3(0.0);
  for (int i = 0; i < 32; i++) {
    if (i >= n) break;
    acc += textureLod(tColor, clamp(a + span * ((float(i) + j) / float(n)), vec2(0.0), vec2(1.0)), 0.0).rgb;
  }
  outColor = vec4(acc / float(n), 1.0);
}`;

// Light rays when the sun is low: bright sky near the sun, gathered along the way to it, so whatever stands in
// front of it cuts the light into shafts. A quarter of the picture's size; the sun may be a little off it.
const RAYS_FRAG = /* glsl */ `
precision highp float;
in vec2 vUv;
out vec4 outColor;
uniform sampler2D tColor;
uniform sampler2D tDepth;
uniform vec2 sunUv;
uniform float aspect;
uniform int steps;
${IGN_FN}
void main() {
  vec2 to = sunUv - vUv;
  float far = length(to * vec2(aspect, 1.0));
  vec2 stepUv = to * min(1.0, 0.7 / max(far, 1e-4)) / float(steps);
  vec2 p = vUv + stepUv * ign(gl_FragCoord.xy);
  float fall = 1.0;
  float sum = 0.0;
  for (int i = 0; i < 32; i++) {
    if (i >= steps) break;
    if (p.x >= 0.0 && p.x <= 1.0 && p.y >= 0.0 && p.y <= 1.0) {
      float sky = step(0.99999, textureLod(tDepth, p, 0.0).x);
      float l = dot(textureLod(tColor, p, 0.0).rgb, vec3(0.2126, 0.7152, 0.0722));
      float near = exp(-length((p - sunUv) * vec2(aspect, 1.0)) * 3.2);
      sum += sky * smoothstep(0.4, 1.0, l) * near * fall;
    }
    fall *= 0.955;
    p += stepUv;
  }
  outColor = vec4(vec3(sum * 3.0 / float(steps)), 1.0);
}`;

const COMBINE_FRAG = /* glsl */ `
precision highp float;
in vec2 vUv;
out vec4 outColor;
uniform sampler2D tColor;
uniform sampler2D tInk;
uniform sampler2D tDepth;
uniform sampler2D tAo;
uniform vec2 texel;
uniform vec2 aoTexel;
uniform vec3 aoTint;
uniform float aoOn;
uniform vec3 inkColor;
uniform vec3 fogColor;
uniform vec2 fogRange;
uniform float inkOn;
${DEPTH_FN}
void main() {
  vec3 c = textureLod(tColor, vUv, 0.0).rgb;
  if (aoOn > 0.5) {
    // Brought up from half size by depth: a tap on another surface doesn't count, so the shade stays on its own side
    // of an edge. The five taps also smooth the scatter of the shade's own taps.
    float d = viewDist(tDepth, vUv);
    float sum = 0.0;
    float w = 0.0;
    for (int i = 0; i < 5; i++) {
      vec2 o = i == 0 ? vec2(0.0) : vec2(i < 3 ? 1.0 : -1.0, (i & 1) == 1 ? 1.0 : -1.0) * aoTexel;
      vec4 s = textureLod(tAo, vUv + o, 0.0);
      float k = exp(-abs(s.g - d) / (0.02 * d + 0.03));
      sum += s.r * k;
      w += k;
    }
    c *= 1.0 - aoTint * (w > 1e-3 ? sum / w : 0.0);
  }
  if (inkOn > 0.5) {
    float m = textureLod(tInk, vUv, 0.0).r * 4.0;
    m += (textureLod(tInk, vUv + vec2(texel.x, 0.0), 0.0).r + textureLod(tInk, vUv - vec2(texel.x, 0.0), 0.0).r
        + textureLod(tInk, vUv + vec2(0.0, texel.y), 0.0).r + textureLod(tInk, vUv - vec2(0.0, texel.y), 0.0).r) * 2.0;
    m += textureLod(tInk, vUv + texel, 0.0).r + textureLod(tInk, vUv - texel, 0.0).r
       + textureLod(tInk, vUv + vec2(texel.x, -texel.y), 0.0).r + textureLod(tInk, vUv + vec2(-texel.x, texel.y), 0.0).r;
    m /= 16.0;
    float d = viewDist(tDepth, vUv);
    vec3 ink = mix(inkColor, fogColor, 0.75 * smoothstep(fogRange.x, fogRange.y, d));
    // In gamma space: thin lines keep the weight they have on paper.
    c = pow(mix(pow(max(c, 0.0), vec3(1.0 / 2.2)), pow(max(ink, 0.0), vec3(1.0 / 2.2)), m * 0.94), vec3(2.2));
  }
  outColor = vec4(c, 1.0);
}`;

const COC_FN = /* glsl */ `
uniform float focus;
uniform float blur;
uniform float pxScale;
#define MAX_COC 26.0
float cocAt(float d) {
  float c = blur * (1.0 - focus / max(d, 1e-3));
  // A little slack around the focus plane: a whole character stays sharp, not a slice of it.
  c = sign(c) * max(abs(c) - blur * 0.06, 0.0);
  if (c < 0.0) c *= 1.15;
  return clamp(c, -MAX_COC, MAX_COC) * pxScale;
}`;

const PREFILTER_FRAG = /* glsl */ `
precision highp float;
in vec2 vUv;
out vec4 outColor;
uniform sampler2D tColor;
uniform sampler2D tDepth;
uniform vec2 texel;
${DEPTH_FN}
${COC_FN}
void main() {
  vec4 acc = vec4(0.0);
  float w = 0.0;
  float c0 = cocAt(viewDist(tDepth, vUv));
  for (int i = 0; i < 4; i++) {
    vec2 uv = vUv + (vec2(float(i & 1), float(i >> 1)) - 0.5) * texel;
    float c = cocAt(viewDist(tDepth, uv));
    float k = 1.0 / (1.0 + abs(c - c0));
    acc.rgb += textureLod(tColor, uv, 0.0).rgb * k;
    w += k;
  }
  outColor = vec4(acc.rgb / w, c0);
}`;

const GATHER_FRAG = /* glsl */ `
precision highp float;
in vec2 vUv;
out vec4 outColor;
uniform sampler2D tHalf;
uniform vec2 texel;
uniform float maxR;
uniform float hot;
#define TAPS 44
// Bright taps weigh more, so a light out of focus opens into a disc instead of melting into its surroundings
// (from animation-engine's bokeh, Apache-2.0).
float bright(vec3 c) { return 1.0 + hot * min(dot(c, c), 12.0); }
void main() {
  vec4 c0 = textureLod(tHalf, vUv, 0.0);
  float r0 = abs(c0.a) * 0.5;
  float w = bright(c0.rgb);
  vec3 acc = c0.rgb * w;
  vec3 nearAcc = vec3(0.0);
  float nearW = 0.0;
  float nearCover = 0.0;
  for (int i = 0; i < TAPS; i++) {
    float rr = sqrt((float(i) + 0.5) / float(TAPS)) * maxR;
    float a = float(i) * 2.39996323;
    vec4 s = textureLod(tHalf, vUv + vec2(cos(a), sin(a)) * rr * texel, 0.0);
    float rs = abs(s.a) * 0.5;
    // What is behind never spreads over something sharper in front of it.
    float reach = s.a > c0.a ? min(rs, r0) : rs;
    float k = clamp(reach - rr + 1.0, 0.0, 1.0);
    float b = bright(s.rgb);
    if (rr <= r0 + 1.0) { acc += s.rgb * k * b; w += k * b; }
    if (s.a < -0.5 && s.a < c0.a - 0.5) {
      float kn = clamp(rs - rr + 1.0, 0.0, 1.0);
      nearAcc += s.rgb * kn * b;
      nearW += kn * b;
      nearCover += kn * (maxR * maxR) / max(rs * rs, 1.0);
    }
  }
  vec3 col = acc / w;
  float near = clamp(nearCover / float(TAPS), 0.0, 1.0);
  if (nearW > 0.0) col = mix(col, nearAcc / nearW, near);
  outColor = vec4(col, near);
}`;

const FOCUS_FRAG = /* glsl */ `
precision highp float;
in vec2 vUv;
out vec4 outColor;
uniform sampler2D tColor;
uniform sampler2D tBlur;
uniform sampler2D tDepth;
uniform vec2 texel;
${DEPTH_FN}
${COC_FN}
void main() {
  vec3 sharp = textureLod(tColor, vUv, 0.0).rgb;
  vec4 b = textureLod(tBlur, vUv, 0.0) * 0.4;
  b += (textureLod(tBlur, vUv + texel * vec2(1.4, 0.6), 0.0) + textureLod(tBlur, vUv + texel * vec2(-0.6, 1.4), 0.0)
      + textureLod(tBlur, vUv + texel * vec2(-1.4, -0.6), 0.0) + textureLod(tBlur, vUv + texel * vec2(0.6, -1.4), 0.0)) * 0.15;
  float c = abs(cocAt(viewDist(tDepth, vUv)));
  outColor = vec4(mix(sharp, b.rgb, max(smoothstep(0.6, 2.4, c), b.a)), 1.0);
}`;

const BRIGHT_FRAG = /* glsl */ `
precision highp float;
in vec2 vUv;
out vec4 outColor;
uniform sampler2D tColor;
uniform vec2 texel;
void main() {
  vec3 c = vec3(0.0);
  for (int i = 0; i < 4; i++) {
    vec3 s = textureLod(tColor, vUv + (vec2(float(i & 1), float(i >> 1)) - 0.5) * texel * 2.0, 0.0).rgb;
    float l = max(s.r, max(s.g, s.b));
    c += min(s * smoothstep(1.02, 1.5, l), vec3(4.0));
  }
  outColor = vec4(c * 0.25, 1.0);
}`;

const SPREAD_FRAG = /* glsl */ `
precision highp float;
in vec2 vUv;
out vec4 outColor;
uniform sampler2D tColor;
uniform vec2 dir;
void main() {
  vec3 c = textureLod(tColor, vUv, 0.0).rgb * 0.1964;
  c += (textureLod(tColor, vUv + dir * 1.411, 0.0).rgb + textureLod(tColor, vUv - dir * 1.411, 0.0).rgb) * 0.2969;
  c += (textureLod(tColor, vUv + dir * 3.294, 0.0).rgb + textureLod(tColor, vUv - dir * 3.294, 0.0).rgb) * 0.0945;
  c += (textureLod(tColor, vUv + dir * 5.176, 0.0).rgb + textureLod(tColor, vUv - dir * 5.176, 0.0).rgb) * 0.0104;
  outColor = vec4(c, 1.0);
}`;

/** The finer picture averaged into its own size, in gamma space: a dark line keeps its weight. */
const DOWN_FRAG = /* glsl */ `
precision highp float;
in vec2 vUv;
out vec4 outColor;
uniform sampler2D tColor;
uniform vec2 texel;
void main() {
  vec3 c = vec3(0.0);
  for (int i = 0; i < 4; i++) c += pow(max(textureLod(tColor, vUv + (vec2(float(i & 1), float(i >> 1)) - 0.5) * 0.5 * texel, 0.0).rgb, 0.0), vec3(1.0 / 2.2));
  outColor = vec4(pow(c * 0.25, vec3(2.2)), 1.0);
}`;

const GRADE_FRAG = /* glsl */ `
precision highp float;
in vec2 vUv;
out vec4 outColor;
uniform sampler2D tColor;
uniform sampler2D tGlowA;
uniform sampler2D tGlowB;
uniform float bloom;
uniform float exposure;
uniform float saturation;
uniform float contrast;
uniform vec3 shadowTint;
uniform vec3 highlightTint;
uniform float vignette;
uniform sampler2D tRays;
uniform vec3 raysColor;
uniform float grain;
uniform float seed;
vec3 encode(vec3 c) { return mix(c * 12.92, 1.055 * pow(max(c, 0.0), vec3(1.0 / 2.4)) - 0.055, step(vec3(0.0031308), c)); }
// A hash of whole numbers, so the grain is the same on every card for the same frame.
uvec2 pcg(uvec3 v) {
  v = v * 1664525u + 1013904223u;
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
  v ^= v >> 16u;
  v.x += v.y * v.z; v.y += v.z * v.x;
  return v.xy;
}
void main() {
  vec3 c = textureLod(tColor, vUv, 0.0).rgb * exposure;
  c += (textureLod(tGlowA, vUv, 0.0).rgb * 0.7 + textureLod(tGlowB, vUv, 0.0).rgb) * bloom;
  c += textureLod(tRays, vUv, 0.0).r * raysColor;
  // Painted colours pass untouched up to 0.75; only what is brighter is rolled off.
  vec3 over = max(c - 0.75, 0.0);
  c = min(c, 0.75) + 0.25 * (1.0 - exp(-over / 0.25 * 0.8));
  c = encode(clamp(c, 0.0, 1.0));
  float y = dot(c, vec3(0.2126, 0.7152, 0.0722));
  c = mix(vec3(y), c, saturation);
  c = (c - 0.5) * contrast + 0.5;
  // Tints that leave the brightness alone: they move shadows and highlights apart in hue.
  vec3 st = shadowTint - dot(shadowTint, vec3(0.2126, 0.7152, 0.0722));
  vec3 ht = highlightTint - dot(highlightTint, vec3(0.2126, 0.7152, 0.0722));
  c += st * 0.13 * (1.0 - smoothstep(0.0, 0.5, y)) + ht * 0.1 * smoothstep(0.55, 1.0, y);
  vec2 p = vUv * 2.0 - 1.0;
  c *= 1.0 - vignette * smoothstep(0.35, 1.1, length(p * vec2(0.8, 0.75)));
  if (grain > 0.0) {
    // Fine grain, new every frame: a level of 255 or so everywhere breaks the steps of a sky or a soft gradient,
    // more in the middle tones as on film, and none near black, which stays a deep colour and never turns black.
    vec2 r = vec2(pcg(uvec3(uvec2(gl_FragCoord.xy), uint(seed)))) * (1.0 / 4294967296.0);
    float yy = dot(c, vec3(0.2126, 0.7152, 0.0722));
    c += (r.x + r.y - 1.0) * grain * (0.0045 + 0.044 * yy * (1.0 - yy)) * smoothstep(0.0, 0.035, yy);
  }
  outColor = vec4(clamp(c, 0.0, 1.0), 1.0);
}`;

const u = (value: unknown) => ({ value });

function pass(frag: string, uniforms: Record<string, { value: unknown }>) {
  return new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    vertexShader: FS_VERT,
    fragmentShader: frag,
    uniforms,
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
  });
}

const depthUniforms = () => ({ cNear: u(0.1), cFar: u(1000) });
const cocUniforms = () => ({ focus: u(5), blur: u(0), pxScale: u(1) });

function target(samples = 0, type: THREE.TextureDataType = THREE.HalfFloatType, withDepth = false) {
  const t = new THREE.WebGLRenderTarget(4, 4, { type, samples, depthBuffer: withDepth, stencilBuffer: false });
  t.texture.generateMipmaps = false;
  t.texture.minFilter = t.texture.magFilter = THREE.LinearFilter;
  if (withDepth) {
    t.depthTexture = new THREE.DepthTexture(4, 4, THREE.UnsignedIntType);
    t.depthTexture.minFilter = t.depthTexture.magFilter = THREE.NearestFilter;
  }
  return t;
}

export class Pipeline {
  private readonly color = target(4, THREE.HalfFloatType, true);
  private readonly normals = target(0, THREE.UnsignedByteType, true);
  /** The picture at its own size, when it is drawn finer than that. */
  private readonly small = target();
  private readonly ink = target(0, THREE.UnsignedByteType);
  private readonly inked = target();
  private readonly focused = target();
  private readonly half = target();
  private readonly gathered = target();
  private readonly glowA = [target(), target()];
  private readonly glowB = [target(), target()];
  private readonly ao = target();
  private readonly moved = target();
  private readonly rays = target();
  private readonly setMap = (() => {
    const t = new THREE.WebGLRenderTarget(SET_SHADOW_SIZE, SET_SHADOW_SIZE, { stencilBuffer: false });
    t.depthTexture = new THREE.DepthTexture(SET_SHADOW_SIZE, SET_SHADOW_SIZE, THREE.UnsignedIntType);
    t.depthTexture.compareFunction = THREE.LessEqualCompare;
    t.depthTexture.minFilter = t.depthTexture.magFilter = THREE.LinearFilter;
    return t;
  })();
  private readonly setMaterial = new THREE.MeshBasicMaterial({ colorWrite: false, side: THREE.DoubleSide });
  private readonly normalMaterial = new THREE.MeshNormalMaterial({ side: THREE.DoubleSide });
  private readonly camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private readonly quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2));
  private readonly quadScene = new THREE.Scene();
  private readonly m = {
    ink: pass(INK_FRAG, { tNormal: u(null), tWorldDepth: u(null), tDepth: u(null), texel: u(new THREE.Vector2()), width: u(4), upView: u(new THREE.Vector3(0, 1, 0)), ...depthUniforms() }),
    ao: pass(AO_FRAG, { tDepth: u(null), texel: u(new THREE.Vector2()), pxScale: u(1), tanHalf: u(0.3), aspect: u(0.5625), taps: u(8), reach: u(60), ...depthUniforms() }),
    combine: pass(COMBINE_FRAG, {
      tColor: u(null), tInk: u(null), tDepth: u(null), tAo: u(null), texel: u(new THREE.Vector2()), aoTexel: u(new THREE.Vector2()),
      aoTint: u(new THREE.Vector3()), aoOn: u(0), inkColor: u(new THREE.Color()),
      fogColor: u(new THREE.Color()), fogRange: u(new THREE.Vector2(50, 300)), inkOn: u(1), ...depthUniforms(),
    }),
    prefilter: pass(PREFILTER_FRAG, { tColor: u(null), tDepth: u(null), texel: u(new THREE.Vector2()), ...depthUniforms(), ...cocUniforms() }),
    gather: pass(GATHER_FRAG, { tHalf: u(null), texel: u(new THREE.Vector2()), maxR: u(10), hot: u(0.8) }),
    motion: pass(MOTION_FRAG, {
      tColor: u(null), tDepth: u(null), toWorld: u(new THREE.Matrix4()), prevVP: u(new THREE.Matrix4()), nextVP: u(new THREE.Matrix4()),
      sideA: u(0.25), sideB: u(0.25), lookNow: u(new THREE.Vector3()), lookA: u(new THREE.Vector3()), lookB: u(new THREE.Vector3()),
      track: u(0), outSize: u(new THREE.Vector2()), maxTaps: u(24), maxPx: u(12), reachPx: u(6),
    }),
    rays: pass(RAYS_FRAG, { tColor: u(null), tDepth: u(null), sunUv: u(new THREE.Vector2()), aspect: u(0.5625), steps: u(32) }),
    focus: pass(FOCUS_FRAG, { tColor: u(null), tBlur: u(null), tDepth: u(null), texel: u(new THREE.Vector2()), ...depthUniforms(), ...cocUniforms() }),
    bright: pass(BRIGHT_FRAG, { tColor: u(null), texel: u(new THREE.Vector2()) }),
    spread: pass(SPREAD_FRAG, { tColor: u(null), dir: u(new THREE.Vector2()) }),
    down: pass(DOWN_FRAG, { tColor: u(null), texel: u(new THREE.Vector2()) }),
    grade: pass(GRADE_FRAG, {
      tColor: u(null), tGlowA: u(null), tGlowB: u(null), bloom: u(0.5), exposure: u(1), saturation: u(1), contrast: u(1),
      shadowTint: u(new THREE.Vector3()), highlightTint: u(new THREE.Vector3()), vignette: u(0),
      tRays: u(null), raysColor: u(new THREE.Vector3()), grain: u(0), seed: u(0),
    }),
  };
  private readonly size = new THREE.Vector2();
  /** Kept and filled in place: a frame makes no new objects. */
  private readonly v = {
    texel: new THREE.Vector2(), outTexel: new THREE.Vector2(), halfTexel: new THREE.Vector2(), dir: new THREE.Vector2(), color: new THREE.Color(),
    lens: new THREE.PerspectiveCamera(), vpNow: new THREE.Matrix4(), probe: new THREE.Vector3(), clip: new THREE.Vector4(),
    lookPrev: new THREE.Vector3(), lookNext: new THREE.Vector3(), posPrev: new THREE.Vector3(), posNext: new THREE.Vector3(), sun: new THREE.Vector3(),
  };
  /** A 1 px black picture, for the rays when there are none: the grade always reads one. */
  private readonly none = (() => {
    const t = new THREE.DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1);
    t.needsUpdate = true;
    return t;
  })();
  /** Stand-ins for the shadow map's depth materials, kept while the pipeline lives: a program nothing uses is deleted. */
  private readonly depths = new Map<string, THREE.MeshDepthMaterial>();
  /** Set when the world goes: a warm-up still on its way stops at its next frame. */
  private gone = false;
  /** Where `rehearse` draws: nothing shows, only the work gets done. */
  private readonly tiny = new THREE.WebGLRenderTarget(2, 2, { stencilBuffer: false });
  /**
   * What the sun's shadow map is drawn in, for building its programs: three draws it before it counts the lights
   * and with no scene (no fog), but with shadows on. A plain Light casts a shadow and counts as no kind of light.
   */
  private readonly shadowStage = (() => {
    const stage = new THREE.Scene();
    // Abstract only in three's types: the class itself makes a light of no kind.
    const caster = new (THREE.Light as unknown as new () => THREE.Light)();
    caster.castShadow = true;
    caster.layers.set(SET);
    stage.add(caster);
    return stage;
  })();
  private software: boolean | undefined;
  private readonly forward = new THREE.Vector3();
  private readonly focusPoint = new THREE.Vector3();

  /** `plain`: the card didn't have the memory to draw finer, so the render asked for the plain size. */
  constructor(private readonly rendering: boolean, private readonly plain = false) {
    this.quad.frustumCulled = false;
    this.quadScene.add(this.quad);
    this.normals.texture.minFilter = this.normals.texture.magFilter = THREE.NearestFilter;
  }

  private draw(gl: THREE.WebGLRenderer, material: THREE.ShaderMaterial, to: THREE.WebGLRenderTarget | null) {
    this.quad.material = material;
    gl.setRenderTarget(to);
    gl.render(this.quadScene, this.camera);
  }

  /**
   * How much finer than the picture the scene is drawn when rendering: smooth ink, outlines and shadow
   * edges cost a graphics card next to nothing. Never past 2160 px, where its memory would run out; not
   * on the CPU, which would take four times longer.
   */
  private finer(gl: THREE.WebGLRenderer, w: number, h: number) {
    if (!this.rendering || this.plain) return 1;
    if (this.software === undefined) {
      const ctx = gl.getContext();
      const info = ctx.getExtension("WEBGL_debug_renderer_info");
      this.software = /swiftshader|swangle|llvmpipe|softpipe|basic render|software/i.test(String(info ? ctx.getParameter(info.UNMASKED_RENDERER_WEBGL) : ""));
    }
    return this.software ? 1 : Math.min(2, Math.max(1, 2160 / Math.min(w, h)));
  }

  private resize(w: number, h: number, outW: number, outH: number) {
    if (this.color.width === w && this.color.height === h && this.small.width === outW && this.small.height === outH) return false;
    // Half as many samples when there are four times the pixels: the edge is as fine and the memory, half.
    this.color.samples = w > outW * 1.9 ? 2 : 4;
    this.color.dispose();
    for (const t of [this.color, this.normals, this.ink, this.inked, this.focused]) t.setSize(w, h);
    this.small.setSize(outW, outH);
    this.moved.setSize(outW, outH);
    const at = (t: THREE.WebGLRenderTarget, k: number) => t.setSize(Math.max(1, Math.round(outW / k)), Math.max(1, Math.round(outH / k)));
    for (const t of [this.half, this.gathered, this.ao]) at(t, 2);
    for (const t of [...this.glowA, this.rays]) at(t, 4);
    for (const t of this.glowB) at(t, 12);
    return true;
  }

  /** A target that didn't fit draws nothing, and the frame would come out black as if it were fine. */
  private assertFits(gl: THREE.WebGLRenderer) {
    const ctx = gl.getContext();
    for (let i = 0; i < 8; i++) {
      const e = ctx.getError();
      if (e === ctx.NO_ERROR) return;
      if (e === ctx.OUT_OF_MEMORY || e === ctx.INVALID_FRAMEBUFFER_OPERATION) throw new Error("The graphics card is out of video memory.");
    }
  }

  /**
   * Gets a new world ready to draw without standing still: has the graphics card build every program `render`
   * will use, all at once and without waiting for them, then sends its textures a few at a time between the
   * editor's frames, and does it again for what mounted meanwhile. A new world built them on its first frame,
   * one after the other, and the editor stood still for half a second at each change of scene (shed-dulwich,
   * 2026-12-06: 285 ms of 480 were programs, 60 textures).
   */
  async warm(gl: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera): Promise<void> {
    try {
      await this.warmUp(gl, scene, camera);
    } catch (e) {
      if (e !== GONE) throw e;
    }
  }

  /** Waits for the next frames, and stops the warm-up there if the world has gone meanwhile. */
  private readonly pause = async (n = 1) => {
    await frames(n);
    if (this.gone) throw GONE;
  };

  private async warmUp(gl: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera) {
    const seen = new Set<string>();
    for (let round = 0; round < 4; round++) {
      const meshes: THREE.Mesh[] = [];
      scene.traverse((o) => {
        if ((o as THREE.Mesh).isMesh) meshes.push(o as THREE.Mesh);
      });
      const fresh = meshes.filter((m) => !seen.has(stamp(m)));
      if (round > 0 && !fresh.length) return;
      fresh.forEach((m) => seen.add(stamp(m)));
      await ready(gl, await this.build(gl, scene, camera, meshes), this.pause);
      await sendTextures(gl, meshes, this.pause);
      await this.rehearse(gl, scene, camera, fresh);
      // Some things mount a frame or two later (an animal's skin); they get the next round.
      await this.pause(2);
    }
  }

  /**
   * Draws the scene a few meshes at a time, one group a frame, into a target of 2 px: what a first draw does
   * besides programs (geometry sent to the card, the sun's shadow map and the odd program `build` can't foresee)
   * is spread over frames instead of falling on one.
   */
  private async rehearse(gl: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera, meshes: THREE.Mesh[]) {
    const per = Math.max(8, Math.ceil(meshes.length / 8));
    for (let i = 0; i < meshes.length; i += per) {
      const group = new Set(meshes.slice(i, i + per));
      // Read now: between two frames the scene may have shown or hidden something.
      const all: THREE.Mesh[] = [];
      scene.traverse((o) => {
        if ((o as THREE.Mesh).isMesh) all.push(o as THREE.Mesh);
      });
      const shown = all.map((m) => m.visible);
      const before = gl.getRenderTarget();
      try {
        all.forEach((m, k) => (m.visible = shown[k] && group.has(m)));
        gl.setRenderTarget(this.tiny);
        gl.render(scene, camera);
      } finally {
        all.forEach((m, k) => (m.visible = shown[k]));
        gl.setRenderTarget(before);
      }
      await this.pause();
    }
  }

  /**
   * Starts building the programs: each as `render` will use it, into a target (linear) for the scene and the
   * passes and to the screen for the last one, with the pipeline's own materials and the shadow map's on every
   * mesh, one kind a frame (each goes over the whole scene). Answers the materials whose programs are on their way.
   */
  private async build(gl: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera, meshes: THREE.Mesh[]): Promise<Set<THREE.Material>> {
    const materials = new Set<THREE.Material>();
    const take = (built: Set<THREE.Material>) => built.forEach((m) => materials.add(m));
    const into = async (target: THREE.WebGLRenderTarget | null, work: () => void) => {
      const before = gl.getRenderTarget();
      gl.setRenderTarget(target);
      try {
        work();
      } finally {
        gl.setRenderTarget(before);
      }
      await this.pause();
    };
    await into(this.inked, () => take(gl.compile(scene, camera)));
    // The set's shadow and the sun's are drawn by cameras that see no light, and a program counts the lights.
    const unlit = camera.clone();
    unlit.layers.set(SET);
    const swap = (pick: (m: THREE.Mesh, material: THREE.Material) => THREE.Material | null, seenBy = camera, stage = scene) => {
      // Read now: between two frames a mesh may have got another material.
      const own = meshes.map((m) => m.material);
      meshes.forEach((m, i) => {
        const first = Array.isArray(own[i]) ? (own[i] as THREE.Material[])[0] : (own[i] as THREE.Material);
        const p = first ? pick(m, first) : null;
        // Left out of this pass: it keeps a material whose program is already built.
        m.material = p ?? this.setMaterial;
      });
      try {
        take(gl.compile(scene, seenBy, stage));
      } finally {
        meshes.forEach((m, i) => (m.material = own[i]));
      }
    };
    await into(this.inked, () => swap(() => this.normalMaterial));
    await into(this.inked, () => swap(() => this.setMaterial, unlit));
    // As WebGLShadowMap picks them: the mesh's own depth material (plants that move in the wind have one), or one
    // depth material with its side turned, and the map when it cuts a shape out.
    const flip: Record<number, THREE.Side> = { [THREE.FrontSide]: THREE.BackSide, [THREE.BackSide]: THREE.FrontSide, [THREE.DoubleSide]: THREE.DoubleSide };
    await into(this.inked, () => swap((m, material) => {
      if (!m.castShadow) return null;
      if (m.customDepthMaterial) return m.customDepthMaterial;
      const mat = material as THREE.Material & { map?: THREE.Texture | null; alphaMap?: THREE.Texture | null };
      const cut = mat.alphaTest > 0 && Boolean(mat.map || mat.alphaMap);
      const side = mat.shadowSide ?? flip[mat.side];
      const key = `${side}|${cut && Boolean(mat.map)}|${cut && Boolean(mat.alphaMap)}`;
      let depth = this.depths.get(key);
      if (!depth) {
        depth = new THREE.MeshDepthMaterial({ side });
        if (cut) Object.assign(depth, { map: mat.map ?? null, alphaMap: mat.alphaMap ?? null, alphaTest: mat.alphaTest });
        this.depths.set(key, depth);
      }
      return depth;
    }, unlit, this.shadowStage));
    await into(this.inked, () => {
      for (const pass of Object.values(this.m)) {
        if (pass === this.m.grade) continue;
        this.quad.material = pass;
        take(gl.compile(this.quadScene, this.camera));
      }
    });
    await into(null, () => {
      this.quad.material = this.m.grade;
      take(gl.compile(this.quadScene, this.camera));
    });
    return materials;
  }

  render(gl: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.PerspectiveCamera, shot: CameraState, light: Light, ink: InkOptions, shade: SetShadow, look: FrameFinish = { finish: PICTURE_FINISH.real, frame: 0 }) {
    gl.getDrawingBufferSize(this.size);
    const { x: outW, y: outH } = this.size;
    if (outW < 2 || outH < 2) return;
    const finer = this.finer(gl, outW, outH);
    const w = Math.round(outW * finer);
    const h = Math.round(outH * finer);
    const resized = this.resize(w, h, outW, outH);
    const px = Math.min(w, h) / 1080;
    const outPx = Math.min(outW, outH) / 1080;
    const outTexel = this.v.outTexel.set(1 / outW, 1 / outH);
    const texel = this.v.texel.set(1 / w, 1 / h);
    const { finish } = look;
    // The editor's player draws the finish with fewer taps: the same look, cheaper, so playback stays smooth.
    const full = this.rendering;
    const autoClear = gl.autoClear;
    const autoUpdate = gl.shadowMap.autoUpdate;
    gl.autoClear = true;

    scene.traverse((o) => {
      if (!(o as THREE.Mesh).isMesh) return;
      if (o.castShadow && (o.layers.isEnabled(0) || o.userData.set)) o.layers.enable(SET);
      else o.layers.disable(SET);
    });
    shade.camera.layers.set(SET);
    gl.shadowMap.autoUpdate = false;
    scene.overrideMaterial = this.setMaterial;
    gl.setRenderTarget(this.setMap);
    gl.render(scene, shade.camera);
    scene.overrideMaterial = null;
    gl.shadowMap.autoUpdate = autoUpdate;
    shade.map.value = this.setMap.depthTexture;

    camera.layers.enable(NO_INK);
    gl.setRenderTarget(this.color);
    gl.setClearColor(light.horizon, 1);
    gl.render(scene, camera);

    const width = ink.width ?? 4.2;
    const m = this.m;
    const depth = { cNear: camera.near, cFar: camera.far };
    const set = (mat: THREE.ShaderMaterial, values: Record<string, unknown>) => {
      for (const [k, v] of Object.entries(values)) mat.uniforms[k].value = v;
    };
    if (width > 0) {
      camera.layers.disable(NO_INK);
      gl.shadowMap.autoUpdate = false;
      scene.overrideMaterial = this.normalMaterial;
      gl.setRenderTarget(this.normals);
      gl.setClearColor(0x8080ff, 0);
      gl.render(scene, camera);
      scene.overrideMaterial = null;
      gl.shadowMap.autoUpdate = autoUpdate;
      camera.layers.enable(NO_INK);
      set(m.ink, {
        tNormal: this.normals.texture, tWorldDepth: this.normals.depthTexture, tDepth: this.color.depthTexture,
        texel, width: width * px, ...depth,
      });
      (m.ink.uniforms.upView.value as THREE.Vector3).set(0, 1, 0).transformDirection(camera.matrixWorldInverse);
      this.draw(gl, m.ink, this.ink);
    }
    const occlusion = finish.occlusion > 0.01;
    const halfTexel = this.v.halfTexel.set(1 / this.half.width, 1 / this.half.height);
    if (occlusion) {
      set(m.ao, {
        tDepth: this.color.depthTexture, texel: outTexel, pxScale: outPx, tanHalf: Math.tan(((camera.fov * Math.PI) / 180) / 2),
        aspect: outW / outH, taps: full ? 8 : 4, reach: 60, ...depth,
      });
      this.draw(gl, m.ao, this.ao);
      // As animation-engine tints it: a shade takes more red and green than blue, so creases go cool, never grey.
      (m.combine.uniforms.aoTint.value as THREE.Vector3).set(0.34, 0.306, 0.225).multiplyScalar(1.5 * Math.min(finish.occlusion, 2));
    }
    (m.combine.uniforms.inkColor.value as THREE.Color).set(ink.color ?? "#14101c");
    (m.combine.uniforms.fogColor.value as THREE.Color).set(light.horizon);
    (m.combine.uniforms.fogRange.value as THREE.Vector2).set(light.fogNear, light.fogFar);
    set(m.combine, {
      tColor: this.color.texture, tInk: this.ink.texture, tDepth: this.color.depthTexture, tAo: occlusion ? this.ao.texture : this.none,
      aoTexel: halfTexel, aoOn: occlusion ? 1 : 0, texel, inkOn: width > 0 ? 1 : 0, ...depth,
    });
    this.draw(gl, m.combine, this.inked);

    let picture = this.inked.texture;
    if (shot.blur > 0.3) {
      camera.getWorldDirection(this.forward);
      const focus = Math.max(0.3, this.focusPoint.set(...(shot.focus as [number, number, number])).sub(camera.position).dot(this.forward));
      // Sizes of the blur in px of the picture, however fine it is drawn.
      const coc = { focus, blur: shot.blur, pxScale: outPx };
      set(m.prefilter, { tColor: picture, tDepth: this.color.depthTexture, texel: outTexel, ...depth, ...coc });
      this.draw(gl, m.prefilter, this.half);
      set(m.gather, { tHalf: this.half.texture, texel: halfTexel, maxR: Math.max(1, Math.min(26, shot.blur * 1.6) * outPx * 0.5), hot: 0.8 * finish.bokeh });
      this.draw(gl, m.gather, this.gathered);
      set(m.focus, { tColor: picture, tBlur: this.gathered.texture, tDepth: this.color.depthTexture, texel: halfTexel, ...depth, ...coc });
      this.draw(gl, m.focus, this.focused);
      picture = this.focused.texture;
    }
    if (finer > 1) {
      set(m.down, { tColor: picture, texel: outTexel });
      this.draw(gl, m.down, this.small);
      picture = this.small.texture;
    }
    if (this.motion(camera, shot, look, outW, outH)) {
      set(m.motion, { tColor: picture, tDepth: this.color.depthTexture, maxTaps: full ? 24 : 8 });
      (m.motion.uniforms.outSize.value as THREE.Vector2).set(outW, outH);
      this.draw(gl, m.motion, this.moved);
      picture = this.moved.texture;
    }

    const dir = this.v.dir;
    const glow = (pair: THREE.WebGLRenderTarget[], from: THREE.Texture, size: number) => {
      const [a, b] = pair;
      set(m.bright, { tColor: from, texel: outTexel });
      this.draw(gl, size === 4 ? m.bright : m.spread, a);
      for (let i = 0; i < 2; i++) {
        set(m.spread, { tColor: a.texture, dir: dir.set(1 / a.width, 0) });
        this.draw(gl, m.spread, b);
        set(m.spread, { tColor: b.texture, dir: dir.set(0, 1 / a.height) });
        this.draw(gl, m.spread, a);
      }
      return a.texture;
    };
    const glowA = glow(this.glowA, picture, 4);
    set(m.spread, { tColor: glowA, dir: dir.set(1 / this.glowA[0].width, 0) });
    const glowB = glow(this.glowB, glowA, 12);

    const rays = this.sunRays(camera, light, finish.rays, outW / outH);
    if (rays > 0) {
      set(m.rays, { tColor: picture, tDepth: this.color.depthTexture, aspect: outW / outH, steps: full ? 32 : 16 });
      this.draw(gl, m.rays, this.rays);
      const c = this.v.color.setStyle(light.sunColor, THREE.LinearSRGBColorSpace);
      (m.grade.uniforms.raysColor.value as THREE.Vector3).set(c.r, c.g, c.b).multiplyScalar(rays);
    }

    const tint = (name: "shadowTint" | "highlightTint", hex: string) => {
      const c = this.v.color.setStyle(hex, THREE.LinearSRGBColorSpace);
      (m.grade.uniforms[name].value as THREE.Vector3).set(c.r, c.g, c.b);
    };
    tint("shadowTint", light.shadowTint);
    tint("highlightTint", light.highlightTint);
    set(m.grade, {
      tColor: picture, tGlowA: glowA, tGlowB: glowB, bloom: light.bloom, exposure: light.exposure, saturation: light.saturation,
      contrast: light.contrast, vignette: light.vignette, tRays: rays > 0 ? this.rays.texture : this.none, grain: Math.min(finish.grain, 3),
      // Whole frames only, and never negative: the hash takes a whole number.
      seed: Math.max(0, Math.round(look.frame)) % 16777216,
    });
    this.draw(gl, m.grade, null);
    gl.autoClear = autoClear;
    if (resized && this.rendering) this.assertFits(gl);
  }

  /** The view and lens of a camera state, as `World`'s rig sets them, into `out`. */
  private viewProj(state: CameraState, camera: THREE.PerspectiveCamera, out: THREE.Matrix4) {
    const lens = this.v.lens;
    lens.position.set(state.pos[0], state.pos[1], state.pos[2]);
    lens.up.set(0, 1, 0);
    lens.lookAt(state.look[0], state.look[1], state.look[2]);
    lens.rotateZ(rad(state.roll));
    lens.fov = state.fov;
    lens.aspect = camera.aspect;
    lens.near = camera.near;
    lens.far = camera.far;
    lens.updateProjectionMatrix();
    lens.updateMatrixWorld();
    return out.multiplyMatrices(lens.projectionMatrix, lens.matrixWorldInverse);
  }

  /** Px a point seen at `(sx, sy)` (-1..1) and `away` metres in front moves to in another camera's picture. */
  private shift(camera: THREE.PerspectiveCamera, vp: THREE.Matrix4, sx: number, sy: number, away: number, outW: number, outH: number) {
    const v = this.v;
    const ray = v.probe.set(sx, sy, 0.5).unproject(camera).sub(camera.position).normalize();
    const p = ray.multiplyScalar(away / Math.max(ray.dot(this.forward), 0.05)).add(camera.position);
    const c = v.clip.set(p.x, p.y, p.z, 1).applyMatrix4(vp);
    if (c.w <= 1e-4) return Infinity;
    return Math.hypot(((c.x / c.w - sx) * outW) / 2, ((c.y / c.w - sy) * outH) / 2);
  }

  /**
   * Gets the camera's motion blur ready, from the cameras one frame before and after (a centred difference, so a
   * shake's frame-to-frame jump mostly cancels out). Answers false when the picture moves under 0.75 px in the open
   * shutter: then there is no pass at all. A cut on one side (the other camera is somewhere else) mirrors the other.
   */
  private motion(camera: THREE.PerspectiveCamera, shot: CameraState, look: FrameFinish, outW: number, outH: number): boolean {
    const { prev, next, finish } = look;
    if (!prev || !next || finish.shutter <= 0.01) return false;
    const v = this.v;
    const un = this.m.motion.uniforms;
    const half = Math.min(finish.shutter, 1) / 2;
    const prevVP = this.viewProj(prev, camera, un.prevVP.value as THREE.Matrix4);
    const nextVP = this.viewProj(next, camera, un.nextVP.value as THREE.Matrix4);
    camera.getWorldDirection(this.forward);
    const subject = Math.max(0.5, this.focusPoint.set(shot.look[0], shot.look[1], shot.look[2]).sub(camera.position).dot(this.forward));
    let a = 0;
    let b = 0;
    for (let k = 0; k < 2; k++) {
      const away = k ? camera.far * 0.8 : subject;
      for (let i = 0; i < 9; i++) {
        const sx = ((i % 3) - 1) * 0.8;
        const sy = (Math.floor(i / 3) - 1) * 0.8;
        a = Math.max(a, this.shift(camera, prevVP, sx, sy, away, outW, outH));
        b = Math.max(b, this.shift(camera, nextVP, sx, sy, away, outW, outH));
      }
    }
    const jump = 0.04 * Math.max(outW, outH);
    let sideA = half;
    let sideB = half;
    const lookA = (un.lookA.value as THREE.Vector3).set(prev.look[0] - shot.look[0], prev.look[1] - shot.look[1], prev.look[2] - shot.look[2]);
    const lookB = (un.lookB.value as THREE.Vector3).set(next.look[0] - shot.look[0], next.look[1] - shot.look[1], next.look[2] - shot.look[2]);
    v.posPrev.set(prev.pos[0] - shot.pos[0], prev.pos[1] - shot.pos[1], prev.pos[2] - shot.pos[2]);
    v.posNext.set(next.pos[0] - shot.pos[0], next.pos[1] - shot.pos[1], next.pos[2] - shot.pos[2]);
    const cutA = a > 4 * b + jump;
    const cutB = b > 4 * a + jump;
    if ((cutA && cutB) || (a > jump * 6 && b > jump * 6)) return false;
    if (cutA) {
      prevVP.copy(nextVP);
      lookA.copy(lookB);
      v.posPrev.copy(v.posNext);
      sideA = -half;
      a = b;
    } else if (cutB) {
      nextVP.copy(prevVP);
      lookB.copy(lookA);
      v.posNext.copy(v.posPrev);
      sideB = -half;
      b = a;
    }
    if (a * half + b * half < 0.75) return false;
    // The trail's cap: MOTION_TRAIL px at 1440 wide, scaled with the picture, and up to MOTION_WHIP only on a whip
    // pan (the picture crossing a WHIP_FROM..WHIP_FULL share of its width in one frame), as animation-engine keeps
    // its long shutter for its "fast" and "rush" stretches.
    const scale = Math.min(outW, outH) / 1440;
    const whip = clamp((Math.max(a, b) / Math.min(outW, outH) - WHIP_FROM) / (WHIP_FULL - WHIP_FROM));
    un.maxPx.value = (MOTION_TRAIL + (MOTION_WHIP - MOTION_TRAIL) * whip) * scale;
    un.reachPx.value = 6 * scale;
    const follow = (along(v.posPrev, lookA) + along(v.posNext, lookB)) / 2;
    const ease = clamp((follow - 0.3) / 0.5);
    (un.toWorld.value as THREE.Matrix4).multiplyMatrices(camera.matrixWorld, camera.projectionMatrixInverse);
    (un.lookNow.value as THREE.Vector3).set(shot.look[0], shot.look[1], shot.look[2]);
    un.sideA.value = sideA;
    un.sideB.value = sideB;
    un.track.value = ease * ease * (3 - 2 * ease);
    return true;
  }

  /**
   * How strong the rays of a low sun are this frame (0: no pass), and where the sun is in the picture. Only with
   * the sun under ~30 degrees, in front of the camera, by day; faded out as the sun leaves the picture.
   */
  private sunRays(camera: THREE.PerspectiveCamera, light: Light, strength: number, aspect: number): number {
    if (strength <= 0.01) return 0;
    const e = light.sunElevation;
    const low = (1 - clamp((e - 18) / 16)) * clamp((e + 3) / 5);
    const day = clamp(light.sunIntensity / 1.8) * (1 - 0.6 * light.stars);
    const s = sunDirection(light);
    const sun = this.v.sun.set(s[0], s[1], s[2]);
    camera.getWorldDirection(this.forward);
    const facing = clamp((this.forward.dot(sun) - 0.1) / 0.4);
    let k = strength * low * day * facing;
    if (k < 0.01) return 0;
    const ndc = sun.multiplyScalar(400).add(camera.position).project(camera);
    k *= 1 - clamp((Math.max(Math.abs(ndc.x), Math.abs(ndc.y)) - 1.3) / 0.9);
    if (k < 0.01) return 0;
    (this.m.rays.uniforms.sunUv.value as THREE.Vector2).set(ndc.x * 0.5 + 0.5, ndc.y * 0.5 + 0.5);
    this.m.rays.uniforms.aspect.value = aspect;
    return Math.min(k, 2) * 0.9;
  }

  dispose() {
    for (const t of [this.color, this.normals, this.ink, this.inked, this.focused, this.small, this.half, this.gathered, ...this.glowA, ...this.glowB, this.ao, this.moved, this.rays]) {
      t.depthTexture?.dispose();
      t.dispose();
    }
    this.none.dispose();
    for (const mat of Object.values(this.m)) mat.dispose();
    this.normalMaterial.dispose();
    this.setMaterial.dispose();
    this.depths.forEach((d) => d.dispose());
    this.tiny.dispose();
    this.gone = true;
    this.setMap.depthTexture?.dispose();
    this.setMap.dispose();
    this.quad.geometry.dispose();
  }
}

/** Longest trail of the motion blur, px at 1440 wide: a face, a hand and a held thing stay readable. */
const MOTION_TRAIL = 12;
/** Longest trail on a whip pan, px at 1440 wide. */
const MOTION_WHIP = 18;
/** Share of the picture's width crossed in one frame where a move starts to count as a whip pan, and where it fully is. */
const WHIP_FROM = 0.12;
const WHIP_FULL = 0.35;

/**
 * How much the camera goes along with its subject: 1 when it and the point it looks at move together (a dolly beside
 * someone walking), 0 on a pan from one spot or an arc round a subject that stays (the camera moves, the point hardly).
 */
function along(pos: THREE.Vector3, at: THREE.Vector3) {
  const most = Math.max(pos.length(), at.length());
  return most < 1e-4 ? 0 : clamp(1 - pos.distanceTo(at) / most);
}

/** What a mesh is drawn with: a new material on an old mesh is new work. */
const stamp = (m: THREE.Mesh) => `${m.uuid}:${(Array.isArray(m.material) ? m.material : [m.material]).map((x) => x.uuid).join(",")}`;

const frames = (n: number) => new Promise<void>((resolve) => {
  const next = (left: number) => (left <= 0 ? resolve() : requestAnimationFrame(() => next(left - 1)));
  next(n);
});

/** A warm-up whose world went. */
const GONE = Symbol("gone");

/** When the programs of these materials are built, asked once a frame without waiting for the card. */
async function ready(gl: THREE.WebGLRenderer, materials: Set<THREE.Material>, pause: () => Promise<void>) {
  for (;;) {
    for (const m of materials) {
      const program = (gl.properties.get(m) as { currentProgram?: { isReady: () => boolean } }).currentProgram;
      if (!program || program.isReady()) materials.delete(m);
    }
    if (!materials.size) return;
    await pause();
  }
}

/** Bytes of textures sent between two of the editor's frames: a few milliseconds' worth. Counted, not timed, so
 *  the kit has no clock (a test keeps it so); this only decides when the preview starts drawing, never what. */
const SEND_BUDGET = 6 * 1024 * 1024;

/** Sends the textures these meshes draw with to the card, a few between two frames, so none waits for them on its first draw. */
async function sendTextures(gl: THREE.WebGLRenderer, meshes: THREE.Mesh[], pause: () => Promise<void>) {
  const all = new Set<THREE.Texture>();
  const look = (v: unknown) => {
    if (v instanceof THREE.Texture && !(v as { isRenderTargetTexture?: boolean }).isRenderTargetTexture) all.add(v);
  };
  for (const m of meshes) {
    for (const mat of Array.isArray(m.material) ? m.material : [m.material]) {
      for (const v of Object.values(mat)) look(v);
      const uniforms = (mat as THREE.ShaderMaterial).uniforms;
      if (uniforms) for (const u of Object.values(uniforms)) look(u?.value);
    }
  }
  const sent = (t: THREE.Texture) => (gl.properties.get(t) as { __version?: number }).__version === t.version;
  const bytes = (t: THREE.Texture) => {
    const image = t.image as { width?: number; height?: number } | null;
    return (image?.width ?? 1) * (image?.height ?? 1) * 4;
  };
  let sending = 0;
  for (const t of all) {
    if (sent(t) || !t.image) continue;
    if (sending > 0 && sending + bytes(t) > SEND_BUDGET) {
      await pause();
      sending = 0;
    }
    gl.initTexture(t);
    sending += bytes(t);
  }
}
