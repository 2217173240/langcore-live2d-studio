/**
 * Procedural collectible Holo Card assets (backgrounds, UI frames, card back) and
 * local multi-layer card importer (compatible with LerSent001/holo-card & maobao-ai/banana3-25d-parallax).
 */

import type { HoloCardBgPreset, HoloCardFrameStyle } from '../types/live2d';
import {
  classifyImportedCardFiles,
  computeSubjectAutoFitRect,
  normalizeAssetFilename,
  type AlphaBBox,
} from './holoCardMath';

export interface ImportedHoloCardBundle {
  name: string;
  kind: 'holo-pack' | 'parallax-layers' | 'single-background' | 'single-character';
  aspect: number;
  background: HTMLImageElement | HTMLCanvasElement | null;
  character: HTMLImageElement | HTMLCanvasElement | null;
  ui: HTMLImageElement | null;
  structure: HTMLImageElement | null;
  backDataUrl: string | null;
  /** Optional multi-layer parallax plates (`banana3-25d-parallax`) for depth-weighted background shifts. */
  parallaxLayers: Array<{ image: HTMLImageElement; z: number }>;
  dispose: () => void;
}

function makeCanvas(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d');
  if (!ctx) throw new Error('2D canvas unavailable');
  return [c, ctx];
}

type Paint = string | CanvasGradient;

function colors(gradient: CanvasGradient, stops: [number, string][]) {
  for (const [position, color] of stops) gradient.addColorStop(position, color);
  return gradient;
}

function solidDisc(ctx: CanvasRenderingContext2D, x: number, y: number, radius: number, color: Paint) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.arc(x, y, radius, 0, Math.PI * 2);
  ctx.fill();
}

function ring(ctx: CanvasRenderingContext2D, x: number, y: number, radius: number, paint: Paint, width: number, dash: number[] = []) {
  ctx.strokeStyle = paint;
  ctx.lineWidth = width;
  ctx.setLineDash(dash);
  ctx.beginPath();
  ctx.arc(x, y, radius, 0, Math.PI * 2);
  ctx.stroke();
}

function frame(ctx: CanvasRenderingContext2D, inset: number, radius: number, paint: Paint, width: number) {
  ctx.strokeStyle = paint;
  ctx.lineWidth = width;
  ctx.beginPath();
  ctx.roundRect(inset, inset, ctx.canvas.width - inset * 2, ctx.canvas.height - inset * 2, radius);
  ctx.stroke();
}

function seededRand(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Scans a transparent RGBA image/canvas on a fast 256px grid to measure both its tight
 * non-transparent alpha bounding box and overall transparent pixel ratio.
 */
export function scanSubjectAlphaMetrics(
  source: HTMLCanvasElement | HTMLImageElement
): { bbox: AlphaBBox | null; transparentRatio: number } {
  const srcW = source instanceof HTMLImageElement ? source.naturalWidth || source.width : source.width;
  const srcH = source instanceof HTMLImageElement ? source.naturalHeight || source.height : source.height;
  if (srcW <= 0 || srcH <= 0) return { bbox: null, transparentRatio: 0 };

  const probeMax = 256;
  const scale = Math.min(1, probeMax / Math.max(srcW, srcH));
  const pw = Math.max(1, Math.round(srcW * scale));
  const ph = Math.max(1, Math.round(srcH * scale));
  const [, pctx] = makeCanvas(pw, ph);
  pctx.clearRect(0, 0, pw, ph);
  pctx.drawImage(source, 0, 0, pw, ph);
  const data = pctx.getImageData(0, 0, pw, ph).data;

  let minX = pw;
  let minY = ph;
  let maxX = -1;
  let maxY = -1;
  let transparentCount = 0;
  const total = pw * ph;

  for (let y = 0; y < ph; y++) {
    for (let x = 0; x < pw; x++) {
      const a = data[(y * pw + x) * 4 + 3];
      if (a < 200) transparentCount++;
      if (a > 18) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  if (maxX < minX || maxY < minY) {
    return { bbox: null, transparentRatio: 1 };
  }

  const invX = srcW / pw;
  const invY = srcH / ph;
  return {
    transparentRatio: transparentCount / Math.max(1, total),
    bbox: {
      minX: Math.max(0, Math.floor(minX * invX)),
      minY: Math.max(0, Math.floor(minY * invY)),
      maxX: Math.min(srcW - 1, Math.ceil((maxX + 1) * invX) - 1),
      maxY: Math.min(srcH - 1, Math.ceil((maxY + 1) * invY) - 1),
      srcW,
      srcH,
    },
  };
}

/**
 * Reusable character normalization pipeline stage:
 * Takes ANY Live2D canvas render or external transparent character PNG, detects its tight alpha
 * silhouette, and outputs a standardized straight-RGBA card master (`1000 x Math.round(1000*aspect)`).
 */
export function normalizeSubjectToCardCanvas(
  source: HTMLCanvasElement | HTMLImageElement,
  aspect = 1.4,
  outW = 1000,
  bbox = scanSubjectAlphaMetrics(source).bbox
): HTMLCanvasElement | null {
  if (!bbox) return null;
  const outH = Math.round(outW * Math.max(0.75, Math.min(2.0, aspect)));
  const rect = computeSubjectAutoFitRect(bbox, outW, outH);
  const [out, ctx] = makeCanvas(outW, outH);
  ctx.clearRect(0, 0, outW, outH);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(source, rect.sx, rect.sy, rect.sw, rect.sh, rect.dx, rect.dy, rect.dw, rect.dh);
  return out;
}

/**
 * Generates an oversized 2x-cropped card background (`1000x1400`) so `b = (p-.5)*.5+.5-view*.25`
 * has rich off-center stars, celestial rings, and scenery sliding smoothly as the card tilts.
 */
export function buildHoloBackgroundCanvas(preset: Exclude<HoloCardBgPreset, 'custom'>): HTMLCanvasElement {
  const W = 1000;
  const H = 1400;
  const [c, ctx] = makeCanvas(W, H);

  const wash = (gradient: CanvasGradient, stops: [number, string][]) => {
    ctx.fillStyle = colors(gradient, stops);
    ctx.fillRect(0, 0, W, H);
  };
  if (preset === 'crystal_clear') {
    wash(ctx.createLinearGradient(0, 0, W, H), [
      [0, 'rgba(224, 244, 255, 0.10)'], [0.5, 'rgba(186, 230, 253, 0.03)'], [1, 'rgba(240, 249, 255, 0.10)'],
    ]);
    return c;
  }

  if (preset === 'sakura_shrine') {
    const rand = seededRand(40412);
    wash(ctx.createLinearGradient(0, 0, W * 0.4, H), [
      [0, '#100c29'], [0.35, '#251a4e'], [0.68, '#3b245f'], [1, '#121530'],
    ]);
    // Warm golden moon halo behind upper card
    const mx = W * 0.62;
    const my = H * 0.34;
    const halo = ctx.createRadialGradient(mx, my, 20, mx, my, 340);
    halo.addColorStop(0, 'rgba(255, 248, 220, 0.92)');
    halo.addColorStop(0.24, 'rgba(251, 191, 212, 0.42)');
    halo.addColorStop(0.55, 'rgba(167, 139, 250, 0.16)');
    halo.addColorStop(1, 'rgba(16, 12, 41, 0)');
    solidDisc(ctx, mx, my, 340, halo);
    solidDisc(ctx, mx, my, 88, '#fff9e6');
    // Soft pink sakura clouds & petals scattered across the oversized canvas
    for (let i = 0; i < 64; i++) {
      const px = rand() * W;
      const py = rand() * H;
      const pr = 8 + rand() * 24;
      const g = ctx.createRadialGradient(px, py, 1, px, py, pr);
      g.addColorStop(0, `rgba(255, 224, 240, ${0.24 + rand() * 0.4})`);
      g.addColorStop(1, 'rgba(244, 114, 182, 0)');
      solidDisc(ctx, px, py, pr, g);
    }
    // Distant twilight mountains + warm temple glow at lower third
    ctx.fillStyle = 'rgba(22, 16, 46, 0.85)';
    ctx.beginPath();
    ctx.moveTo(0, H);
    ctx.lineTo(0, H * 0.7);
    ctx.quadraticCurveTo(W * 0.25, H * 0.58, W * 0.52, H * 0.67);
    ctx.quadraticCurveTo(W * 0.78, H * 0.74, W, H * 0.62);
    ctx.lineTo(W, H);
    ctx.closePath();
    ctx.fill();

    // Stars
    for (let i = 0; i < 140; i++) {
      const color = `rgba(255, 244, 228, ${0.25 + rand() * 0.7})`;
      solidDisc(ctx, rand() * W, rand() * H * 0.72, 1 + rand() * 2.2, color);
    }
    return c;
  }

  if (preset === 'cyber_holo') {
    const rand = seededRand(90210);
    wash(ctx.createLinearGradient(0, 0, W, H), [
      [0, '#04091a'], [0.45, '#0b1e42'], [0.75, '#191445'], [1, '#060c1f'],
    ]);
    wash(ctx.createRadialGradient(W * 0.3, H * 0.42, 20, W * 0.3, H * 0.42, 420), [
      [0, 'rgba(56, 189, 248, 0.42)'], [1, 'rgba(56, 189, 248, 0)'],
    ]);
    wash(ctx.createRadialGradient(W * 0.72, H * 0.58, 20, W * 0.72, H * 0.58, 440), [
      [0, 'rgba(232, 121, 249, 0.35)'], [1, 'rgba(232, 121, 249, 0)'],
    ]);
    // Perspective cyber grid lines
    ctx.strokeStyle = 'rgba(95, 211, 243, 0.16)';
    ctx.lineWidth = 1.5;
    for (let x = 0; x <= W; x += 48) {
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, H);
      ctx.stroke();
    }
    for (let y = 0; y <= H; y += 48) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(W, y);
      ctx.stroke();
    }

    // Concentric holographic telemetry rings behind center
    const cx = W * 0.5;
    const cy = H * 0.48;
    ctx.save();
    ring(ctx, cx, cy, 240, 'rgba(95, 211, 243, 0.52)', 3, [36, 16, 10, 14]);
    ring(ctx, cx, cy, 310, 'rgba(232, 121, 249, 0.42)', 2, [16, 20]);
    ctx.restore();

    // Glowing data nodes
    for (let i = 0; i < 90; i++) {
      const nx = rand() * W;
      const ny = rand() * H;
      ctx.fillStyle = i % 2 === 0 ? 'rgba(125, 211, 252, 0.65)' : 'rgba(244, 114, 182, 0.55)';
      ctx.fillRect(nx, ny, 3 + rand() * 5, 3 + rand() * 5);
    }
    return c;
  }

  // Default: prism_cosmos (星轨琉璃 / Astral Prism)
  const rand = seededRand(202612);
  wash(ctx.createRadialGradient(W * 0.5, H * 0.44, 40, W * 0.5, H * 0.5, W * 0.95), [
    [0, '#1e3570'], [0.38, '#13204d'], [0.72, '#0c1332'], [1, '#060918'],
  ]);
  // Prismatic nebula clouds
  const clouds: Array<[number, number, number, string]> = [
    [W * 0.28, H * 0.34, 340, 'rgba(95, 211, 243, 0.28)'],
    [W * 0.74, H * 0.44, 360, 'rgba(167, 139, 250, 0.26)'],
    [W * 0.46, H * 0.7, 320, 'rgba(251, 191, 36, 0.16)'],
  ];
  for (const [x, y, r, col] of clouds) {
    const g = ctx.createRadialGradient(x, y, 10, x, y, r);
    g.addColorStop(0, col);
    g.addColorStop(1, 'rgba(0,0,0,0)');
    solidDisc(ctx, x, y, r, g);
  }
  // Celestial astrolabe rings behind the character
  const cx = W * 0.5;
  const cy = H * 0.47;
  ctx.save();
  ring(ctx, cx, cy, 215, 'rgba(246, 218, 134, 0.44)', 2.2);
  ring(ctx, cx, cy, 275, 'rgba(147, 197, 253, 0.34)', 1.6, [12, 12]);
  ring(ctx, cx, cy, 345, 'rgba(246, 218, 134, 0.26)', 1.4);
  // Golden 8-point starburst behind character
  ctx.strokeStyle = 'rgba(255, 232, 163, 0.34)';
  ctx.lineWidth = 1.5;
  for (let i = 0; i < 8; i++) {
    const ang = (i * Math.PI) / 4;
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(ang) * 90, cy + Math.sin(ang) * 90);
    ctx.lineTo(cx + Math.cos(ang) * 345, cy + Math.sin(ang) * 345);
    ctx.stroke();
  }
  ctx.restore();

  // Starfield + crisp 4-point sparkles
  for (let i = 0; i < 180; i++) {
    const sx = rand() * W;
    const sy = rand() * H;
    const sr = 0.8 + rand() * 2.2;
    const color = i % 4 === 0
      ? `rgba(254, 240, 138, ${0.35 + rand() * 0.65})`
      : `rgba(224, 242, 254, ${0.25 + rand() * 0.7})`;
    solidDisc(ctx, sx, sy, sr, color);
  }
  return c;
}

/**
 * Generates the transparent collectible front UI plate (`uiTex`, 1000x1400) that moves
 * independently above the character at `u = p - view * 0.14 * max(depth, 0)` and occludes bloom.
 */
export function buildHoloUiFrameCanvas(
  style: HoloCardFrameStyle,
  characterName: string,
  subtitle: string,
  part: 'full' | 'border' | 'plaque' = 'full'
): HTMLCanvasElement {
  const W = 1000;
  const H = 1400;
  const [c, ctx] = makeCanvas(W, H);
  if (style === 'none') return c;
  const drawBorder = part === 'full' || part === 'border';
  const drawPlaque = part === 'full' || part === 'plaque';

  const badge = (x: number, y: number, w: number, h: number, r: number, fill: Paint, edge: Paint, weight: number) => {
    ctx.fillStyle = fill;
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, r);
    ctx.fill();
    ctx.strokeStyle = edge;
    ctx.lineWidth = weight;
    ctx.stroke();
  };
  ctx.textBaseline = 'middle';
  const text = (value: string, x: number, y: number, font: string, fill: string, align: CanvasTextAlign = 'left') => {
    ctx.textAlign = align;
    ctx.fillStyle = fill;
    ctx.font = font;
    ctx.fillText(value, x, y);
  };
  const mono = 'ui-monospace, SFMono-Regular, monospace';
  const sans = 'system-ui, -apple-system, sans-serif';
  if (style === 'minimal') {
    if (drawBorder) {
      const g = colors(ctx.createLinearGradient(0, 0, W, H), [
        [0, 'rgba(255, 255, 255, 0.78)'], [0.5, 'rgba(186, 230, 253, 0.55)'], [1, 'rgba(255, 255, 255, 0.78)'],
      ]);
      frame(ctx, 26, 34, g, 6);
    }
    if (drawPlaque) {
      badge(64, H - 142, W - 128, 76, 22, 'rgba(10, 14, 26, 0.68)', 'rgba(255, 255, 255, 0.28)', 2);
      text(characterName, 94, H - 104, '700 34px ' + sans, '#f8fafc');
      text('LIVE2D · 3D', W - 94, H - 104, '600 18px ' + mono, 'rgba(186, 230, 253, 0.9)', 'right');
    }
    return c;
  }

  if (style === 'cyber') {
    const neon = colors(ctx.createLinearGradient(0, 0, W, H), [[0, '#5fd3f3'], [0.5, '#818cf8'], [1, '#f472b6']]);
    if (drawBorder) {
      frame(ctx, 22, 36, neon, 9);
      frame(ctx, 38, 26, 'rgba(255, 255, 255, 0.35)', 2);
      const navy = 'rgba(8, 14, 30, 0.82)';
      badge(54, 54, 210, 52, 14, navy, '#5fd3f3', 2.5);
      text('HOLO // 01', 76, 80, '700 22px ' + mono, '#7dd3fc');
      badge(W - 196, 54, 142, 52, 14, navy, '#6ef24c', 2.5);
      solidDisc(ctx, W - 166, 80, 7, '#6ef24c');
      text('LIVE', W - 144, 81, '700 22px ' + mono, '#f8fafc');
    }
    if (drawPlaque) {
      badge(50, H - 188, W - 100, 128, 22, 'rgba(8, 12, 28, 0.82)', neon, 3);
      text(characterName, 82, H - 134, '800 42px ' + sans, '#ffffff');
      text(subtitle.slice(0, 34), 82, H - 90, '500 22px ' + sans, '#93c5fd');
    }
    return c;
  }

  const gold = colors(ctx.createLinearGradient(0, 0, W, H), [
    [0, '#fef08a'], [0.28, '#d4af37'], [0.55, '#fffbeb'], [0.82, '#c89b3c'], [1, '#fde68a'],
  ]);
  if (drawBorder) {
    frame(ctx, 20, 38, gold, 14);
    frame(ctx, 40, 26, 'rgba(254, 243, 199, 0.65)', 2.5);
    // Corner diamond filigree ornaments
    const drawCornerDiamond = (cx: number, cy: number) => {
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(Math.PI / 4);
      ctx.fillStyle = gold;
      ctx.fillRect(-10, -10, 20, 20);
      ctx.fillStyle = '#0f172a';
      ctx.fillRect(-5, -5, 10, 10);
      ctx.restore();
    };
    drawCornerDiamond(46, 46);
    drawCornerDiamond(W - 46, 46);
    drawCornerDiamond(46, H - 46);
    drawCornerDiamond(W - 46, H - 46);

    badge(58, 56, 152, 54, 27, 'rgba(13, 19, 38, 0.84)', gold, 3);
    text('SSR', 134, 84, '900 28px Georgia, "Times New Roman", serif', '#fde68a', 'center');
    text('★ ★ ★ ★ ★', W - 64, 84, '700 26px system-ui, sans-serif', '#fde68a', 'right');
  }

  if (drawPlaque) {
    const plate = colors(ctx.createLinearGradient(56, H - 196, 56, H - 60), [
      [0, 'rgba(14, 22, 46, 0.78)'], [1, 'rgba(8, 12, 28, 0.92)'],
    ]);
    badge(56, H - 196, W - 112, 134, 24, plate, gold, 3.5);
    ctx.fillStyle = 'rgba(253, 230, 138, 0.35)';
    ctx.fillRect(88, H - 116, W - 176, 1.5);
    text(characterName, 88, H - 148, '800 44px ' + sans, '#fffbeb');
    text(subtitle.slice(0, 34), 88, H - 88, '600 21px ' + sans, 'rgba(253, 230, 138, 0.9)');
    text('LIVE2D HOLO', W - 88, H - 148, '700 18px ' + mono, 'rgba(186, 230, 253, 0.85)', 'right');
  }
  return c;
}

/**
 * Generates an ornate navy-and-gold celestial card back (180° flip face) as a PNG data URL.
 */
export function buildHoloCardBackDataUrl(title = 'LIVE2D STUDIO'): string {
  const W = 700;
  const H = 980;
  const [c, ctx] = makeCanvas(W, H);

  const bg = ctx.createRadialGradient(W * 0.5, H * 0.5, 40, W * 0.5, H * 0.5, H * 0.72);
  bg.addColorStop(0, '#182b68');
  bg.addColorStop(0.55, '#0e1940');
  bg.addColorStop(1, '#070c22');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);

  const gold = ctx.createLinearGradient(0, 0, W, H);
  gold.addColorStop(0, '#fef08a');
  gold.addColorStop(0.35, '#d4af37');
  gold.addColorStop(0.68, '#fffbeb');
  gold.addColorStop(1, '#b8860b');

  // Subtle geometric diamond lattice background
  ctx.strokeStyle = 'rgba(212, 175, 55, 0.08)';
  ctx.lineWidth = 1;
  for (let i = -H; i < W + H; i += 36) {
    ctx.beginPath();
    ctx.moveTo(i, 0);
    ctx.lineTo(i + H, H);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(i, 0);
    ctx.lineTo(i - H, H);
    ctx.stroke();
  }

  frame(ctx, 24, 30, gold, 10);
  frame(ctx, 42, 20, 'rgba(253, 230, 138, 0.55)', 2);
  // Central celestial emblem
  const cx = W * 0.5;
  const cy = H * 0.5;
  ctx.save();
  ctx.translate(cx, cy);

  ring(ctx, 0, 0, 168, gold, 3.5);
  ring(ctx, 0, 0, 198, 'rgba(253, 230, 138, 0.5)', 1.8, [10, 10]);
  ctx.setLineDash([]);
  // 8-point gilded compass star
  for (let i = 0; i < 8; i++) {
    ctx.save();
    ctx.rotate((i * Math.PI) / 4);
    const len = i % 2 === 0 ? 156 : 108;
    const wid = i % 2 === 0 ? 18 : 11;
    ctx.fillStyle = i % 2 === 0 ? gold : 'rgba(253, 230, 138, 0.65)';
    ctx.beginPath();
    ctx.moveTo(0, -len);
    ctx.lineTo(wid, 0);
    ctx.lineTo(0, len);
    ctx.lineTo(-wid, 0);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  // Center jewel
  const gem = ctx.createRadialGradient(-8, -8, 4, 0, 0, 38);
  gem.addColorStop(0, '#e0f2fe');
  gem.addColorStop(0.55, '#38bdf8');
  gem.addColorStop(1, '#1d4ed8');
  solidDisc(ctx, 0, 0, 36, gem);
  ctx.strokeStyle = gold;
  ctx.lineWidth = 4;
  ctx.stroke();
  ctx.restore();

  // Top & bottom subtle typography
  ctx.fillStyle = 'rgba(253, 230, 138, 0.85)';
  ctx.font = '700 20px Georgia, "Times New Roman", serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('✦  ' + title.toUpperCase() + '  ✦', cx, 118);
  ctx.fillText('✦  HOLOGRAPHIC EDITION  ✦', cx, H - 118);

  return c.toDataURL('image/png');
}

async function loadImageUrl(url: string): Promise<HTMLImageElement> {
  const image = new Image();
  image.src = url;
  await image.decode();
  return image;
}

interface CardMetadata {
  name?: string;
  layers?: Array<{ file?: string; z?: number }>;
}

async function optionalMetadata(file: File | undefined): Promise<CardMetadata> {
  if (!file) return {};
  const text = await file.text();
  try {
    return JSON.parse(text) ?? {};
  } catch (error) {
    // Optional manifests do not make otherwise valid local image packs unusable.
    if (error instanceof SyntaxError) return {};
    throw error;
  }
}
/**
 * Imports local files from either:
 * 1. `LerSent001/holo-card` (4 layers: `character`, `background`, `ui`, `structure`, optional `back`/`manifest.json`)
 * 2. `maobao-ai/banana3-25d-parallax` (`scene_config.json` + `L1..LN.png` multi-layer depth stack)
 * 3. A single custom card background image.
 */
export async function importHoloCardFiles(files: readonly File[]): Promise<ImportedHoloCardBundle> {
  if (files.length === 0) throw new Error('NO_FILES');

  const pathMap = new Map(files.map(f => [f.webkitRelativePath || f.name, f]));
  const rawPaths = Array.from(pathMap.keys());
  const classified = classifyImportedCardFiles(rawPaths);
  const objectUrls: string[] = [];
  const dispose = () => {
    for (const url of objectUrls) URL.revokeObjectURL(url);
    objectUrls.length = 0;
  };
  const imageUrl = (rawPath?: string) => {
    const file = rawPath && pathMap.get(rawPath);
    if (!file) return null;
    const url = URL.createObjectURL(file);
    objectUrls.push(url);
    return url;
  };
  const loadByPath = (rawPath?: string) => {
    const url = imageUrl(rawPath);
    return url ? loadImageUrl(url) : null;
  };

  const folder = rawPaths[0].split('/').find(Boolean);
  const metadata = classified.kind === 'parallax-layers' ? classified.sceneConfig : classified.manifest;
  const { name: title, layers } = await optionalMetadata(pathMap.get(metadata ?? ''));
  const name = (typeof title === 'string' && title.trim()) || (folder && !folder.includes('.') ? folder : 'Custom Card');
  const defaults: ImportedHoloCardBundle = {
    name, kind: classified.kind, aspect: 1.4, dispose,
    character: null, background: null, ui: null, structure: null, backDataUrl: null, parallaxLayers: [],
  };

  try {
    if (classified.kind === 'holo-pack') {
      const [character, background, ui, structure] = await Promise.all([
        loadByPath(classified.character),
        loadByPath(classified.background),
        loadByPath(classified.ui),
        loadByPath(classified.structure),
      ]);
      const refImg = character ?? background ?? ui;
      if (!refImg) throw new Error('NO_VALID_IMAGES');
      const aspect = refImg.naturalWidth > 0 ? refImg.naturalHeight / refImg.naturalWidth : 1.4;

      return {
        ...defaults, background, character, ui, structure,
        aspect: Math.max(0.75, Math.min(2.0, aspect)),
        backDataUrl: imageUrl(classified.back),
      };
    }

    if (classified.kind === 'parallax-layers') {
      const byBase = new Map(classified.parallaxLayers.map(p => [normalizeAssetFilename(p).toLowerCase(), p]));
      const orderedNames: string[] = [];
      const zByPath = new Map<string, number>();
      if (Array.isArray(layers)) {
        for (const item of layers) {
          if (typeof item?.file !== 'string') continue;
          const path = byBase.get(normalizeAssetFilename(item.file).toLowerCase());
          if (!path) continue;
          orderedNames.push(path);
          if (typeof item.z === 'number' && Number.isFinite(item.z)) zByPath.set(path, item.z);
        }
      }
      if (orderedNames.length === 0) orderedNames.push(...classified.parallaxLayers);
      const loadedLayers: Array<{ image: HTMLImageElement; z: number }> = [];
      for (let i = 0; i < orderedNames.length; i++) {
        const img = await loadByPath(orderedNames[i]);
        if (!img) continue;
        const fallbackZ = Math.round(2400 - (i / Math.max(1, orderedNames.length - 1)) * 1600);
        loadedLayers.push({ image: img, z: zByPath.get(orderedNames[i]) ?? fallbackZ });
      }
      if (loadedLayers.length === 0) throw new Error('NO_VALID_IMAGES');

      // Also build a clean composited fallback plate for offline HTML export
      const first = loadedLayers[0].image;
      const [comp, compCtx] = makeCanvas(
        Math.min(1200, first.naturalWidth || 1000),
        Math.min(1680, first.naturalHeight || 1400)
      );
      for (const layer of loadedLayers) {
        compCtx.drawImage(layer.image, 0, 0, comp.width, comp.height);
      }

      return { ...defaults, background: comp, parallaxLayers: loadedLayers };
    }

    const image = await loadByPath(classified.background);
    if (!image) throw new Error('NO_VALID_IMAGES');
    defaults.name = normalizeAssetFilename(classified.background || 'Custom').replace(/\.[^.]+$/, '');
    const { transparentRatio, bbox } = scanSubjectAlphaMetrics(image);
    if (transparentRatio <= 0.05) return { ...defaults, background: image };
    const character = normalizeSubjectToCardCanvas(image, 1.4, 1000, bbox) ?? image;
    if (character !== image) dispose();
    return { ...defaults, kind: 'single-character', character };
  } catch (err) {
    dispose();
    throw err;
  }
}
