'use strict';

const DEFAULT_PET_WIDTH = 340;
const DEFAULT_PET_HEIGHT = 460;
const MIN_PET_WIDTH = 180;
const MAX_PET_WIDTH = 900;
const PET_ASPECT_RATIO = DEFAULT_PET_WIDTH / DEFAULT_PET_HEIGHT;
const DEFAULT_MARGIN = 24;

function clampPetSize(width, _height) {
  const safeW = Number.isFinite(width) ? width : DEFAULT_PET_WIDTH;
  const clampedW = Math.round(Math.max(MIN_PET_WIDTH, Math.min(MAX_PET_WIDTH, safeW)));
  const clampedH = Math.round(clampedW / PET_ASPECT_RATIO);
  return { width: clampedW, height: clampedH };
}

function getDefaultBounds(primaryWorkArea) {
  const area = primaryWorkArea || { x: 0, y: 0, width: 1280, height: 720 };
  const rawX = Math.round(area.x + area.width - DEFAULT_PET_WIDTH - DEFAULT_MARGIN);
  const rawY = Math.round(area.y + area.height - DEFAULT_PET_HEIGHT - DEFAULT_MARGIN);
  return {
    x: Math.max(Math.round(area.x), rawX),
    y: Math.max(Math.round(area.y), rawY),
    width: DEFAULT_PET_WIDTH,
    height: DEFAULT_PET_HEIGHT,
  };
}

function clipRect(a, b) {
  const x1 = Math.max(a.x, b.x);
  const y1 = Math.max(a.y, b.y);
  const x2 = Math.min(a.x + a.width, b.x + b.width);
  const y2 = Math.min(a.y + a.height, b.y + b.height);
  if (x2 <= x1 || y2 <= y1) return null;
  return { x1, y1, x2, y2 };
}

/** Exact union area of `candidate` intersected with all display rects (handles mirrored/overlapping monitors). */
function unionIntersectionArea(candidate, displays) {
  const clipped = [];
  const xsSet = new Set();
  const ysSet = new Set();
  for (const area of displays) {
    if (
      !area ||
      !Number.isFinite(area.x) ||
      !Number.isFinite(area.y) ||
      !Number.isFinite(area.width) ||
      !Number.isFinite(area.height) ||
      area.width <= 0 ||
      area.height <= 0
    ) {
      continue;
    }
    const r = clipRect(candidate, area);
    if (!r) continue;
    clipped.push(r);
    xsSet.add(r.x1);
    xsSet.add(r.x2);
    ysSet.add(r.y1);
    ysSet.add(r.y2);
  }
  if (clipped.length === 0) return 0;
  const xs = Array.from(xsSet).sort((a, b) => a - b);
  const ys = Array.from(ysSet).sort((a, b) => a - b);
  let total = 0;
  for (let xi = 0; xi < xs.length - 1; xi++) {
    const x1 = xs[xi];
    const x2 = xs[xi + 1];
    const w = x2 - x1;
    if (w <= 0) continue;
    for (let yi = 0; yi < ys.length - 1; yi++) {
      const y1 = ys[yi];
      const y2 = ys[yi + 1];
      const h = y2 - y1;
      if (h <= 0) continue;
      for (let k = 0; k < clipped.length; k++) {
        const r = clipped[k];
        if (r.x1 <= x1 && r.x2 >= x2 && r.y1 <= y1 && r.y2 >= y2) {
          total += w * h;
          break;
        }
      }
    }
  }
  return total;
}

function validateBoundsOnDisplays(saved, displays, primaryWorkArea) {
  if (
    !saved ||
    !Number.isFinite(saved.x) ||
    !Number.isFinite(saved.y) ||
    !Number.isFinite(saved.width) ||
    !Number.isFinite(saved.height)
  ) {
    return getDefaultBounds(primaryWorkArea);
  }

  const size = clampPetSize(saved.width, saved.height);
  const candidate = {
    x: Math.round(saved.x),
    y: Math.round(saved.y),
    width: size.width,
    height: size.height,
  };

  const totalArea = candidate.width * candidate.height;
  const list = Array.isArray(displays) && displays.length > 0 ? displays : [primaryWorkArea];
  const visibleArea = unionIntersectionArea(candidate, list);

  if (totalArea > 0 && visibleArea / totalArea >= 0.4) {
    return candidate;
  }

  return getDefaultBounds(primaryWorkArea);
}

function clampSizeToWorkArea(size, workArea) {
  if (!workArea || !Number.isFinite(workArea.height) || workArea.height <= 0) {
    return size;
  }
  const maxH = Math.max(1, Math.round(workArea.height));
  if (size.height <= maxH) {
    return size;
  }
  const clampedW = Math.max(1, Math.min(size.width, Math.round(maxH * PET_ASPECT_RATIO)));
  return { width: clampedW, height: maxH };
}

function scaleBoundsFromBottomCenter(bounds, factor, workArea) {
  const anchorX = bounds.x + bounds.width / 2;
  const anchorY = bounds.y + bounds.height;
  const nextSize = clampSizeToWorkArea(
    clampPetSize(bounds.width * factor, bounds.height * factor),
    workArea
  );
  let x = Math.round(anchorX - nextSize.width / 2);
  let y = Math.round(anchorY - nextSize.height);
  if (workArea && Number.isFinite(workArea.y) && Number.isFinite(workArea.height)) {
    y = Math.max(Math.round(workArea.y), Math.min(Math.round(workArea.y + workArea.height - nextSize.height), y));
  }
  if (workArea && Number.isFinite(workArea.x) && Number.isFinite(workArea.width)) {
    x = Math.max(Math.round(workArea.x), Math.min(Math.round(workArea.x + workArea.width - nextSize.width), x));
  }
  return {
    x,
    y,
    width: nextSize.width,
    height: nextSize.height,
  };
}

function scaleBoundsFromTopLeft(bounds, targetWidth, workArea) {
  const nextSize = clampSizeToWorkArea(
    clampPetSize(targetWidth, targetWidth / PET_ASPECT_RATIO),
    workArea
  );
  let x = Math.round(bounds.x);
  let y = Math.round(bounds.y);
  if (workArea && Number.isFinite(workArea.y) && Number.isFinite(workArea.height)) {
    y = Math.max(Math.round(workArea.y), Math.min(Math.round(workArea.y + workArea.height - nextSize.height), y));
  }
  if (workArea && Number.isFinite(workArea.x) && Number.isFinite(workArea.width)) {
    x = Math.max(Math.round(workArea.x), Math.min(Math.round(workArea.x + workArea.width - nextSize.width), x));
  }
  return {
    x,
    y,
    width: nextSize.width,
    height: nextSize.height,
  };
}

module.exports = {
  DEFAULT_PET_WIDTH,
  DEFAULT_PET_HEIGHT,
  MIN_PET_WIDTH,
  MAX_PET_WIDTH,
  PET_ASPECT_RATIO,
  DEFAULT_MARGIN,
  clampPetSize,
  getDefaultBounds,
  validateBoundsOnDisplays,
  scaleBoundsFromBottomCenter,
  scaleBoundsFromTopLeft,
};
