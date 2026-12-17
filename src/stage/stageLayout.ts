import { slotOffsets } from './castCore.ts';

export interface StageRigPartLike {
  readonly visible?: boolean;
  readonly opacity?: number;
  readonly bounds?: {
    readonly x: number;
    readonly y: number;
    readonly w: number;
    readonly h: number;
  };
}

export interface StageRigLike {
  readonly canvasWidth: number;
  readonly canvasHeight: number;
  readonly parts?: readonly StageRigPartLike[];
}

export interface VisibleRigBounds {
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
  readonly widthRatio: number;
  readonly heightRatio: number;
  readonly centerX: number;
  readonly centerY: number;
}

/**
 * Computes normalized bounding metrics across all visible parts (`visible !== false` and `opacity > 0`).
 * Returns `null` when `parts` is absent, empty, or contains no visible parts with valid bounds.
 */
export function computeVisibleRigBounds(rig?: StageRigLike | null): VisibleRigBounds | null {
  if (!rig || !Array.isArray(rig.parts) || rig.parts.length === 0) return null;
  const cw = rig.canvasWidth;
  const ch = rig.canvasHeight;
  if (!Number.isFinite(cw) || cw <= 0 || !Number.isFinite(ch) || ch <= 0) return null;

  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;

  for (let i = 0; i < rig.parts.length; i++) {
    const part = rig.parts[i];
    if (!part || part.visible === false) continue;
    const opacity = part.opacity ?? 1;
    if (!Number.isFinite(opacity) || opacity <= 0) continue;
    const b = part.bounds;
    if (
      !b ||
      !Number.isFinite(b.x) ||
      !Number.isFinite(b.y) ||
      !Number.isFinite(b.w) ||
      !Number.isFinite(b.h) ||
      b.w <= 0 ||
      b.h <= 0
    ) {
      continue;
    }
    if (b.x < minX) minX = b.x;
    if (b.y < minY) minY = b.y;
    const rx = b.x + b.w;
    const by = b.y + b.h;
    if (rx > maxX) maxX = rx;
    if (by > maxY) maxY = by;
  }

  if (!Number.isFinite(minX)) return null;

  const nMinX = minX / cw;
  const nMinY = minY / ch;
  const nMaxX = maxX / cw;
  const nMaxY = maxY / ch;

  return {
    minX: nMinX,
    minY: nMinY,
    maxX: nMaxX,
    maxY: nMaxY,
    widthRatio: Math.max(0, (maxX - minX) / cw),
    heightRatio: Math.max(0, (maxY - minY) / ch),
    centerX: ((minX + maxX) * 0.5) / cw,
    centerY: ((minY + maxY) * 0.5) / ch,
  };
}

/** Fit the rig to the shorter axis. For groups, also reserve space for the Studio controls. */
export function stageHome(width: number, height: number, guests = 0, rig?: StageRigLike | null) {
  const desktop = width >= 1024;
  const aspect = width / Math.max(1, height);
  // A tall rig fills more of the viewport height at the same zoom. Match the
  // renderer's aspect fit without enlarging wider packs beyond the usual 3:4 frame.
  const modelAspect = rig ? Math.min(0.75, rig.canvasWidth / rig.canvasHeight) : 0.75;
  const fit = Math.min(1, aspect / modelAspect);
  const fill = width > height ? 0.78 : height < 680 ? 0.79 : 0.87;
  if (!guests) {
    let baseZoom: number;
    let basePanY: number;
    if (desktop) {
      baseZoom = 0.88;
      basePanY = -0.06;
    } else {
      // Narrow phones show a second row of quick actions above the model.
      basePanY = -0.1;
      const maxFill = width < 568 ? Math.max(0.42, 1 - basePanY - 2 * 108 / height) : 1;
      baseZoom = Math.min(1.53, Math.min(fill, maxFill) / fit);
    }

    const bounds = computeVisibleRigBounds(rig);
    if (!bounds || !rig) {
      return { zoom: baseZoom, panX: 0, panY: basePanY };
    }

    const actualAspect = rig.canvasWidth / Math.max(1, rig.canvasHeight);
    const sx = aspect > actualAspect ? actualAspect / aspect : 1;
    const sy = aspect > actualAspect ? 1 : aspect / actualAspect;

    let zoom = baseZoom;
    let panY = basePanY;

    // 1. Gently boost and recenter compact or vertically off-center characters (e.g. chibi/bust rigs).
    const isCompact = bounds.heightRatio > 0.05 && bounds.heightRatio < 0.62;
    const isOffsetY = Math.abs(bounds.centerY - 0.5) > 0.12;
    if (isCompact) {
      const targetHeightRatio = 0.72;
      const maxZoom = Math.min(baseZoom * 1.45, desktop ? 1.32 : 1.53);
      zoom = Math.min(maxZoom, Math.max(zoom, baseZoom * (targetHeightRatio / bounds.heightRatio)));
    }
    if (isCompact || isOffsetY) {
      const centeredPanY = basePanY + 2 * (bounds.centerY - 0.5) * sy * zoom;
      panY = Math.max(-0.65, Math.min(0.65, centeredPanY));
    }

    // 2. Prevent horizontal clipping against desktop side panels (width - 600) or wide-canvas viewport edges.
    if (bounds.widthRatio > 0 && sx > 0) {
      if (desktop) {
        const safeWidthFrac = Math.max(0.32, (width - 600) / width);
        if (bounds.widthRatio * sx * zoom > safeWidthFrac) {
          zoom = Math.max(0.35, safeWidthFrac / (bounds.widthRatio * sx));
        }
        const maxHalfX = Math.max(0.5 - bounds.minX, bounds.maxX - 0.5);
        if (maxHalfX * sx * zoom > 0.48) {
          zoom = Math.max(0.35, Math.min(zoom, 0.48 / (maxHalfX * sx)));
        }
      } else if (actualAspect > 0.75 || width > height || bounds.minX < 0 || bounds.maxX > 1) {
        const safeWidthFrac = 0.94;
        if (bounds.widthRatio * sx * zoom > safeWidthFrac) {
          zoom = Math.max(0.35, safeWidthFrac / (bounds.widthRatio * sx));
        }
      }
    }

    // 3. Preserve top toolbar clearance and bottom safe margin when a tall crown or offset rig would clip.
    const safeH = Math.max(1, height);
    const topSafeFrac = (desktop ? 64 : width < 568 ? 108 : 56) / safeH;
    const botSafeFrac = 0.975;
    const availHeight = Math.max(0.25, botSafeFrac - topSafeFrac);
    if (bounds.heightRatio * sy * zoom > availHeight && bounds.heightRatio > 0 && sy > 0) {
      zoom = Math.max(0.35, Math.min(zoom, availHeight / (bounds.heightRatio * sy)));
    }

    const topFrac = 0.5 + (bounds.minY - 0.5) * sy * zoom - panY * 0.5;
    const botFrac = 0.5 + (bounds.maxY - 0.5) * sy * zoom - panY * 0.5;
    if (topFrac < topSafeFrac) {
      panY -= 2 * (topSafeFrac - topFrac);
    } else if (botFrac > botSafeFrac) {
      panY += 2 * (botFrac - botSafeFrac);
    }

    return { zoom, panX: 0, panY };
  }

  const { xs, scale } = slotOffsets(guests + 1);
  // The desktop dock ends at 276px and the inspector occupies 324px on the right.
  const available = desktop ? (width - 600) / width : 0.97;
  const extent = Math.max(...xs) + 0.8 * scale * Math.min(1, 0.75 / aspect);
  const landscape = !desktop && width > height;
  // Leave room for the header and both rows of touch controls in landscape.
  const vertical = landscape ? Math.max(0.42, (height - 180) / height) / scale : Math.min(1.05, fill / fit);
  const zoom = Math.min(desktop ? 0.88 : vertical, available / extent);
  const center = desktop ? 0 : landscape ? 54 / height : 0.08;
  return { zoom, panX: desktop ? -48 / width : 0, panY: center + (1 - scale) * zoom };
}

type StageView = ReturnType<typeof stageHome>;

export function clampStudioZoom(zoom: number): number {
  return Math.max(0.3, Math.min(50, zoom));
}

export function clampStudioPan(value: number, zoom: number): number {
  // Keep the edges of the model reachable at high zoom.
  const limit = Math.max(0.85, zoom);
  return Math.max(-limit, Math.min(limit, value));
}

function viewValue(value: number, previous: number, fallback: number): number {
  if (Number.isFinite(value)) return value;
  return Number.isFinite(previous) ? previous : fallback;
}

/** Demo pan uses clip space. Positive panY moves the model up, negative moves it down. */
export function sanitizeRenderView(prev: StageView, zoom: number, panX = 0, panY = -0.06): StageView {
  const nextZoom = clampStudioZoom(viewValue(zoom, prev.zoom, 0.88));
  return {
    zoom: nextZoom,
    panX: clampStudioPan(viewValue(panX, prev.panX, 0), nextZoom),
    panY: clampStudioPan(viewValue(panY, prev.panY, -0.06), nextZoom),
  };
}

export function isHomeView(view: StageView, home: StageView): boolean {
  return Math.abs(view.zoom - home.zoom) < 0.006 &&
    Math.abs(view.panX - home.panX) < 0.006 && Math.abs(view.panY - home.panY) < 0.006;
}

/** Only the iOS Safari tab bars sample the overscan area. Ordinary webviews must not scroll. */
export function needsSafariBleed(userAgent: string, touchPoints: number) {
  const appleMobile = /iP(hone|ad|od)/.test(userAgent) || (/Macintosh/.test(userAgent) && touchPoints > 1);
  return appleMobile && /Version\/.*Safari\//.test(userAgent) && !/CriOS|FxiOS|EdgiOS|OPiOS/.test(userAgent);
}
