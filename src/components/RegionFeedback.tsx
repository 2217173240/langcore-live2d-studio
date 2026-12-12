import { copyTextToClipboard, selectCopyField } from '../utils/clipboard';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, Copy, Download, Eraser, Pencil, SquareDashedMousePointer, Trash2, Undo2, X } from 'lucide-react';
import { useI18n, type Locale } from '../i18n/translations';
import { PromptDialog } from './PromptDialog';
import { PARAM_DEFINITIONS, type Live2DPartMeta, type ParamValues, type RigManifest } from '../types/live2d';

/**
 * Region feedback: drag boxes over the stage, write what is wrong with each spot,
 * then hand the whole batch to an AI assistant in one go. One click puts both the
 * text and a single contact sheet (every crop, numbered, with its note) on the clipboard.
 *
 * Boxes are stored in model-canvas pixels, so they stay glued to the model while zooming.
 */

interface ViewState {
  zoom: number;
  panX: number;
  panY: number;
}

interface ModelRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface HitPart {
  part: Live2DPartMeta;
  /** Share of the box painted by this part (0..1). */
  boxShare: number;
}

interface Shot {
  canvas: HTMLCanvasElement;
  /** Where the red box sits inside the crop, in crop pixels. */
  boxX: number;
  boxY: number;
  /** The model-canvas area the crop covers, so pen strokes can be mapped onto it. */
  model: ModelRect;
}

/** One red-pen stroke, as points in model-canvas pixels. */
type Stroke = Array<[number, number]>;

interface Note {
  id: number;
  box: ModelRect;
  comment: string;
  excluded: string[];
  /** Red-pen marks that point at the exact problem inside the box. */
  strokes: Stroke[];
  hits: HitPart[];
  shot: Shot | null;
  /** Pose and zoom at the moment the box was drawn. */
  params: ParamValues;
  zoom: number;
}

interface RegionFeedbackProps {
  mobile: boolean;
  active: boolean;
  onClose: () => void;
  canvasRef: React.RefObject<HTMLCanvasElement | null>;
  manifest: RigManifest | null;
  view: ViewState;
  getParams: () => ParamValues;
  characterName: string;
  locale: Locale;
  onToast: (message: string) => void;
  /** Lets the toolbar button show how many regions are waiting. */
  onCountChange?: (count: number) => void;
}

interface FeedbackCopy {
  title: (count: number) => string;
  region: (r: ModelRect) => string;
  parts: string;
  noParts: string;
  placeholder: string;
  emptyRow: string;
  copyAll: (count: number) => string;
  download: string;
  clear: string;
  remove: string;
  close: string;
  copied: (count: number) => string;
  copiedTextOnly: string;
  failed: string;
  needComment: (index: number) => string;
  pasteTip: string;
}

export const REGION_FEEDBACK_COPY: Record<Locale, FeedbackCopy> = {
  'zh-CN': {
    title: (n) => `修改意见 · 共 ${n} 处`,
    region: (r) => `画布 x ${r.x} · y ${r.y} · ${r.w}×${r.h}`,
    parts: '涉及部件（点一下可以去掉）',
    noParts: '框里没有部件',
    placeholder: '这里哪儿不对、想改成什么样。例如：刘海转头时整片平移，应该近侧展开、远侧压缩。',
    emptyRow: '还没写意见',
    copyAll: (n) => (n > 1 ? `复制 ${n} 处给 AI` : '复制给 AI'),
    download: '下载图片',
    clear: '清空全部',
    remove: '删掉这一处',
    close: '关闭',
    copied: (n) => `${n} 处意见已复制（文字和图一起），粘贴给你的 AI`,
    copiedTextOnly: '只复制到了文字，图片请点下载',
    failed: '复制失败',
    needComment: (i) => `第 ${i} 处还没写意见`,
    pasteTip: '文字和图一次复制好，粘贴一下就行。有的输入框只收其中一样，图里已经写全了每处的意见和部件。',
  },
  'zh-TW': {
    title: (n) => `修改意見 · 共 ${n} 處`,
    region: (r) => `畫布 x ${r.x} · y ${r.y} · ${r.w}×${r.h}`,
    parts: '涉及部件（點一下可以去掉）',
    noParts: '框裡沒有部件',
    placeholder: '這裡哪裡不對、想改成什麼樣。例如：瀏海轉頭時整片平移，應該近側展開、遠側壓縮。',
    emptyRow: '還沒寫意見',
    copyAll: (n) => (n > 1 ? `複製 ${n} 處給 AI` : '複製給 AI'),
    download: '下載圖片',
    clear: '清空全部',
    remove: '刪掉這一處',
    close: '關閉',
    copied: (n) => `${n} 處意見已複製（文字和圖一起），貼給你的 AI`,
    copiedTextOnly: '只複製到了文字，圖片請點下載',
    failed: '複製失敗',
    needComment: (i) => `第 ${i} 處還沒寫意見`,
    pasteTip: '文字和圖一次複製好，貼一下就行。有的輸入框只收其中一樣，圖裡已經寫全了每處的意見和部件。',
  },
  en: {
    title: (n) => `Feedback · ${n} region${n === 1 ? '' : 's'}`,
    region: (r) => `canvas x ${r.x} · y ${r.y} · ${r.w}×${r.h}`,
    parts: 'Parts involved (click to drop one)',
    noParts: 'No parts inside the box',
    placeholder: 'What is wrong here and what it should look like instead.',
    emptyRow: 'No note yet',
    copyAll: (n) => (n > 1 ? `Copy ${n} for AI` : 'Copy for AI'),
    download: 'Download image',
    clear: 'Clear all',
    remove: 'Remove this region',
    close: 'Close',
    copied: (n) => `${n} note${n === 1 ? '' : 's'} copied (text and image). Paste to your AI`,
    copiedTextOnly: 'Only the text was copied. Use download for the image',
    failed: 'Copy failed',
    needComment: (i) => `Region ${i} has no note yet`,
    pasteTip: 'Text and image are copied together, so one paste is enough. Some inputs keep only one of them; the image spells out every note and part.',
  },
  ja: {
    title: (n) => `修正コメント · ${n} か所`,
    region: (r) => `キャンバス x ${r.x} · y ${r.y} · ${r.w}×${r.h}`,
    parts: '関係するパーツ（クリックで除外）',
    noParts: '範囲内にパーツがありません',
    placeholder: 'どこがおかしいか、どう直したいかを書いてください。',
    emptyRow: 'コメント未記入',
    copyAll: (n) => (n > 1 ? `${n} か所を AI 用にコピー` : 'AI 用にコピー'),
    download: '画像を保存',
    clear: 'すべて消去',
    remove: 'この範囲を削除',
    close: '閉じる',
    copied: (n) => `${n} か所をコピーしました（文章と画像）。AI に貼り付けてください`,
    copiedTextOnly: '文章だけコピーされました。画像は保存してください',
    failed: 'コピーに失敗しました',
    needComment: (i) => `${i} か所目のコメントが未記入です`,
    pasteTip: '文章と画像を同時にコピーするので、貼り付けは一回で済みます。片方しか受け取らない入力欄でも、画像に全コメントとパーツが書いてあります。',
  },
  ko: {
    title: (n) => `수정 의견 · ${n}곳`,
    region: (r) => `캔버스 x ${r.x} · y ${r.y} · ${r.w}×${r.h}`,
    parts: '관련 파츠 (클릭하면 제외)',
    noParts: '영역 안에 파츠가 없습니다',
    placeholder: '어디가 이상한지, 어떻게 바꾸고 싶은지 적어 주세요.',
    emptyRow: '의견 없음',
    copyAll: (n) => (n > 1 ? `${n}곳 AI용으로 복사` : 'AI용으로 복사'),
    download: '이미지 저장',
    clear: '모두 지우기',
    remove: '이 영역 삭제',
    close: '닫기',
    copied: (n) => `${n}곳을 복사했습니다 (글과 이미지). AI에 붙여 넣으세요`,
    copiedTextOnly: '글만 복사되었습니다. 이미지는 저장해 주세요',
    failed: '복사에 실패했습니다',
    needComment: (i) => `${i}번 영역에 의견이 없습니다`,
    pasteTip: '글과 이미지를 함께 복사하므로 한 번만 붙여 넣으면 됩니다. 한쪽만 받는 입력창도 있어서, 이미지 안에 모든 의견과 파츠를 적어 두었습니다.',
  },
};

interface SidebarCopy {
  empty: string;
  save: string;
  toolBox: string;
  toolPen: string;
  penHint: (index: number) => string;
  penTip: string;
  penNeedBox: string;
  undoStroke: string;
  clearStrokes: string;
}

const SIDEBAR_COPY: Record<Locale, SidebarCopy> = {
  'zh-CN': {
    empty: '在模型上拖框，写下修改意见，再复制图文给 AI 或群友。不会自动发送。',
    save: '保存图片',
    toolBox: '框选',
    toolPen: '红笔',
    penHint: (i) => `红笔：在第 ${i} 处上圈出具体的问题点`,
    penTip: '直接在这张图上画，圈出具体问题点',
    penNeedBox: '先框一处，再用红笔圈',
    undoStroke: '撤销一笔',
    clearStrokes: '擦掉全部笔迹',
  },
  'zh-TW': {
    empty: '在模型上拖框，寫下修改意見，再複製圖文給 AI 或群友。不會自動傳送。',
    save: '儲存圖片',
    toolBox: '框選',
    toolPen: '紅筆',
    penHint: (i) => `紅筆：在第 ${i} 處上圈出具體的問題點`,
    penTip: '直接在這張圖上畫，圈出具體問題點',
    penNeedBox: '先框一處，再用紅筆圈',
    undoStroke: '復原一筆',
    clearStrokes: '擦掉全部筆跡',
  },
  en: {
    empty: 'Drag a box on the model and write a note. Copy it with the image to an AI chat or QQ group. Nothing is sent automatically.',
    save: 'Save image',
    toolBox: 'Box',
    toolPen: 'Red pen',
    penHint: (i) => `Red pen: circle the exact problem in region ${i}`,
    penTip: 'Draw on this picture to circle the exact spot',
    penNeedBox: 'Box a region first, then use the pen',
    undoStroke: 'Undo last stroke',
    clearStrokes: 'Erase all strokes',
  },
  ja: {
    empty: 'モデル上をドラッグで囲み、コメントを書いて画像と一緒にコピーします。AI や QQ には自動送信されません。',
    save: '画像を保存',
    toolBox: '範囲',
    toolPen: '赤ペン',
    penHint: (i) => `赤ペン：${i} か所目の問題箇所を囲んでください`,
    penTip: 'この画像に直接描いて、問題箇所を囲めます',
    penNeedBox: '先に範囲を囲んでから赤ペンを使ってください',
    undoStroke: '一筆戻す',
    clearStrokes: '線をすべて消す',
  },
  ko: {
    empty: '모델 위를 드래그해 영역을 선택하고 의견을 적으세요. 이미지와 함께 복사해 AI나 QQ에 직접 전달할 수 있어요.',
    save: '이미지 저장',
    toolBox: '영역',
    toolPen: '빨간 펜',
    penHint: (i) => `빨간 펜: ${i}번 영역에서 문제 지점을 표시하세요`,
    penTip: '이 이미지 위에 직접 그려 문제 지점을 표시하세요',
    penNeedBox: '먼저 영역을 선택한 뒤 펜을 사용하세요',
    undoStroke: '한 획 취소',
    clearStrokes: '펜 자국 모두 지우기',
  },
};

const PANEL_WIDTH = 330;
const MIN_BOX_PX = 6;
const RED = '#ff2d2d';

function isZh(locale: Locale): boolean {
  return locale === 'zh-CN' || locale === 'zh-TW';
}

/** Use the shader's uniform letterbox scale for both the crop and all pen points. */
function projection({ canvasWidth, canvasHeight }: RigManifest, rect: DOMRect, view: ViewState) {
  const scale = view.zoom * Math.min(rect.width / canvasWidth, rect.height / canvasHeight);
  const left = rect.left + (rect.width * (1 + view.panX) - canvasWidth * scale) / 2;
  const top = rect.top + (rect.height * (1 - view.panY) - canvasHeight * scale) / 2;
  return {
    toModel: (x: number, y: number): [number, number] => [(x - left) / scale, (y - top) / scale],
    box: ({ x, y, w, h }: ModelRect) => new DOMRect(left + x * scale, top + y * scale, w * scale, h * scale),
    transform: (x: number, y: number) => `translate(${left - x} ${top - y}) scale(${scale})`,
  };
}

/** A note has a single visible preview. Reuse its original canvas instead of encoding a PNG per selection. */
const Preview = React.memo(function Preview({ shot, small = false }: { shot: Shot; small?: boolean }) {
  const mount = useCallback((host: HTMLSpanElement | null) => {
    if (host) {
      shot.canvas.style.cssText = 'width:100%;height:100%;display:block;object-fit:' + (small ? 'cover' : 'fill');
      host.replaceChildren(shot.canvas);
    }
  }, [shot, small]);
  return <span aria-hidden ref={mount}
    className={small ? 'shrink-0 w-8 h-8 rounded-[6px] overflow-hidden' : 'absolute inset-0 pointer-events-none'}
    style={small ? { border: '1px solid var(--md-sys-color-outline-variant)' } : undefined} />;
});

/** Parts whose rest bounds overlap the box, front-most first. */
function findHitParts(manifest: RigManifest, box: ModelRect): HitPart[] {
  const boxArea = Math.max(1, box.w * box.h);
  const hits: HitPart[] = [];
  for (const part of manifest.parts) {
    if (!part.visible) continue;
    const b = part.bounds;
    const ix = Math.min(box.x + box.w, b.x + b.w) - Math.max(box.x, b.x);
    const iy = Math.min(box.y + box.h, b.y + b.h) - Math.max(box.y, b.y);
    if (ix <= 0 || iy <= 0) continue;
    hits.push({ part, boxShare: (ix * iy) / boxArea });
  }
  return hits.sort((a, b) => b.part.zIndex - a.part.zIndex);
}

function loadPartImage({ part }: HitPart) {
  return new Promise<HTMLImageElement | null>((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = part.src;
  });
}

/** Bound decoded images to one batch. One canvas read per batch preserves front-to-back order. */
async function measureHitParts(rough: HitPart[], box: ModelRect): Promise<HitPart[]> {
  const size = 48, batch = 16;
  const probe = document.createElement('canvas');
  probe.width = size;
  probe.height = size * batch;
  const ctx = probe.getContext('2d', { willReadFrequently: true });
  if (!ctx) return rough;
  const refined: HitPart[] = [];
  for (let start = 0; start < rough.length; start += batch) {
    const hits = rough.slice(start, start + batch);
    const images = await Promise.all(hits.map(loadPartImage));
    ctx.clearRect(0, 0, size, size * hits.length);
    images.forEach((img, i) => {
      if (!img?.naturalWidth) return;
      const b = hits[i].part.bounds;
      const kx = img.naturalWidth / Math.max(1, b.w);
      const ky = img.naturalHeight / Math.max(1, b.h);
      const x = Math.max(box.x, b.x), y = Math.max(box.y, b.y);
      const w = Math.min(box.x + box.w, b.x + b.w) - x;
      const h = Math.min(box.y + box.h, b.y + b.h) - y;
      ctx.drawImage(img, (x - b.x) * kx, (y - b.y) * ky, w * kx, h * ky, 0, size * i, size, size);
    });
    const data = ctx.getImageData(0, 0, size, size * hits.length).data;
    for (const [i, hit] of hits.entries()) {
      if (!images[i]?.naturalWidth) {
        refined.push(hit);
        continue;
      }
      let solid = 0;
      const stride = size * size * 4;
      for (let a = i * stride + 3; a < (i + 1) * stride; a += 4) if (data[a] > 24) solid++;
      const boxShare = hit.boxShare * (solid / (size * size));
      if (boxShare >= 0.01) refined.push({ ...hit, boxShare });
    }
  }
  return refined;
}

/** Screenshot of the box plus some surrounding context, with the box outlined in red. */
function captureRegion(
  canvas: HTMLCanvasElement,
  rect: DOMRect,
  boxClient: DOMRect,
  toModel: (clientX: number, clientY: number) => [number, number]
): Shot | null {
  if (rect.width <= 0 || rect.height <= 0 || canvas.width <= 0) return null;
  const kx = canvas.width / rect.width;
  const ky = canvas.height / rect.height;
  const padX = Math.max(24, boxClient.width * 0.3);
  const padY = Math.max(24, boxClient.height * 0.3);
  const left = Math.max(rect.left, boxClient.left - padX);
  const top = Math.max(rect.top, boxClient.top - padY);
  const right = Math.min(rect.right, boxClient.right + padX);
  const bottom = Math.min(rect.bottom, boxClient.bottom + padY);
  const sw = Math.round((right - left) * kx);
  const sh = Math.round((bottom - top) * ky);
  if (sw < 2 || sh < 2) return null;

  // Small boxes are enlarged so vision models can read them; large ones are capped.
  const longSide = Math.max(sw, sh);
  const scale = longSide < 640 ? Math.min(3, 640 / longSide) : longSide > 1200 ? 1200 / longSide : 1;
  const out = document.createElement('canvas');
  out.width = Math.max(2, Math.round(sw * scale));
  out.height = Math.max(2, Math.round(sh * scale));
  const ctx = out.getContext('2d');
  if (!ctx) return null;
  // Opaque backdrop: a transparent PNG usually turns black when pasted into a chat box.
  ctx.fillStyle = '#eef0f5';
  ctx.fillRect(0, 0, out.width, out.height);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(canvas, Math.round((left - rect.left) * kx), Math.round((top - rect.top) * ky), sw, sh, 0, 0, out.width, out.height);
  const boxX = (boxClient.left - left) * kx * scale;
  const boxY = (boxClient.top - top) * ky * scale;
  ctx.strokeStyle = RED;
  const lineWidth = Math.max(2, Math.round(out.width / 220));
  ctx.lineWidth = lineWidth;
  ctx.setLineDash([lineWidth * 4, lineWidth * 2.5]);
  ctx.strokeRect(boxX, boxY, boxClient.width * kx * scale, boxClient.height * ky * scale);
  const [mx0, my0] = toModel(left, top);
  const [mx1, my1] = toModel(right, bottom);
  return { canvas: out, boxX, boxY, model: { x: mx0, y: my0, w: Math.max(1e-3, mx1 - mx0), h: Math.max(1e-3, my1 - my0) } };
}

function canvasToBlob(canvas: HTMLCanvasElement): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob((b) => resolve(b), 'image/png'));
}

function poseEntries(params: ParamValues) {
  const out = [];
  for (const { id, defaultValue, min, max, readOnlyPhysics } of PARAM_DEFINITIONS) {
    const value = params[id];
    if (readOnlyPhysics || id === 'ParamBreath' || !Number.isFinite(value)) continue;
    if (Math.abs(value - defaultValue) / Math.max(1e-6, max - min) >= 0.08) {
      out.push({ id, defaultValue, shown: value.toFixed(Math.abs(value) >= 10 ? 1 : 2) });
    }
  }
  return out;
}

function keptHits(note: Note): HitPart[] {
  return note.hits.filter((h) => !note.excluded.includes(h.part.id));
}

/** Where the red pen went, as a bounding box in canvas pixels. */
function penLines(note: Note, zh: boolean): string[] {
  if (!note.strokes.length) return [];
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (const stroke of note.strokes) {
    for (const [x, y] of stroke) {
      x0 = Math.min(x0, Math.round(x));
      x1 = Math.max(x1, Math.round(x));
      y0 = Math.min(y0, Math.round(y));
      y1 = Math.max(y1, Math.round(y));
    }
  }
  return [
    zh
      ? `- 红笔圈出的具体问题点：x ${x0}~${x1}，y ${y0}~${y1}（截图里的红色实线，虚线是框选范围）。`
      : `- Exact spot marked with the red pen: x ${x0}..${x1}, y ${y0}..${y1} (solid red in the screenshot; the dashed line is the boxed region).`,
  ];
}

interface FeedbackBatch {
  manifest: RigManifest;
  characterName: string;
  notes: Note[];
  locale: Locale;
}

function buildFeedbackPrompt({ manifest, characterName, notes, locale }: FeedbackBatch): string {
  const zh = isZh(locale);
  const n = notes.length;
  const lines = zh ? [
    `# Live2D 模型修改意见：${characterName}（共 ${n} 处）`,
    '',
    `我在 LangCore Live2D Studio 的预览里框出了 ${n} 处有问题的地方，请逐处修改，只改框里的部分。`,
    '',
    `- 模型：${manifest.modelName}（\`${manifest.packId}\`），画布 ${manifest.canvasWidth}×${manifest.canvasHeight}，原点在左上角，下面的坐标都是画布像素。`,
    '- 随附一张拼图：每一处的截图里用红框标出了位置，编号和下面一一对应。如果你没有收到图，先找我要，不要凭文字猜。',
    ''
  ] : [
    `# Live2D model feedback: ${characterName} (${n} region${n === 1 ? '' : 's'})`,
    '',
    `I boxed ${n} spot${n === 1 ? '' : 's'} that look wrong in the LangCore Live2D Studio preview. Please fix them one by one and change only what is inside each box.`,
    '',
    `- Model: ${manifest.modelName} (\`${manifest.packId}\`), canvas ${manifest.canvasWidth}×${manifest.canvasHeight}, origin at the top left. All coordinates below are canvas pixels.`,
    '- One contact sheet comes with this text: each crop marks its spot with a red box, numbered like the sections below. If you did not receive the image, ask me for it instead of guessing from the text.',
    ''
  ];

  notes.forEach((note, i) => {
    const { box: { x, y, w, h }, zoom, comment } = note;
    const hits = keptHits(note);
    const pose = poseEntries(note.params);
    const percent = Math.round(zoom * 100);
    lines.push(
      zh ? `## 第 ${i + 1} 处` : `## Region ${i + 1}`,
      zh ? `- 位置：x=${x}，y=${y}，宽=${w}，高=${h}；框选时预览缩放 ${percent}%。`
        : `- Where: x=${x}, y=${y}, width=${w}, height=${h}; preview zoom ${percent}% when boxed.`,
      zh ? '- 涉及部件（从最上层到最下层）：' : '- Parts involved (front to back):',
    );
    for (const { part, boxShare } of hits) {
      const pct = Math.round(boxShare * 100);
      lines.push(zh
        ? `  - \`${part.id}\`（${part.nameZh || part.name}，${part.group}，层级 ${part.zIndex}）：约占红框 ${pct}%`
        : `  - \`${part.id}\` (${part.name}, ${part.group}, z ${part.zIndex}): paints about ${pct}% of the box`);
    }
    if (!hits.length) lines.push(zh ? '  - 没有匹配到部件，以截图红框为准。' : '  - No part matched. Go by the red box in the screenshot.');
    const values = pose.map(p => `\`${p.id}\`=${p.shown}` + (zh ? `（默认 ${p.defaultValue}）` : ` (default ${p.defaultValue})`));
    lines.push(
      zh ? '- 框选时的姿态：' + (values.join('；') || '全部为默认值。')
        : '- Pose when boxed: ' + (values.join('; ') || 'everything at its default.'),
      ...penLines(note, zh),
      (zh ? '- 修改意见：' : '- What to change: ') + comment.trim(),
      '',
    );
  });
  return lines.concat(zh ? [
    '## 要求',
    '1. 只改每一处红框涉及的部件，其他地方不要动。',
    '2. 如果问题的根源在别的部件上（比如被遮住的底层、贴图本身），先告诉我是哪个，再动手。',
    '3. 改完后在同样的姿态、同样的位置逐处重新截图，给我看修改前后的对比。',
    '',
    '说明：部件是按各自贴图在静止位置落进框里的不透明像素算的，没算遮挡，转头等变形之后也会有偏差，以截图为准。'
  ] : [
    '## Rules',
    '1. Change only the parts inside each red box. Leave everything else alone.',
    '2. If the real cause is another part (a hidden lower layer, the texture itself), tell me which one before you touch it.',
    '3. When done, take new screenshots at the same pose and position for every region and show me before and after.',
    '',
    'Note: parts are matched by the opaque texture pixels that fall inside the box at rest. Occlusion is ignored and they drift once the head turns, so the screenshot wins.'
  ]).join('\n');
}

// ---------------------------------------------------------------------------
// Contact sheet: every crop with its number, note and parts drawn into one image,
// so a single pasted picture still carries the whole batch.
// ---------------------------------------------------------------------------

const SHEET_FONT = '"Microsoft YaHei", "PingFang SC", "Noto Sans CJK SC", "Hiragino Sans", "Malgun Gothic", system-ui, sans-serif';
const CJK = '\\u2E80-\\u9FFF\\uF900-\\uFAFF\\uFF00-\\uFFEF\\u3000-\\u303F\\uAC00-\\uD7AF';
const TOKEN_RE = new RegExp(`[${CJK}]|\\s+|[^\\s${CJK}]+`, 'g');

function wrapText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const lines: string[] = [];
  for (const paragraph of text.split('\n')) {
    const tokens = paragraph.match(TOKEN_RE) ?? [];
    let line = '';
    for (const token of tokens) {
      if (ctx.measureText(line + token).width <= maxWidth) {
        line += token;
        continue;
      }
      if (line.trim()) lines.push(line.trimEnd());
      line = '';
      const rest = token.trimStart();
      if (ctx.measureText(rest).width <= maxWidth) {
        line = rest;
        continue;
      }
      // Bound each measurement to the current line, even for a pasted URL or long parameter list.
      for (const ch of rest) {
        if (line && ctx.measureText(line + ch).width > maxWidth) {
          lines.push(line);
          line = '';
        }
        line += ch;
      }
    }
    lines.push(line.trimEnd());
  }
  return lines;
}

interface SheetBlock {
  font: string;
  color: string;
  size: number;
  lineHeight: number;
  lines: string[];
  gapAfter: number;
}

function buildContactSheet(input: FeedbackBatch): HTMLCanvasElement | null {
  const { manifest, characterName, notes, locale } = input;
  const zh = isZh(locale);
  const WIDTH = 1200;
  const PAD = 36;
  const CROP = 440;
  const GAP = 28;
  const textX = PAD + CROP + 28;
  const textW = WIDTH - PAD - textX;

  const scratch = document.createElement('canvas').getContext('2d');
  if (!scratch) return null;
  const block = (weight: number, size: number, color: string, lineHeight: number, text: string, width: number, gapAfter: number): SheetBlock => {
    const font = `${weight} ${size}px ${SHEET_FONT}`;
    scratch.font = font;
    return { font, size, color, lineHeight, lines: wrapText(scratch, text, width), gapAfter };
  };
  const blockHeight = (blocks: SheetBlock[]) =>
    blocks.reduce((sum, b) => sum + b.lines.length * b.lineHeight + b.gapAfter, 0);

  const n = notes.length;
  const header: SheetBlock[] = [
    block(
      700, 30,
      '#111827',
      42,
      zh ? `Live2D 模型修改意见：${characterName}（共 ${n} 处）` : `Live2D model feedback: ${characterName} (${n} region${n === 1 ? '' : 's'})`,
      WIDTH - PAD * 2,
      6
    ),
    block(
      400, 17,
      '#4b5563',
      26,
      zh
        ? `模型 ${manifest.modelName}（${manifest.packId}）· 画布 ${manifest.canvasWidth}×${manifest.canvasHeight}，坐标为画布像素，原点左上 · 只改红框里的地方，改完同姿态截图对比`
        : `Model ${manifest.modelName} (${manifest.packId}) · canvas ${manifest.canvasWidth}×${manifest.canvasHeight}, canvas pixels, origin top left · change only what is inside the red boxes, then show before and after at the same pose`,
      WIDTH - PAD * 2,
      18
    ),
  ];

  const rows = notes.map((note, i) => {
    const hits = keptHits(note);
    const pose = poseEntries(note.params);
    const b = note.box;
    const blocks: SheetBlock[] = [
      block(
        700, 22,
        '#c81e1e',
        32,
        zh
          ? `第 ${i + 1} 处 · x=${b.x} y=${b.y} 宽=${b.w} 高=${b.h}`
          : `Region ${i + 1} · x=${b.x} y=${b.y} w=${b.w} h=${b.h}`,
        textW,
        8
      ),
      block(400, 25, '#111827', 37, note.comment.trim(), textW, 14),
      ...(note.strokes.length
        ? [
            block(
              400, 16,
              '#c81e1e',
              24,
              zh ? '红色实线圈出的是具体问题点，虚线是框选范围' : 'Solid red marks the exact spot; the dashed line is the boxed region',
              textW,
              6
            ),
          ]
        : []),
      block(
        400, 16,
        '#4b5563',
        24,
        `${zh ? '部件' : 'Parts'}: ${hits.length ? hits.map((h) => h.part.id).join(', ') : zh ? '未匹配，以红框为准' : 'none matched, go by the red box'}`,
        textW,
        6
      ),
      block(
        400, 16,
        '#4b5563',
        24,
        `${zh ? '姿态' : 'Pose'}: ${pose.length ? pose.map((p) => `${p.id}=${p.shown}`).join(', ') : zh ? '默认' : 'default'} · ${zh ? '缩放' : 'zoom'} ${Math.round(note.zoom * 100)}%`,
        textW,
        0
      ),
    ];
    const shot = note.shot;
    const scale = shot ? Math.min(CROP / shot.canvas.width, CROP / shot.canvas.height) : 0;
    const cropW = shot ? Math.round(shot.canvas.width * scale) : CROP;
    const cropH = shot ? Math.round(shot.canvas.height * scale) : 120;
    return { note, blocks, scale, cropW, cropH, height: Math.max(cropH, blockHeight(blocks)) };
  });

  const headerH = blockHeight(header);
  const totalH = PAD + headerH + rows.reduce((sum, r) => sum + r.height + GAP, 0) + PAD - GAP;
  const sheet = document.createElement('canvas');
  sheet.width = WIDTH;
  sheet.height = Math.ceil(totalH);
  const ctx = sheet.getContext('2d');
  if (!ctx) return null;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, sheet.width, sheet.height);
  ctx.textBaseline = 'top';

  const drawBlocks = (blocks: SheetBlock[], x: number, startY: number): number => {
    let y = startY;
    for (const b of blocks) {
      ctx.font = b.font;
      ctx.fillStyle = b.color;
      for (const line of b.lines) {
        ctx.fillText(line, x, y + (b.lineHeight - b.size) / 2);
        y += b.lineHeight;
      }
      y += b.gapAfter;
    }
    return y;
  };

  let y = drawBlocks(header, PAD, PAD);
  rows.forEach((row, i) => {
    ctx.fillStyle = '#eef0f5';
    ctx.fillRect(PAD, y, CROP, row.cropH);
    const shot = row.note.shot;
    const cropX = PAD + (CROP - row.cropW) / 2;
    if (shot) {
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(shot.canvas, cropX, y, row.cropW, row.cropH);
      if (row.note.strokes.length) {
        const area = shot.model;
        ctx.save();
        ctx.beginPath();
        ctx.rect(cropX, y, row.cropW, row.cropH);
        ctx.clip();
        ctx.strokeStyle = RED;
        ctx.lineWidth = 4;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        for (const pts of row.note.strokes) {
          ctx.beginPath();
          pts.forEach((pt, pi) => {
            const px = cropX + ((pt[0] - area.x) / area.w) * row.cropW;
            const py = y + ((pt[1] - area.y) / area.h) * row.cropH;
            if (pi === 0) ctx.moveTo(px, py);
            else ctx.lineTo(px, py);
          });
          ctx.stroke();
        }
        ctx.restore();
      }
    }
    // Number badge on the corner of the red box.
    const badge = 34;
    const bx = Math.max(PAD, Math.min(PAD + CROP - badge, cropX + (shot ? shot.boxX * row.scale : 0) - 2));
    const by = Math.max(y, Math.min(y + row.cropH - badge, y + (shot ? shot.boxY * row.scale : 0) - 2));
    ctx.fillStyle = RED;
    ctx.fillRect(bx, by, badge, badge);
    ctx.fillStyle = '#ffffff';
    ctx.font = `700 22px ${SHEET_FONT}`;
    const label = String(i + 1);
    ctx.fillText(label, bx + (badge - ctx.measureText(label).width) / 2, by + 6);

    drawBlocks(row.blocks, textX, y);
    y += row.height + GAP;
    if (i < rows.length - 1) {
      ctx.fillStyle = '#e5e7eb';
      ctx.fillRect(PAD, y - GAP / 2, WIDTH - PAD * 2, 1);
    }
  });
  return sheet;
}

export const RegionFeedback: React.FC<RegionFeedbackProps> = ({
  active,
  mobile,
  onClose,
  canvasRef,
  manifest,
  view,
  getParams,
  characterName,
  locale,
  onToast,
  onCountChange,
}) => {
  const copy = REGION_FEEDBACK_COPY[locale] ?? REGION_FEEDBACK_COPY.en;
  const overlayRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<{ startX: number; startY: number; pointerId: number } | null>(null);
  const nextIdRef = useRef(1);
  const [dragBox, setDragBox] = useState<{ l: number; t: number; r: number; b: number } | null>(null);
  const [notes, setNotes] = useState<Note[]>([]);
  const [removedNotes, setRemovedNotes] = useState<Note[]>([]);
  const panelRef = useRef<HTMLElement>(null);
  const [activeId, setActiveId] = useState<number | null>(null);
  const { t } = useI18n();
  const [manualText, setManualText] = useState('');
  const [justCopied, setJustCopied] = useState<'all' | null>(null);
  const [hoverId, setHoverId] = useState<number | null>(null);
  const [tool, setTool] = useState<'box' | 'pen'>('box');
  const [liveStroke, setLiveStroke] = useState<{ noteId: number; first: [number, number] } | null>(null);
  const stagePen = useRef<SVGPolylineElement>(null);
  const cropPen = useRef<SVGPolylineElement>(null);
  const strokeRef = useRef<{
    pointerId: number;
    noteId: number;
    toModel: (clientX: number, clientY: number) => [number, number];
    points: Stroke;
    lastX: number;
    lastY: number;
  } | null>(null);
  const activeNote = notes.find((note) => note.id === activeId) ?? null;

  // The pen needs a region to draw on.
  useEffect(() => {
    if (!active || notes.length === 0) setTool('box');
  }, [active, notes.length]);
  const [, bumpLayout] = useState(0);

  useEffect(() => {
    onCountChange?.(notes.length);
  }, [notes.length, onCountChange]);

  useEffect(() => {
    if (activeId == null) return;
    document.getElementById(`region-note-${activeId}`)?.scrollIntoView({ block: 'nearest' });
  }, [activeId]);

  const clearAll = useCallback(() => {
    dragRef.current = null;
    setDragBox(null);
    setNotes([]);
    setActiveId(null);
    setJustCopied(null);
  }, []);

  // A new character invalidates every box (different canvas, different parts).
  useEffect(() => {
    setRemovedNotes([]);
    clearAll();
  }, [manifest?.packId, clearAll]);

  useEffect(() => {
    if (!active) {
      setManualText('');
      dragRef.current = null;
      setDragBox(null);
      return;
    }
    const onResize = () => bumpLayout((n) => n + 1);
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.isComposing || document.querySelector('dialog[open]')) return;
      e.stopPropagation();
      e.preventDefault();
      onClose();
    };
    window.addEventListener('resize', onResize);
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('resize', onResize);
      window.removeEventListener('keydown', onKey, true);
    };
  }, [active, onClose]);

  useEffect(() => {
    if (!active || !mobile) return;
    const viewport = window.visualViewport;
    const panel = panelRef.current;
    if (!viewport || !panel) return;
    const adjust = () => {
      // When a soft keyboard covers the bottom, keep the editor inside the visible viewport.
      const keyboard = Math.max(0, innerHeight - viewport.offsetTop - viewport.height);
      panel.style.setProperty('--keyboard-offset', keyboard + 'px');
      panel.style.setProperty('--visible-height', viewport.height + 'px');
      if (keyboard > 60 && document.activeElement instanceof HTMLTextAreaElement) {
        document.activeElement.scrollIntoView({ block: 'nearest' });
      }
    };
    adjust();
    viewport.addEventListener('resize', adjust);
    viewport.addEventListener('scroll', adjust);
    return () => {
      viewport.removeEventListener('resize', adjust);
      viewport.removeEventListener('scroll', adjust);
    };
  }, [active, mobile]);

  const patchNote = useCallback((id: number, patch: Partial<Note>) => {
    setNotes((prev) => prev.map((note) => (note.id === id ? { ...note, ...patch } : note)));
  }, []);

  /** Start a red-pen stroke on `note`; points are kept inside the area its screenshot covers. */
  const beginStroke = (
    e: React.PointerEvent<HTMLElement>,
    note: Note,
    toModel: (clientX: number, clientY: number) => [number, number]
  ) => {
    e.preventDefault();
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    const area = note.shot?.model ?? note.box;
    const clamped = (cx: number, cy: number): [number, number] => {
      const [x, y] = toModel(cx, cy);
      return [
        Math.max(area.x, Math.min(area.x + area.w, x)),
        Math.max(area.y, Math.min(area.y + area.h, y)),
      ];
    };
    const first = clamped(e.clientX, e.clientY);
    strokeRef.current = {
      pointerId: e.pointerId,
      noteId: note.id,
      toModel: clamped,
      points: [first],
      lastX: e.clientX,
      lastY: e.clientY,
    };
    setLiveStroke({ noteId: note.id, first });
  };

  const moveStroke = (e: React.PointerEvent<HTMLElement>): boolean => {
    const stroke = strokeRef.current;
    if (!stroke || stroke.pointerId !== e.pointerId) return false;
    if (Math.hypot(e.clientX - stroke.lastX, e.clientY - stroke.lastY) < 1.5) return true;
    const point = stroke.toModel(e.clientX, e.clientY);
    stroke.points.push(point);
    // Both SVGs use the same model coordinates. Commit the complete stroke only on pointer-up.
    for (const line of [stagePen.current, cropPen.current]) {
      if (!line?.ownerSVGElement) continue;
      const next = line.ownerSVGElement.createSVGPoint();
      [next.x, next.y] = point;
      line.points.appendItem(next);
    }
    stroke.lastX = e.clientX;
    stroke.lastY = e.clientY;
    return true;
  };

  const endStroke = (e: React.PointerEvent<HTMLElement>): boolean => {
    const stroke = strokeRef.current;
    if (!stroke || stroke.pointerId !== e.pointerId) return false;
    strokeRef.current = null;
    setLiveStroke(null);
    // A plain click leaves a dot.
    const points: Stroke =
      stroke.points.length === 1
        ? [stroke.points[0], [stroke.points[0][0] + 0.01, stroke.points[0][1]]]
        : stroke.points;
    setNotes((prev) =>
      prev.map((note) => (note.id === stroke.noteId ? { ...note, strokes: [...note.strokes, points] } : note))
    );
    return true;
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || !manifest) return;
    if (tool === 'pen') {
      const rect = canvasRef.current?.getBoundingClientRect();
      if (activeNote && rect) {
        beginStroke(e, activeNote, projection(manifest, rect, view).toModel);
      }
      return;
    }
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = { startX: e.clientX, startY: e.clientY, pointerId: e.pointerId };
    setJustCopied(null);
    setDragBox({ l: e.clientX, t: e.clientY, r: e.clientX, b: e.clientY });
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (moveStroke(e)) return;
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    setDragBox({
      l: Math.min(drag.startX, e.clientX),
      t: Math.min(drag.startY, e.clientY),
      r: Math.max(drag.startX, e.clientX),
      b: Math.max(drag.startY, e.clientY),
    });
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (endStroke(e)) return;
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    dragRef.current = null;
    setDragBox(null);
    const canvas = canvasRef.current;
    const rect = canvas?.getBoundingClientRect();
    if (!manifest || !canvas || !rect) return;
    const transform = projection(manifest, rect, view);
    const l = Math.min(drag.startX, e.clientX);
    const t = Math.min(drag.startY, e.clientY);
    const r = Math.max(drag.startX, e.clientX);
    const b = Math.max(drag.startY, e.clientY);

    if (r - l < MIN_BOX_PX || b - t < MIN_BOX_PX) {
      // A plain click selects the box under the pointer, newest first.
      for (let i = notes.length - 1; i >= 0; i--) {
        const c = transform.box(notes[i].box);
        if (e.clientX >= c.left && e.clientX <= c.right && e.clientY >= c.top && e.clientY <= c.bottom) {
          setActiveId(notes[i].id);
          break;
        }
      }
      return;
    }

    const [x0, y0] = transform.toModel(l, t);
    const [x1, y1] = transform.toModel(r, b);
    const box: ModelRect = {
      x: Math.round(x0),
      y: Math.round(y0),
      w: Math.max(1, Math.round(x1 - x0)),
      h: Math.max(1, Math.round(y1 - y0)),
    };
    // The frame under the box is still in the drawing buffer, so the crop is taken right away
    // and stays with the note even after the view moves on to the next spot.
    const shot = captureRegion(canvas, rect, new DOMRect(l, t, r - l, b - t), transform.toModel);
    const id = nextIdRef.current++;
    const note: Note = {
      id,
      box,
      comment: '',
      excluded: [],
      strokes: [],
      hits: findHitParts(manifest, box),
      shot,
      params: { ...getParams() },
      zoom: view.zoom,
    };
    setRemovedNotes([]);
    setNotes((prev) => [...prev, note]);
    setActiveId(id);
    void measureHitParts(note.hits, box).then((hits) => patchNote(id, { hits }));
  };

  const removeNote = (id: number) => {
    setRemovedNotes(notes.filter((note) => note.id === id));
    const rest = notes.filter((note) => note.id !== id);
    setNotes((prev) => prev.filter((note) => note.id !== id));
    if (activeId === id) setActiveId(rest.length ? rest[rest.length - 1].id : null);
  };

  const flashCopied = (kind: 'all') => {
    setJustCopied(kind);
    window.setTimeout(() => setJustCopied((cur) => (cur === kind ? null : cur)), 1600);
  };

  /** Every note needs a comment before the batch goes out. */
  const ensureComplete = (): boolean => {
    const missing = notes.findIndex((note) => !note.comment.trim());
    if (missing < 0) return true;
    const noteId = notes[missing].id;
    requestAnimationFrame(() => {
      const field = document.getElementById(`region-note-${noteId}`)?.querySelector('textarea');
      field?.focus({ preventScroll: true });
      field?.scrollIntoView({ block: 'center' });
    });
    setActiveId(notes[missing].id);
    onToast(copy.needComment(missing + 1));
    return false;
  };

  const handleCopyAll = async () => {
    if (!manifest || notes.length === 0 || !ensureComplete()) return;
    const text = buildFeedbackPrompt({ manifest, characterName, notes, locale });
    const sheet = buildContactSheet({ manifest, characterName, notes, locale });
    const blob = sheet ? await canvasToBlob(sheet) : null;
    if (blob && typeof ClipboardItem !== 'undefined' && navigator.clipboard?.write) {
      try {
        await navigator.clipboard.write([
          new ClipboardItem({
            'text/plain': new Blob([text], { type: 'text/plain' }),
            'image/png': blob,
          }),
        ]);
        onToast(copy.copied(notes.length));
        flashCopied('all');
        return;
      } catch {
        // Fall through to text only.
      }
    }
    const ok = await copyTextToClipboard(text);
    if (ok) {
      onToast(copy.copiedTextOnly);
      flashCopied('all');
    } else {
      setManualText(text);
    }
  };

  const handleDownload = async () => {
    if (!manifest || notes.length === 0 || !ensureComplete()) return;
    const sheet = buildContactSheet({ manifest, characterName, notes, locale });
    const blob = sheet ? await canvasToBlob(sheet) : null;
    if (!blob) {
      onToast(copy.failed);
      return;
    }
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${manifest.packId}-feedback-${notes.length}.png`;
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 2000);
  };

  if (!active) return null;

  const side = SIDEBAR_COPY[locale] ?? SIDEBAR_COPY.en;
  const canvasRect = canvasRef.current?.getBoundingClientRect() ?? null;
  const overlayRect = overlayRef.current?.getBoundingClientRect();
  const offX = overlayRect?.left ?? 0;
  const offY = overlayRect?.top ?? 0;
  // The sidebar lists every region; the stage only draws the one being edited or pointed at.
  const stage = manifest && canvasRect ? projection(manifest, canvasRect, view) : null;
  const placed = stage ? notes.flatMap((note, index) => note.id === activeId || note.id === hoverId
    ? [{ note, index, rect: stage.box(note.box) }] : []) : [];
  const marks = (note: Note, pen: typeof stagePen, width: number) => (
    <g fill="none" stroke={RED} strokeWidth={width} strokeLinecap="round" strokeLinejoin="round">
      {note.strokes.map((pts, i) => (
        <polyline key={i} points={pts.join(' ')} vectorEffect="non-scaling-stroke" />
      ))}
      {liveStroke?.noteId === note.id && (
        <polyline ref={pen} points={liveStroke.first.join(',')} vectorEffect="non-scaling-stroke" />
      )}
    </g>
  );

  const stop = (e: React.SyntheticEvent) => e.stopPropagation();
  const softButton: React.CSSProperties = {
    background: 'var(--md-sys-color-surface-container-high)',
    color: 'var(--md-sys-color-on-surface)',
  };
  const dashedBox: React.CSSProperties = {
    border: `2px dashed ${RED}`,
    borderRadius: 4,
    boxShadow: '0 0 0 1px rgba(255,255,255,0.7)',
  };
  const badge = (n: number) => (
    <span
      className="shrink-0 min-w-[18px] h-[18px] px-1 flex items-center justify-center text-[11px] font-bold font-mono-num"
      style={{ background: RED, color: '#fff', borderRadius: 4 }}
    >
      {n}
    </span>
  );

  return (
    <>
      <div
        data-feedback-canvas
        ref={overlayRef}
        className="absolute inset-0 z-[15] touch-none select-none"
        style={{ cursor: 'crosshair' }}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={() => {
          dragRef.current = null;
          strokeRef.current = null;
          setDragBox(null);
          setLiveStroke(null);
        }}
        onMouseDown={stop}
        onMouseMove={stop}
        onDoubleClick={stop}
        onTouchStart={stop}
        onTouchMove={stop}
      >
        {placed.map(({ note, index, rect }) => (
          <div
            key={note.id}
            className="absolute pointer-events-none"
            style={{
              ...dashedBox,
              left: rect.left - offX,
              top: rect.top - offY,
              width: rect.width,
              height: rect.height,
              background: note.id === activeId ? 'rgba(255, 45, 45, 0.06)' : 'transparent',
            }}
          >
            <span className="absolute -left-0.5 -top-0.5">{badge(index + 1)}</span>
          </div>
        ))}

        {dragBox && (
          <div
            className="absolute pointer-events-none"
            style={{
              ...dashedBox,
              left: dragBox.l - offX,
              top: dragBox.t - offY,
              width: dragBox.r - dragBox.l,
              height: dragBox.b - dragBox.t,
              background: 'rgba(255, 45, 45, 0.06)',
            }}
          />
        )}

        {stage && (
          <svg className="absolute inset-0 w-full h-full pointer-events-none">
            <g transform={stage.transform(offX, offY)}>
              {placed.map(({ note }) => <g key={note.id}>{marks(note, stagePen, 3)}</g>)}
            </g>
          </svg>
        )}

        {tool === 'pen' && activeNote && !liveStroke && (
          <div
            className="absolute left-1/2 -translate-x-1/2 top-20 px-3 h-8 rounded-full hig-material flex items-center gap-1.5 text-[12px] font-medium pointer-events-none whitespace-nowrap"
            style={{ color: 'var(--md-sys-color-on-surface)' }}
          >
            <Pencil className="w-3.5 h-3.5" style={{ color: RED }} />
            <span>{side.penHint(notes.indexOf(activeNote) + 1)}</span>
          </div>
        )}
      </div>

      {createPortal(
        <aside
          ref={panelRef}
          role="dialog"
          aria-label={copy.title(notes.length)}
          className="studio-feedback fixed z-[60] rounded-[18px] flex flex-col overflow-hidden"
          style={{
            left: 12,
            top: 76,
            bottom: 16,
            width: Math.min(PANEL_WIDTH, window.innerWidth - 24),
            background: 'var(--md-sys-color-surface)',
            color: 'var(--md-sys-color-on-surface)',
            border: '1px solid var(--md-sys-color-outline-variant)',
            boxShadow: '0 12px 40px rgba(10, 15, 28, 0.22)',
          }}
          onMouseDown={stop}
          onMouseMove={stop}
          onWheel={stop}
        >
          <div
            className="px-3 py-2.5 border-b flex items-center justify-between gap-2"
            style={{ borderColor: 'var(--hig-separator)' }}
          >
            <div className="min-w-0 flex items-center gap-1.5">
              <SquareDashedMousePointer className="w-4 h-4 shrink-0 text-[var(--md-sys-color-primary)]" />
              <h2 className="text-[13px] font-semibold leading-tight truncate">{copy.title(notes.length)}</h2>
            </div>
            <div className="flex items-center gap-1 shrink-0">
              {removedNotes.length > 0 && (
                <button type="button" aria-label={t.undo} data-tooltip={t.undo} style={softButton}
                  className="md3-interactive grid size-8 place-items-center rounded-full cursor-pointer"
                  onClick={() => {
                    setNotes((prev) => [...prev, ...removedNotes].sort((a, b) => a.id - b.id));
                    setActiveId(removedNotes[0].id);
                    setRemovedNotes([]);
                  }}>
                  <Undo2 size={15} />
                </button>
              )}
              {notes.length > 0 && (
                <button
                  type="button"
                  onClick={() => { setRemovedNotes(notes); clearAll(); }}
                  className="md3-interactive px-2 h-7 rounded-full text-[11px] font-medium flex items-center gap-1 cursor-pointer"
                  style={softButton}
                >
                  <Trash2 className="w-3 h-3" />
                  <span>{copy.clear}</span>
                </button>
              )}
              <button
                type="button"
                onClick={onClose}
                aria-label={copy.close}
                data-tooltip={copy.close}
                className="md3-interactive w-7 h-7 rounded-full flex items-center justify-center cursor-pointer"
                style={softButton}
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          <div className="px-2.5 pt-2.5">
            <div className="flex p-0.5 rounded-full" style={softButton}>
              {(['box', 'pen'] as const).map((id) => {
                const on = tool === id;
                return (
                  <button
                    key={id}
                    type="button"
                    aria-pressed={on}
                    onClick={() => {
                      if (id === 'pen' && !activeNote) {
                        onToast(side.penNeedBox);
                        return;
                      }
                      setTool(id);
                    }}
                    className="md3-interactive flex-1 h-7 rounded-full text-[12px] font-medium flex items-center justify-center gap-1.5 cursor-pointer"
                    style={
                      on
                        ? id === 'pen'
                          ? { background: RED, color: '#fff' }
                          : { background: 'var(--md-sys-color-primary)', color: 'var(--md-sys-color-on-primary)' }
                        : { color: 'var(--md-sys-color-on-surface-variant)' }
                    }
                  >
                    {id === 'box' ? (
                      <SquareDashedMousePointer className="w-3.5 h-3.5" />
                    ) : (
                      <Pencil className="w-3.5 h-3.5" />
                    )}
                    <span>{id === 'box' ? side.toolBox : side.toolPen}</span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="feedback-notes flex-1 overflow-y-auto overscroll-contain studio-scroll p-2.5 flex flex-col gap-2">
            {notes.length === 0 && (
              <div
                className="rounded-[12px] px-3 py-6 text-center text-[12px] leading-relaxed"
                style={{
                  border: `1.5px dashed ${RED}`,
                  color: 'var(--md-sys-color-on-surface-variant)',
                }}
              >
                {side.empty}
              </div>
            )}

            {notes.map((note, i) => {
              const isActive = note.id === activeId;
              return (
                <div
                  key={note.id}
                  id={`region-note-${note.id}`}
                  onMouseEnter={() => setHoverId(note.id)}
                  onMouseLeave={() => setHoverId((cur) => (cur === note.id ? null : cur))}
                  className="shrink-0 rounded-[12px] p-2 flex flex-col gap-2"
                  style={{
                    border: isActive ? `1.5px dashed ${RED}` : '1px solid var(--md-sys-color-outline-variant)',
                    background: isActive ? 'var(--md-sys-color-surface-container)' : 'transparent',
                  }}
                >
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => setActiveId(note.id)}
                      aria-pressed={isActive}
                      className="flex-1 min-w-0 flex items-center gap-1.5 text-left cursor-pointer"
                    >
                      {badge(i + 1)}
                      {!isActive && note.shot && <Preview shot={note.shot} small />}
                      <span className="min-w-0 flex flex-col">
                        {!isActive && (
                          <span
                            className="truncate text-[11.5px]"
                            style={{
                              color: note.comment.trim()
                                ? 'var(--md-sys-color-on-surface)'
                                : 'var(--md-sys-color-on-surface-variant)',
                            }}
                          >
                            {note.comment.trim() || copy.emptyRow}
                          </span>
                        )}
                        <span className="truncate text-[10.5px] font-mono-num text-[var(--md-sys-color-on-surface-variant)]">
                          {copy.region(note.box)}
                        </span>
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={() => removeNote(note.id)}
                      aria-label={copy.remove}
                      data-tooltip={copy.remove}
                      className="md3-interactive shrink-0 w-6 h-6 rounded-full flex items-center justify-center cursor-pointer"
                      style={softButton}
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </div>

                  {isActive && (
                    <>
                      {note.shot && (() => {
                        const shot = note.shot;
                        const area = shot.model;
                        const availW = Math.min(PANEL_WIDTH, window.innerWidth - 24) - 44;
                        const k = Math.min(availW / shot.canvas.width, 240 / shot.canvas.height);
                        return (
                          <div className="flex flex-col gap-1.5">
                            <div
                              className="relative mx-auto rounded-[10px] overflow-hidden touch-none select-none"
                              style={{
                                width: Math.round(shot.canvas.width * k),
                                height: Math.round(shot.canvas.height * k),
                                cursor: 'crosshair',
                                background: '#eef0f5',
                                border: '1px solid var(--md-sys-color-outline-variant)',
                              }}
                              onPointerDown={(e) => {
                                if (e.button !== 0) return;
                                const el = e.currentTarget;
                                beginStroke(e, note, (cx, cy) => {
                                  const r = el.getBoundingClientRect();
                                  return [
                                    area.x + ((cx - r.left) / r.width) * area.w,
                                    area.y + ((cy - r.top) / r.height) * area.h,
                                  ];
                                });
                              }}
                              onPointerMove={moveStroke}
                              onPointerUp={endStroke}
                              onPointerCancel={endStroke}
                            >
                              <Preview shot={shot} />
                              <svg
                                className="absolute inset-0 w-full h-full pointer-events-none"
                                viewBox={`${area.x} ${area.y} ${area.w} ${area.h}`}
                                preserveAspectRatio="none"
                              >
                                {marks(note, cropPen, 2.5)}
                              </svg>
                            </div>
                            <div className="flex items-center gap-1.5">
                              <Pencil className="w-3 h-3 shrink-0" style={{ color: RED }} />
                              <span className="flex-1 min-w-0 text-[10.5px] leading-snug text-[var(--md-sys-color-on-surface-variant)]">
                                {side.penTip}
                              </span>
                              <button
                                type="button"
                                disabled={note.strokes.length === 0}
                                onClick={() => patchNote(note.id, { strokes: note.strokes.slice(0, -1) })}
                                data-tooltip={side.undoStroke}
                                aria-label={side.undoStroke}
                                className="md3-interactive shrink-0 w-6 h-6 rounded-full flex items-center justify-center cursor-pointer disabled:opacity-35 disabled:cursor-default"
                                style={softButton}
                              >
                                <Undo2 className="w-3 h-3" />
                              </button>
                              <button
                                type="button"
                                disabled={note.strokes.length === 0}
                                onClick={() => patchNote(note.id, { strokes: [] })}
                                data-tooltip={side.clearStrokes}
                                aria-label={side.clearStrokes}
                                className="md3-interactive shrink-0 w-6 h-6 rounded-full flex items-center justify-center cursor-pointer disabled:opacity-35 disabled:cursor-default"
                                style={softButton}
                              >
                                <Eraser className="w-3 h-3" />
                              </button>
                            </div>
                          </div>
                        );
                      })()}

                      <textarea
                        autoFocus={!mobile}
                        aria-label={copy.placeholder}
                        value={note.comment}
                        onChange={(e) => patchNote(note.id, { comment: e.target.value })}
                        onKeyDown={(e) => {
                          e.stopPropagation();
                          if (!e.nativeEvent.isComposing && e.key === 'Enter' && (e.ctrlKey || e.metaKey)) void handleCopyAll();
                        }}
                        placeholder={copy.placeholder}
                        rows={mobile ? 3 : 4}
                        className="w-full shrink-0 resize-y rounded-[10px] px-2.5 py-2 text-base lg:text-[13px] leading-relaxed focus-visible:outline-2 select-text"
                        style={{
                          background: 'var(--md-sys-color-surface)',
                          color: 'var(--md-sys-color-on-surface)',
                          border: '1px solid var(--md-sys-color-outline-variant)',
                        }}
                      />

                      <div>
                        <p className="text-[10.5px] mb-1 text-[var(--md-sys-color-on-surface-variant)]">{copy.parts}</p>
                        {note.hits.length === 0 ? (
                          <p className="text-[11.5px]">{copy.noParts}</p>
                        ) : (
                          <div className="flex flex-wrap gap-1">
                            {note.hits.map((h) => {
                              const off = note.excluded.includes(h.part.id);
                              return (
                                <button
                                  key={h.part.id}
                                  type="button"
                                  aria-pressed={!off}
                                  data-tooltip={`${h.part.id} · ${Math.round(h.boxShare * 100)}%`}
                                  onClick={() =>
                                    patchNote(note.id, {
                                      excluded: off
                                        ? note.excluded.filter((id) => id !== h.part.id)
                                        : [...note.excluded, h.part.id],
                                    })
                                  }
                                  className="md3-interactive px-2 h-6 rounded-full text-[11px] cursor-pointer"
                                  style={{
                                    background: off
                                      ? 'transparent'
                                      : 'var(--md-sys-color-secondary-container, var(--md-sys-color-surface-container-high))',
                                    color: off
                                      ? 'var(--md-sys-color-on-surface-variant)'
                                      : 'var(--md-sys-color-on-surface)',
                                    border: '1px solid var(--md-sys-color-outline-variant)',
                                    textDecoration: off ? 'line-through' : 'none',
                                    opacity: off ? 0.6 : 1,
                                  }}
                                >
                                  {isZh(locale) ? h.part.nameZh || h.part.id : h.part.id}
                                </button>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    </>
                  )}
                </div>
              );
            })}
          </div>

          <div
            className="px-3 py-2.5 border-t flex flex-col gap-1.5"
            style={{ borderColor: 'var(--hig-separator)' }}
          >
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={notes.length === 0}
                onClick={() => void handleCopyAll()}
                className="md3-interactive flex-1 min-w-0 px-3 h-9 rounded-full text-[12.5px] font-semibold flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-40 disabled:cursor-default"
                style={{ background: 'var(--md-sys-color-primary)', color: 'var(--md-sys-color-on-primary)' }}
              >
                {justCopied === 'all' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                <span className="truncate">{copy.copyAll(notes.length)}</span>
              </button>
              <button
                type="button"
                disabled={notes.length === 0}
                onClick={() => void handleDownload()}
                data-tooltip={copy.download}
                className="md3-interactive shrink-0 px-3 h-9 rounded-full text-[12px] font-medium flex items-center gap-1.5 cursor-pointer disabled:opacity-40 disabled:cursor-default"
                style={softButton}
              >
                <Download className="w-3.5 h-3.5" />
                <span>{side.save}</span>
              </button>
            </div>
            <p className="text-[11px] leading-snug text-[var(--md-sys-color-on-surface-variant)]">{copy.pasteTip}</p>
          </div>
        </aside>,
        document.body
      )}
      {manualText && (
        <PromptDialog titleId="feedback-manual-title" wide onClose={() => setManualText('')}>
          <h2 id="feedback-manual-title" className="font-semibold">{t.manualPrompt}</h2>
          <label className="text-sm">
            {t.manualCopyText}
            <textarea readOnly rows={6} value={manualText}
              onClick={selectCopyField} onFocus={selectCopyField}
              className="mt-2 w-full rounded-xl p-3 text-base lg:text-sm bg-[var(--md-sys-color-surface-container-high)]" />
          </label>
          <div className="flex justify-end gap-2">
            <button type="button" className="min-h-11 rounded-full px-4 cursor-pointer"
              onClick={() => setManualText('')}>{copy.close}</button>
            <button type="button" className="min-h-11 rounded-full px-4 bg-[var(--md-sys-color-primary)] text-[var(--md-sys-color-on-primary)] cursor-pointer"
              onClick={() => void handleDownload()}>{copy.download}</button>
          </div>
        </PromptDialog>
      )}
    </>
  );
};
