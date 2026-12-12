/**
 * Live2D 2.5D Holographic Card WebGL2 Renderer
 *
 * Adapted from LerSent001/holo-card (MIT License; creative inspiration @乌托邦的香蕉)
 * and extended for live 60fps WebGL2 Live2D character textures, real-time GPU structural
 * contour extraction (silhouette rim + Sobel lineart), isotropic aspect framing, and
 * multi-layer banana3-25d-parallax (MIT License, @maobao_ai) card backgrounds.
 */

import { cardSourceSize, clampCardAspect, computeArtAspectScale, computeHoloViewVector, type CardSource } from './holoCardMath.ts';

export const VERT_SRC = `#version 300 es
precision highp float;
out vec2 v_uv;
const vec2 quad[6] = vec2[6](
  vec2(-1, -1), vec2(1, -1), vec2(-1, 1),
  vec2(-1, 1), vec2(1, -1), vec2(1, 1)
);
void main() {
  vec2 pos = quad[gl_VertexID];
  v_uv = pos * 0.5 + 0.5;
  gl_Position = vec4(pos, 0.0, 1.0);
}
`;

// Exported layers are already cropped to the card. Keep the standalone viewer's
// framing and clear acrylic optics while sharing the contour, foil and bloom math.
export function cardFragmentSource(standalone = false): string {
  return `#version 300 es
${standalone ? '#define BAKED_CARD' : ''}
precision highp float;
in vec2 v_uv;

uniform sampler2D u_art;
uniform sampler2D u_bg;
uniform sampler2D u_uiTex;
uniform sampler2D u_bloomNear;
uniform sampler2D u_bloomWide;
uniform sampler2D u_structureTex;

uniform float u_hasStructure;
uniform float u_artPremul;
uniform float u_cardAspect;
uniform vec2 u_artScale;
uniform vec2 u_bgScale;
uniform vec2 u_artTexel;
uniform vec2 u_view;
uniform float u_depth;
uniform float u_contourBrightness;
uniform float u_foilPower;
uniform float u_glowPass;
uniform float u_pixelWidth;
uniform float u_volumetricMode;
uniform float u_extrusion;
uniform float u_transparentBg;
#ifdef BAKED_CARD
uniform float u_hasBg;
#endif

out vec4 outColor;

vec4 encodeHDR(vec3 c) {
  float m = clamp(ceil(max(max(c.r, c.g), c.b) / 64.0 * 255.0) / 255.0, 1.0 / 255.0, 1.0);
  return vec4(c / (64.0 * m), m);
}

vec3 decodeHDR(vec4 c) {
  return c.rgb * c.a * 64.0;
}

vec3 rainbow(float t) {
  return 0.52 + 0.48 * cos(6.28318 * (t + vec3(0.0, 0.33, 0.67)));
}

float hash(vec2 p) {
  return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
}

float band(vec2 p) {
  float f = p.x * 0.65 + p.y * 0.40 + u_view.x * 1.9 + u_view.y * 0.85;
  return pow(max(0.0, 1.0 - abs(fract(f + 0.16) - 0.5) * 2.0), 3.0);
}

vec4 sampleArtStraight(vec2 uvArt) {
  float inBounds = step(0.0, uvArt.x) * step(uvArt.x, 1.0) * step(0.0, uvArt.y) * step(uvArt.y, 1.0);
  if (inBounds <= 0.0) return vec4(0.0);
  vec4 raw = texture(u_art, uvArt);
  if (u_artPremul > 0.5 && raw.a > 0.001) {
    raw.rgb = clamp(raw.rgb / raw.a, 0.0, 1.0);
  }
  raw.a *= inBounds;
  return raw;
}

float lumaOf(vec3 rgb) {
  return dot(rgb, vec3(0.299, 0.587, 0.114));
}

float computeStructureLine(vec2 uvArt, vec4 centerArt) {
  if (centerArt.a <= 0.01) return 0.0;
  if (u_hasStructure > 0.5) {
    float inBounds = step(0.0, uvArt.x) * step(uvArt.x, 1.0) * step(0.0, uvArt.y) * step(uvArt.y, 1.0);
    return texture(u_structureTex, uvArt).a * inBounds * centerArt.a;
  }

  // Real-time GPU structural contour extraction for live 60fps Live2D frames:
  // 1) Crisp silhouette rim along outer alpha edge
  // 2) Sobel luma gradient picking out anime lineart & hair/garment seams while ignoring flat fills
  vec2 dx = vec2(u_artTexel.x * 1.8, 0.0);
  vec2 dy = vec2(0.0, u_artTexel.y * 1.8);

  vec4 cL = sampleArtStraight(uvArt - dx);
  vec4 cR = sampleArtStraight(uvArt + dx);
  vec4 cD = sampleArtStraight(uvArt - dy);
  vec4 cU = sampleArtStraight(uvArt + dy);

  float minA = min(min(cL.a, cR.a), min(cD.a, cU.a));
  float silRim = smoothstep(0.04, 0.50, centerArt.a - minA);

  float lL = lumaOf(cL.rgb) * cL.a;
  float lR = lumaOf(cR.rgb) * cR.a;
  float lD = lumaOf(cD.rgb) * cD.a;
  float lU = lumaOf(cU.rgb) * cU.a;
  float grad = length(vec2(lR - lL, lU - lD));
  float interiorLine = smoothstep(0.18, 0.46, grad) * smoothstep(0.35, 0.75, centerArt.a);

  return clamp(max(silRim * 0.95, interiorLine * 0.78), 0.0, 1.0) * centerArt.a;
}

float plateMask(vec2 p) {
  vec2 edge = abs((p - 0.5) * vec2(1.0, u_cardAspect)) - (vec2(0.5, u_cardAspect * 0.5) - vec2(0.045));
  float distanceToEdge = length(max(edge, 0.0)) + min(max(edge.x, edge.y), 0.0) - 0.045;
  return 1.0 - smoothstep(-u_pixelWidth, u_pixelWidth, distanceToEdge);
}

// Shared filmic mapping preserves the straight input colour and premultiplies the final alpha.
vec4 compositeFoil(vec3 base, float alpha, vec3 emission, float coverage) {
  if (u_glowPass > 0.5) return encodeHDR(max(emission - vec3(1.0), vec3(0.0)));
  vec3 bloom = decodeHDR(texture(u_bloomNear, v_uv)) * 0.55 + decodeHDR(texture(u_bloomWide, v_uv)) * 0.80;
  vec3 linear = pow(clamp(base, 0.0, 1.0), vec3(2.2));
  vec3 combined = 1.0 - (1.0 - linear) * exp(-(emission * 0.38 + bloom * coverage * 0.85));
  return vec4(pow(clamp(combined, 0.0, 1.0), vec3(1.0 / 2.2)) * alpha, alpha);
}

void main() {
  // 160% oversized transparent rendering surface so positive depth pops cleanly outside card edges
  vec2 p = (v_uv - 0.5) * 1.6 + 0.5;
  float cardMask = plateMask(p);

  // Signed depth contract: negative recesses inside card window; positive pops outside the card frame
  float foregroundMask = u_depth > 0.0 ? 1.0 : cardMask;
#ifdef BAKED_CARD
  float slabScale = 0.016;
#else
  float slabScale = u_depth < 0.0 ? 0.014 : 0.018;
#endif
  float artParallaxScale = u_volumetricMode > 0.5 ? slabScale : (u_depth < 0.0 ? 0.06 : 0.08);
  vec2 a = p - u_view * artParallaxScale * u_depth;
  vec2 u = p - u_view * 0.14 * max(u_depth, 0.0);
  vec2 bCard = (p - 0.5) * 0.58 + 0.5 - u_view * 0.25;
#ifdef BAKED_CARD
  vec2 bSample = bCard;
  vec2 aSample = a;
  const float maxCoverage = 0.86;
#else
  vec2 bSample = (bCard - 0.5) * u_bgScale + 0.5;
  vec2 aSample = (a - 0.5) * u_artScale + 0.5;
  const float maxCoverage = 0.88;
#endif

  vec4 ch = sampleArtStraight(aSample);
  ch.a *= foregroundMask;
  // The contour is exactly zero outside the painted subject. The emission
  // pass needs neither background glitter nor the acrylic extrusion there.
  if (u_glowPass > 0.5 && ch.a <= 0.01) {
    outColor = encodeHDR(vec3(0.0));
    return;
  }

  // Holographic rainbow grating + glitter + 4-point star sparkles
  float phase = p.x * 0.62 + p.y * 0.36 + u_view.x * 1.9 + u_view.y * 0.80;
  vec3 spectrum = rainbow(phase * 2.2);
  float light = band(p);
  float micro = pow(hash(floor(p * vec2(620.0, 868.0))), 28.0);

  if (u_volumetricMode > 0.5) {
    // 3D Crystal Acrylic Cutout Extrusion: raymarch 6 translucent crystal slices behind silhouette
    vec3 extRgb = vec3(0.0);
    float extAlpha = 0.0;
    if (u_extrusion > 0.02 && ch.a < 0.98) {
#ifdef BAKED_CARD
      vec2 extVec = u_view * (0.04 * u_extrusion);
#else
      vec2 extVec = u_view * (0.044 * u_extrusion) * u_artScale;
#endif
      for (int k = 1; k <= 6; k++) {
        float frac = float(k) / 6.0;
        vec4 rear = sampleArtStraight(aSample + extVec * frac);
        float hitA = rear.a * foregroundMask;
        if (hitA > 0.20) {
          float bevel = exp(-pow(frac - 0.32, 2.0) * 18.0);
          vec3 darkEdge = mix(
            rear.rgb * 0.42 + vec3(0.10, 0.16, 0.28),
            spectrum * 0.85 + vec3(0.24, 0.34, 0.48),
            0.55 + bevel * 0.30
          );
          vec3 clearEdge = mix(
            rear.rgb * 0.28 + vec3(0.58, 0.78, 0.94),
            spectrum * 0.55 + vec3(0.55, 0.75, 0.92),
            0.50 + bevel * 0.35
          );
          vec3 crystalEdge = mix(darkEdge, clearEdge, u_transparentBg);
          crystalEdge += vec3(0.28, 0.36, 0.48) * bevel * (0.55 + light * 0.55);
          float maxAlpha = mix(0.86, 0.62, u_transparentBg);
          float sliceA = clamp(hitA * (maxAlpha - frac * 0.28), 0.0, maxAlpha);
          float rem = 1.0 - extAlpha;
          extRgb += crystalEdge * sliceA * rem;
          extAlpha += sliceA * rem;
          if (extAlpha > maxCoverage) break;
        }
      }
      if (extAlpha > 0.001) {
        extRgb /= extAlpha;
      }
    }

    float baseAlpha = clamp(ch.a + extAlpha * (1.0 - ch.a), 0.0, 1.0);
    if (baseAlpha <= 0.001) {
      outColor = u_glowPass > 0.5 ? encodeHDR(vec3(0.0)) : vec4(0.0);
      return;
    }

    vec3 base = ch.rgb * ch.a + extRgb * extAlpha * (1.0 - ch.a);
    base = mix(base, base * (0.68 + spectrum * 0.66) + spectrum * 0.07 * baseAlpha, light * 0.46 * u_foilPower);

    float line = computeStructureLine(aSample, ch);
    float envelope = smoothstep(0.025, 0.42, light);
    vec3 emission = (spectrum * 0.85 + vec3(0.15)) * line * envelope * max(u_foilPower, 0.35) * 40.0 * u_contourBrightness;

    float glare = pow(max(0.0, 1.0 - length((p - vec2(0.5 + u_view.x, 0.6 + u_view.y)) * vec2(1.0, 0.75))), 5.0);
    base += (vec3(glare * 0.13) + spectrum * micro * light * 0.08) * u_foilPower * baseAlpha;
    base /= max(baseAlpha, 0.0001);

    outColor = compositeFoil(base, baseAlpha, emission * foregroundMask, foregroundMask * line);
    return;
  }

  vec4 background = texture(u_bg, clamp(bSample, 0.0, 1.0));
#ifdef BAKED_CARD
  if (u_hasBg < 0.5) {
    float radius = clamp(length(p - vec2(0.5, 0.44)) * 1.3, 0.0, 1.0);
    background.rgb = mix(vec3(0.07, 0.12, 0.29), vec3(0.03, 0.05, 0.12), radius);
  }
#endif

  float bgFillAlpha = u_transparentBg > 0.5 ? cardMask * 0.14 : cardMask;
  float baseAlpha = bgFillAlpha + (1.0 - bgFillAlpha) * ch.a;
  vec3 bgColor = u_transparentBg > 0.5 ? vec3(0.68, 0.85, 0.98) * bgFillAlpha : background.rgb * cardMask;
  vec3 base = mix(bgColor, ch.rgb, ch.a);

  // Floating UI/frame plate has its own rounded clip boundary moving with u
  vec4 uiSample = texture(u_uiTex, clamp(u, 0.0, 1.0));
  float uiBounds = step(0.0, u.x) * step(u.x, 1.0) * step(0.0, u.y) * step(u.y, 1.0);
  float uiMask = plateMask(u);
  float um = uiSample.a * uiBounds * uiMask * foregroundMask;
  vec3 uiRgb = uiSample.a > 0.001 ? clamp(uiSample.rgb / uiSample.a, 0.0, 1.0) : uiSample.rgb;

  float finalAlpha = clamp(baseAlpha + (1.0 - baseAlpha) * um, 0.0, 1.0);
  if (finalAlpha <= 0.001) {
    outColor = u_glowPass > 0.5 ? encodeHDR(vec3(0.0)) : vec4(0.0);
    return;
  }

  base = mix(base, base * (0.64 + spectrum * 0.70) + spectrum * 0.07 * baseAlpha, light * 0.48 * u_foilPower);

  // Structural contour HDR emission (strictly bounded to character contour lines & occluded by UI)
  float line = computeStructureLine(aSample, ch);
  float envelope = smoothstep(0.025, 0.42, light);
  vec3 emission = (spectrum * 0.85 + vec3(0.15)) * line * envelope * max(u_foilPower, 0.35) * 40.0 * u_contourBrightness;

  // Background cross-star holographic sparkles (strictly inside card & behind character)
  vec2 cell = fract(p * vec2(24.0, 34.0)) - 0.5;
  float seed = hash(floor(p * vec2(24.0, 34.0)));
  float star =
    pow(max(0.0, 1.0 - abs(cell.x) * 18.0), 14.0) * pow(max(0.0, 1.0 - abs(cell.y) * 2.0), 6.0) +
    pow(max(0.0, 1.0 - abs(cell.y) * 18.0), 14.0) * pow(max(0.0, 1.0 - abs(cell.x) * 2.0), 6.0);
  base += spectrum * (star * step(0.965, seed) * light * 0.65 + micro * light * 0.12) * u_foilPower * (1.0 - ch.a) * cardMask;

  // Composite UI frame & typography over character + foil
  base = mix(base, uiRgb, um);

  // Soft directional specular glare
  float glare = pow(max(0.0, 1.0 - length((p - vec2(0.5 + u_view.x, 0.6 + u_view.y)) * vec2(1.0, 0.75))), 5.0);
  base += vec3(glare * 0.13 * u_foilPower) * finalAlpha;
  base /= max(finalAlpha, 0.0001);

  float coverage = foregroundMask * (1.0 - um);
  outColor = compositeFoil(base, finalAlpha, emission * coverage, coverage * line);
}
`;
}

export const BLUR_FRAG_SRC = `#version 300 es
precision highp float;
in vec2 v_uv;
uniform sampler2D u_source;
uniform vec2 u_stepSize;
out vec4 outColor;

vec3 decodeHDR(vec4 c) {
  return c.rgb * c.a * 64.0;
}

vec4 encodeHDR(vec3 c) {
  float m = clamp(ceil(max(max(c.r, c.g), c.b) / 64.0 * 255.0) / 255.0, 1.0 / 255.0, 1.0);
  return vec4(c / (64.0 * m), m);
}

void main() {
  vec3 c = vec3(0.0);
  float total = 0.0;
  for (int i = -4; i <= 4; i++) {
    float f = float(i);
    float w = exp(-f * f / 8.0);
    c += decodeHDR(texture(u_source, v_uv + u_stepSize * f)) * w;
    total += w;
  }
  outColor = encodeHDR(c / total);
}
`;

function createProgram(gl: WebGL2RenderingContext, fragment: string): WebGLProgram {
  const program = gl.createProgram();
  if (!program) throw new Error('Program creation failed');
  try {
    for (const [type, src] of [[gl.VERTEX_SHADER, VERT_SRC], [gl.FRAGMENT_SHADER, fragment]] as const) {
      const shader = gl.createShader(type);
      if (!shader) throw new Error('Shader creation failed');
      gl.shaderSource(shader, src);
      gl.compileShader(shader);
      gl.attachShader(program, shader);
      gl.deleteShader(shader); // Retained by the program until it is released.
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
        throw new Error(gl.getShaderInfoLog(shader) || 'Shader compile error');
      }
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      throw new Error(gl.getProgramInfoLog(program) || 'Program link error');
    }
    return program;
  } catch (error) {
    gl.deleteProgram(program);
    throw error;
  }
}

export const CARD_SAMPLERS = { art: 0, bg: 1, uiTex: 2, bloomNear: 3, bloomWide: 4, structureTex: 5 } as const;

interface BloomTarget {
  tex: WebGLTexture;
  fbo: WebGLFramebuffer;
  w: number;
  h: number;
}

export interface HoloCardDrawOptions {
  rotXDeg: number;
  rotYDeg: number;
  depth: number;
  contourGlow: number;
  foilPower: number;
  volumetricMode?: boolean;
  extrusionStrength?: number;
  transparentBg?: boolean;
  /** When true, skips re-uploading the same static frozen canvas each frame. */
  isFrozenCanvas?: boolean;
  live2dCanvas: HTMLCanvasElement | null;
  importedCharacter: CardSource | null;
  useLive2dSubject: boolean;
  parallaxBgLayers?: ReadonlyArray<{ image: HTMLImageElement; z: number }>;
}

export class HoloCardWebGLRenderer {
  public readonly canvas: HTMLCanvasElement;
  private gl: WebGL2RenderingContext;
  private disposed = false;
  private contextLost = false;
  private cardAspect: number;

  private cardProgram!: WebGLProgram;
  private blurProgram!: WebGLProgram;
  private readonly textures: WebGLTexture[] = [];
  private bloom: BloomTarget[] = [];
  private readonly uniforms = new Map<string, { location: WebGLUniformLocation | null; x: number; y?: number }>();
  private uBlurStep!: WebGLUniformLocation | null;
  private artW = 1;
  private artH = 1;
  private bgW = 1000;
  private bgH = 1400;
  private hasCustomStructure = false;
  private lastStaticChar: CardSource | null = null;
  private parallaxScratchCtx: CanvasRenderingContext2D | null = null;

  private handleContextLost = (e: Event): void => {
    e.preventDefault();
    this.contextLost = true;
  };

  constructor(canvas: HTMLCanvasElement, cardAspect = 1.4) {
    this.canvas = canvas;
    this.cardAspect = clampCardAspect(cardAspect);
    const gl = canvas.getContext('webgl2', {
      alpha: true,
      premultipliedAlpha: true,
      antialias: false,
      powerPreference: 'high-performance',
      preserveDrawingBuffer: true,
    });
    if (!gl) {
      throw new Error('WebGL2 is unavailable for Holo Card renderer.');
    }
    this.gl = gl;
    this.initGpu();
    this.resizeBackingBuffers();
    canvas.addEventListener('webglcontextlost', this.handleContextLost);
  }

  // The card and blur programs keep their own uniforms. Most card controls stay
  // constant during live tracking, even when every frame has a new subject texture.
  private uniform(name: string, x: number, y?: number): void {
    const gl = this.gl;
    let value = this.uniforms.get(name);
    if (!value) {
      value = { location: gl.getUniformLocation(this.cardProgram, 'u_' + name), x, y };
      this.uniforms.set(name, value);
    } else if (value.x === x && value.y === y) return;
    value.x = x;
    value.y = y;
    if (y === undefined) gl.uniform1f(value.location, x);
    else gl.uniform2f(value.location, x, y);
  }

  private resizeBackingBuffers(): void {
    const { canvas, cardAspect, gl } = this;
    canvas.width = typeof window !== 'undefined' && window.innerWidth < 640 ? 960 : 1280;
    canvas.height = Math.round(canvas.width * cardAspect);
    gl.useProgram(this.cardProgram);
    this.uniform('cardAspect', cardAspect);
    this.uniform('pixelWidth', 1 / canvas.width);
  }

  private createTexture(w = 1, h = 1): WebGLTexture {
    const gl = this.gl;
    const tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    return tex;
  }

  private createBloomTarget(scale: number): BloomTarget {
    const gl = this.gl;
    const w = Math.max(16, Math.round(this.canvas.width * scale));
    const h = Math.max(16, Math.round(this.canvas.height * scale));
    const tex = this.createTexture(w, h);
    const fbo = gl.createFramebuffer()!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return { tex, fbo, w, h };
  }

  private initGpu(): void {
    const gl = this.gl;
    const p = createProgram(gl, cardFragmentSource());
    this.cardProgram = p;
    this.blurProgram = createProgram(gl, BLUR_FRAG_SRC);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 1);
    gl.useProgram(p);
    for (const [name, unit] of Object.entries(CARD_SAMPLERS)) {
      gl.uniform1i(gl.getUniformLocation(p, 'u_' + name), unit);
      gl.activeTexture(gl.TEXTURE0 + unit);
      this.textures[unit] = this.createTexture();
    }

    gl.useProgram(this.blurProgram);
    this.uBlurStep = gl.getUniformLocation(this.blurProgram, 'u_stepSize');
    gl.uniform1i(gl.getUniformLocation(this.blurProgram, 'u_source'), 0);
  }

  public setCardAspect(aspect: number): void {
    const clamped = clampCardAspect(aspect);
    if (Math.abs(clamped - this.cardAspect) < 0.01) return;
    this.cardAspect = clamped;
    this.resizeBackingBuffers();
    this.releaseBloom();
    this.parallaxScratchCtx = null;
  }

  private releaseBloom(): void {
    for (const target of this.bloom) {
      this.gl.deleteFramebuffer(target.fbo);
      this.gl.deleteTexture(target.tex);
    }
    this.bloom.length = 0;
  }

  private upload(unit: number, src: CardSource | null): void {
    const gl = this.gl;
    this.bindTex(unit);
    if (src) {
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, unit === CARD_SAMPLERS.uiTex ? 1 : 0);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, src);
    } else {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    }
  }

  public setBackgroundSource(src: CardSource | null): void {
    if (this.disposed || this.contextLost) return;
    this.parallaxScratchCtx = null;
    this.upload(CARD_SAMPLERS.bg, src);
    const size = src && cardSourceSize(src);
    this.bgW = size?.width ?? 1;
    this.bgH = size?.height ?? 1;
  }

  public setUiSource(src: CardSource | null): void {
    if (!this.disposed && !this.contextLost) this.upload(CARD_SAMPLERS.uiTex, src);
  }

  public setStructureSource(src: HTMLImageElement | null): void {
    if (this.disposed || this.contextLost) return;
    this.upload(CARD_SAMPLERS.structureTex, src);
    this.hasCustomStructure = !!src;
  }

  private compositeMultiLayerBackground(
    layers: ReadonlyArray<{ image: HTMLImageElement; z: number }>,
    viewX: number,
    viewY: number
  ): void {
    if (!this.parallaxScratchCtx) {
      const canvas = document.createElement('canvas');
      canvas.width = 720;
      canvas.height = Math.round(720 * this.cardAspect);
      this.parallaxScratchCtx = canvas.getContext('2d');
    }
    const ctx = this.parallaxScratchCtx;
    if (!ctx) return;
    const c = ctx.canvas;
    ctx.clearRect(0, 0, c.width, c.height);
    const offsetX = -viewX * c.width * 0.14;
    const offsetY = viewY * c.height * 0.14;
    for (const { image, z } of layers) {
      const depthGain = Math.min(2.2, Math.max(0.25, 1100 / Math.max(350, z)));
      const scale = 1.18 + depthGain * 0.06;
      const dw = c.width * scale;
      const dh = c.height * scale;
      const dx = (c.width - dw) * 0.5 + offsetX * depthGain;
      const dy = (c.height - dh) * 0.5 + offsetY * depthGain;
      ctx.drawImage(image, dx, dy, dw, dh);
    }
    this.upload(CARD_SAMPLERS.bg, c);
    this.bgW = c.width;
    this.bgH = c.height;
  }

  private bindTex(unit: number, tex = this.textures[unit]): void {
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, tex);
  }

  private drawTo(target?: BloomTarget): void {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, target?.fbo ?? null);
    gl.viewport(0, 0, target?.w ?? this.canvas.width, target?.h ?? this.canvas.height);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
  }

  private runBlurPass(src: BloomTarget, dst: BloomTarget, sx: number, sy: number): void {
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, src.tex);
    gl.uniform2f(this.uBlurStep, sx / src.w, sy / src.h);
    this.drawTo(dst);
  }

  public draw(opts: HoloCardDrawOptions): void {
    if (this.disposed || this.contextLost) return;
    const gl = this.gl;

    const { viewX, viewY } = computeHoloViewVector(opts.rotXDeg, opts.rotYDeg);
    if (opts.contourGlow && !this.bloom.length) {
      gl.activeTexture(gl.TEXTURE0 + CARD_SAMPLERS.art);
      this.bloom = [0.5, 0.5, 0.25, 0.25].map(scale => this.createBloomTarget(scale));
      gl.bindTexture(gl.TEXTURE_2D, this.textures[CARD_SAMPLERS.art]);
    } else if (!opts.contourGlow && this.bloom.length) this.releaseBloom();

    // Optional real-time multi-layer banana3-25d-parallax background inside the flat card
    if (!opts.volumetricMode && opts.parallaxBgLayers && opts.parallaxBgLayers.length >= 2) {
      this.compositeMultiLayerBackground(opts.parallaxBgLayers, viewX, viewY);
    }

    const live = opts.useLive2dSubject && opts.live2dCanvas?.width && opts.live2dCanvas.height
      ? opts.live2dCanvas : null;
    const source = live ?? opts.importedCharacter;
    const dynamic = !!live && !opts.isFrozenCanvas;
    if (source && (dynamic || this.lastStaticChar !== source)) {
      this.upload(CARD_SAMPLERS.art, source);
      const size = cardSourceSize(source);
      this.artW = size.width;
      this.artH = size.height;
      this.lastStaticChar = dynamic ? null : source;
    }

    const artScale = computeArtAspectScale(this.artW, this.artH, this.cardAspect);
    const gain = opts.useLive2dSubject && !opts.isFrozenCanvas && opts.depth <= 0.15
      ? 1.15 - Math.max(0, opts.depth) * 0.4 : 1;
    const bgScale = computeArtAspectScale(this.bgW, this.bgH, this.cardAspect);

    gl.disable(gl.BLEND);
    gl.bindVertexArray(null);
    gl.useProgram(this.cardProgram);
    // The blur pass uses only slot 0. Background, UI and structure remain bound until replaced.
    this.bindTex(CARD_SAMPLERS.bloomNear);
    this.bindTex(CARD_SAMPLERS.bloomWide);

    this.uniform('hasStructure', !opts.useLive2dSubject && this.hasCustomStructure ? 1 : 0);
    this.uniform('artPremul', dynamic ? 1 : 0);
    this.uniform('artScale', artScale.scaleX * gain, artScale.scaleY * gain);
    this.uniform('bgScale', bgScale.scaleX, bgScale.scaleY);
    this.uniform('artTexel', 1 / Math.max(1, this.artW), 1 / Math.max(1, this.artH));
    this.uniform('view', viewX, viewY);
    this.uniform('depth', opts.depth);
    this.uniform('contourBrightness', opts.contourGlow);
    this.uniform('foilPower', opts.foilPower);
    this.uniform('volumetricMode', opts.volumetricMode ? 1 : 0);
    this.uniform('extrusion', Math.max(0, Math.min(1, opts.extrusionStrength ?? 0)));
    this.uniform('transparentBg', opts.transparentBg ? 1 : 0);

    if (opts.contourGlow) {
      // The first horizontal blur consumes the emission texture. Reuse its storage for the near pass.
      const [near, temp, wideTemp, wide] = this.bloom;
      this.uniform('glowPass', 1);
      this.drawTo(near);

      gl.useProgram(this.blurProgram);
      gl.activeTexture(gl.TEXTURE0);
      this.runBlurPass(near, temp, 1.2, 0);
      this.runBlurPass(temp, near, 0, 1.2);
      this.runBlurPass(near, wideTemp, 5, 0);
      this.runBlurPass(wideTemp, wide, 0, 2.5);
      gl.useProgram(this.cardProgram);
      gl.bindTexture(gl.TEXTURE_2D, this.textures[CARD_SAMPLERS.art]);
      this.bindTex(CARD_SAMPLERS.bloomNear, near.tex);
      this.bindTex(CARD_SAMPLERS.bloomWide, wide.tex);
    }
    this.uniform('glowPass', 0);
    this.drawTo();
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.canvas.removeEventListener('webglcontextlost', this.handleContextLost);
    if (!this.contextLost) {
      const gl = this.gl;
      this.releaseBloom();
      for (const texture of this.textures) gl.deleteTexture(texture);
      gl.deleteProgram(this.cardProgram);
      gl.deleteProgram(this.blurProgram);
    }
    this.uniforms.clear();
    this.textures.length = 0;
    this.lastStaticChar = null;
    this.parallaxScratchCtx = null;
  }
}
