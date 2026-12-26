export const MOUTH_LAYER_IDS = Object.freeze([
  'mouth_cavity',
  'mouth_tongue',
  'mouth_teeth',
  'mouth_lip_open',
  'mouth_pout',
  'mouth_closed',
]);

export const MOUTH_LAYER_SET = new Set(MOUTH_LAYER_IDS);

export const VIEWER_SCOPES = Object.freeze(['all', 'eyes', 'mouth']);

export const MAX_TEXTURE_DIM = 4096;
export const MAX_PNG_BYTES = 25 * 1024 * 1024;
export const ASPECT_WARN_TOLERANCE = 0.02;

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

export function isMouthLayerId(partId) {
  return typeof partId === 'string' && MOUTH_LAYER_SET.has(partId);
}

export function isEyeLayerId(partId) {
  return typeof partId === 'string' && /^eye_[LR]_/.test(partId);
}

/**
 * Check exact 8-byte PNG file signature.
 * @param {Uint8Array | ArrayLike<number>} bytes
 */
export function hasPngSignature(bytes) {
  if (!bytes || bytes.length < PNG_SIGNATURE.length) return false;
  for (let i = 0; i < PNG_SIGNATURE.length; i++) {
    if (bytes[i] !== PNG_SIGNATURE[i]) return false;
  }
  return true;
}

/**
 * Filter a rig's parts by scope ('all' | 'eyes' | 'mouth'), ordered by zIndex ascending.
 */
export function filterPartsByScope(rig, scope = 'all') {
  if (!rig || !Array.isArray(rig.parts)) return [];
  const normScope = VIEWER_SCOPES.includes(scope) ? scope : 'all';
  return rig.parts
    .filter((p) => {
      if (!p || typeof p.id !== 'string' || !p.id) return false;
      if (normScope === 'mouth') return isMouthLayerId(p.id);
      if (normScope === 'eyes') return isEyeLayerId(p.id);
      return true;
    })
    .map((p, idx) => ({ p, idx }))
    .sort((a, b) => (Number(a.p.zIndex) || 0) - (Number(b.p.zIndex) || 0) || a.idx - b.idx)
    .map(({ p }) => p);
}

/**
 * Build a deterministic draw plan preserving logical bounds, zIndex draw order,
 * and stencil clipping (`clipBy`, e.g. mouth_cavity or eye_*_sclera) independent of
 * backing PNG pixel resolution.
 */
export function planPartsDraw(rig, scope = 'all') {
  return filterPartsByScope(rig, scope).map((p) => ({
    id: p.id,
    name: p.name || p.id,
    group: p.group || 'other',
    zIndex: Number(p.zIndex) || 0,
    clipBy: p.clipBy || null,
    bounds: p.bounds
      ? {
          x: Number(p.bounds.x),
          y: Number(p.bounds.y),
          w: Number(p.bounds.w),
          h: Number(p.bounds.h),
        }
      : null,
    pivot: Array.isArray(p.pivot) ? [...p.pivot] : null,
    visible: p.visible !== false,
    opacity: typeof p.opacity === 'number' ? p.opacity : 1,
    src: p.src || '',
  }));
}

/**
 * Build the deterministic mouth draw plan preserving logical bounds, zIndex draw order,
 * and cavity stencil clipping (`clipBy`) independent of backing PNG pixel resolution.
 */
export function planMouthDraw(rig) {
  return planPartsDraw(rig, 'mouth');
}

/**
 * Compute effective texture-to-bounds scale and warn if aspect ratio differs > 2%.
 */
export function checkAspectAndScale(imgWidth, imgHeight, bounds) {
  if (!bounds || !(bounds.w > 0) || !(bounds.h > 0) || !(imgWidth > 0) || !(imgHeight > 0)) {
    return { scaleX: 1, scaleY: 1, aspectDelta: 0, aspectWarning: false };
  }
  const scaleX = imgWidth / bounds.w;
  const scaleY = imgHeight / bounds.h;
  const imgAspect = imgWidth / imgHeight;
  const boundsAspect = bounds.w / bounds.h;
  const aspectDelta = Math.abs(imgAspect - boundsAspect) / boundsAspect;
  return {
    scaleX: Number(scaleX.toFixed(2)),
    scaleY: Number(scaleY.toFixed(2)),
    aspectDelta: Number(aspectDelta.toFixed(4)),
    aspectWarning: aspectDelta > ASPECT_WARN_TOLERANCE,
  };
}

export function texturePath(src) {
  return String(src || '').replace(/^\.\//, '');
}

function textureUrl(src, cacheBust) {
  const encoded = texturePath(src).split('/').map(encodeURIComponent).join('/');
  return `/assets/${encoded}?t=${cacheBust}`;
}

export function textureDownload(part, staged, cacheBust) {
  if (staged) return { href: staged.url, name: `${part.id}.png`, format: 'PNG' };
  const name = texturePath(part.src).split('/').at(-1);
  return {
    href: textureUrl(part.src, cacheBust),
    name,
    format: /\.webp$/i.test(name) ? 'WebP' : 'PNG',
  };
}

async function readDiskImage(loadImage, src, cacheBust, savedImage, shouldRetry) {
  const url = textureUrl(src, cacheBust);
  try {
    return await loadImage(url);
  } catch (err) {
    if (!savedImage) throw err;
    // Another viewer may have saved a different PNG at the same path. Never substitute the old image.
    if (shouldRetry()) return loadImage(`${url}&retry=1`);
    return savedImage;
  }
}

// Keep one complete view while same-character reloads overlap. A switch drops it immediately.
export function beginCharacterLoad(state, charId) {
  if (state.charId !== charId) {
    state.reloadSnapshot = null;
    state.saveErrors.length = 0;
  } else if (state.pack) {
    const { pack, parts, diskImages, selectedId, cacheBust } = state;
    state.reloadSnapshot = { pack, parts, diskImages, selectedId, cacheBust };
  }
  state.charId = charId;
  state.cacheBust = Date.now();
  state.channelCache.clear();
  state.pack = null;
  state.parts = [];
  state.diskImages = new Map();
  state.selectedId = '';
}

export function restoreCharacter(state) {
  if (!state.reloadSnapshot) return false;
  Object.assign(state, state.reloadSnapshot);
  state.reloadSnapshot = null;
  // A decode or readback started before Reload Disk must still see its original layer as obsolete.
  state.parts = state.parts.map((part) => ({ ...part, lastLoaded: true }));
  return true;
}

/** Publish a pack and its textures together, only while it is the latest request. */
export function createCharacterLoader(loadParts, loadImage, writes = new Map()) {
  let generation = 0;
  // A same-character reload takes over any unfinished save readbacks until the latest load settles.
  let loadingChar;
  return async (charId, cacheBust, saved) => {
    const request = ++generation;
    // The POST already finished. Keep its decoded PNG for this load, but stop waiting on the old GET.
    for (const write of writes.values()) write.cancel?.();
    if (charId !== loadingChar) writes.clear();
    loadingChar = charId;
    if (saved) writes.set(saved.part.id, saved);
    try {
      const data = await loadParts(charId);
      if (request !== generation) return null;
      const diskImages = new Map();
      await Promise.all(data.parts.map(async (part) => {
        const write = writes.get(part.id);
        const fallback = write && write.part.src === part.src ? write.img : undefined;
        const changed = fallback && (!write.sha256 || write.sha256 !== part.stats?.sha256);
        const shouldRetry = () => changed && request === generation && writes.get(part.id) === write;
        diskImages.set(part.id, await readDiskImage(loadImage, part.src, cacheBust, fallback, shouldRetry));
      }));
      return request === generation ? { ...data, diskImages } : null;
    } catch (err) {
      if (request !== generation) return null;
      throw err;
    } finally {
      if (request === generation) writes.clear();
    }
  };
}

// Reload Disk replaces the layer objects even when the save target is unchanged.
function findSaveTarget(state, charId, original) {
  if (state.charId !== charId) return null;
  return state.parts.find((p) => p.id === original.id && p.src === original.src) ?? null;
}

// Verify pending failures against the reloaded list. A later result for another layer must not
// replace a failure that is still on screen, even if the two results straddle the reload.
export function takeSaveNotice(state, result) {
  if (result?.failed) state.saveErrors.push(result);
  if (!state.pack) return null;
  const matches = ({ charId, part }) => findSaveTarget(state, charId, part);
  const failures = state.saveErrors.splice(0).filter(matches);
  const success = result && !result.failed && matches(result);
  if (!failures.length && !success) return null;

  const errors = new Map(state.visibleSaveErrors);
  if (success) errors.delete(result.part.id);
  for (const { part, message } of failures) errors.set(part.id, message);
  const lines = Array.from(errors, ([id, message]) => `${id}: ${message}`);
  if (success) lines.push(result.message);
  return { message: lines.join('\n'), errors };
}

/** A completed write changes the disk copy even if its staged preview was discarded or replaced. */
export async function refreshSavedPart(state, staging, charId, original, saved, stats, loadImage) {
  const part = findSaveTarget(state, charId, original);
  if (!part) return null;
  // The PNG was fetched after the list, so it can be newer even when the list's digest matches.
  const reloaded = part !== original;
  if (reloaded && part.stats?.readOrder > stats.readOrder) {
    return part.stats.sha256 === stats.sha256 ? { alreadyLoaded: true } : null;
  }
  const rel = stats.relPath ?? texturePath(part.src);
  state.cacheBust = Date.now();
  const cancelled = new Promise((resolve) => {
    staging.readbacks.set(part.id, { part, img: saved.img, sha256: stats.sha256, cancel: () => resolve(null) });
  });
  // Even an older list may have fetched a newer PNG. Retry instead of restoring the upload.
  const shouldRetry = () => reloaded && state.parts.includes(part);
  const read = readDiskImage(loadImage, rel, state.cacheBust, saved.img, shouldRetry);
  const image = await Promise.race([read, cancelled]).catch(() => null);
  // If a reload took over, it owns cleanup and may still need this PNG.
  if (!state.parts.includes(part)) return null;
  staging.readbacks.delete(part.id);
  if (!image) return { readFailed: true };
  state.diskImages.set(part.id, image);
  part.lastLoaded = false;
  part.stats = { ...stats, relPath: rel };
  state.channelCache.clear();
  if (staging.get(part.id) === saved) staging.markSaved(part.id);
  return { fitView: state.selectedId === part.id && !staging.has(part.id) };
}

/**
 * Pure in-memory staging store for mouth-layer PNG replacements.
 * Nothing touches disk until an explicit Save request is issued by the caller.
 */
export function createStagingStore({ onRevoke = null, allowedIds = null } = {}) {
  const staged = new Map();
  // A successful reload discards previews and replaces part objects, but does not cancel a POST.
  const saving = new Set();
  const saveKey = (charId, partId) => JSON.stringify([charId, partId]);
  const allowSet = allowedIds ? new Set(allowedIds) : null;

  function revoke(entry) {
    if (entry && entry.url && typeof onRevoke === 'function') {
      onRevoke(entry.url);
    }
  }

  return {
    readbacks: new Map(),

    stage(partId, entry) {
      if (typeof partId !== 'string' || !partId.trim()) {
        throw new Error('Part ID must be a non-empty string.');
      }
      if (allowSet && !allowSet.has(partId)) {
        throw new Error(`Part "${partId}" is not in the allowed layer set.`);
      }
      if (!entry || !(entry.width > 0) || !(entry.height > 0)) {
        throw new Error('Staged image must have positive dimensions.');
      }
      if (entry.width > MAX_TEXTURE_DIM || entry.height > MAX_TEXTURE_DIM) {
        throw new Error(`Image exceeds ${MAX_TEXTURE_DIM}x${MAX_TEXTURE_DIM} WebGL texture limit.`);
      }
      if (entry.bytes && entry.bytes.byteLength > MAX_PNG_BYTES) {
        throw new Error(`Image exceeds ${Math.round(MAX_PNG_BYTES / (1024 * 1024))} MB limit.`);
      }
      const prev = staged.get(partId);
      if (prev && prev.url !== entry.url) {
        revoke(prev);
      }
      staged.set(partId, {
        ...entry,
        partId,
        stagedAt: Date.now(),
      });
      return staged.get(partId);
    },

    get(partId) {
      return staged.get(partId) || null;
    },

    has(partId) {
      return staged.has(partId);
    },

    count() {
      return staged.size;
    },

    stagedIds() {
      return Array.from(staged.keys());
    },

    discard(partId) {
      const prev = staged.get(partId);
      if (!prev) return false;
      revoke(prev);
      staged.delete(partId);
      return true;
    },

    discardAll() {
      const n = staged.size;
      for (const entry of staged.values()) {
        revoke(entry);
      }
      staged.clear();
      return n;
    },

    isSaving(charId, partId) {
      return saving.has(saveKey(charId, partId));
    },

    beginSave(charId, partId) {
      const entry = staged.get(partId);
      const key = saveKey(charId, partId);
      if (!entry || saving.has(key)) return null;
      saving.add(key);
      return entry;
    },

    endSave(charId, partId) {
      saving.delete(saveKey(charId, partId));
    },

    markSaved(partId) {
      return this.discard(partId);
    },
  };
}
