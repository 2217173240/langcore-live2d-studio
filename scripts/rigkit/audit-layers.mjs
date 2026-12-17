import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { PNG } from 'pngjs';
import {
  MAX_PART_DIM_HARD,
  PACK_VRAM_HARD_BYTES,
  PACK_VRAM_WARN_BYTES,
} from '../perf-budget-config.mjs';
import { resolvePartFile } from '../packPaths.mjs';
import { MOUTH_PROFILE_RANGES } from '../../src/engine/mouthProfile.ts';
import { KNOWN_RIG_PART_KEYS } from '../../src/characters/parseRig.ts';
import { getMouthArchetypeMeta, validatePhase0Anatomy } from './anatomy.mjs';

const REPO_PUBLIC_DIR = fileURLToPath(new URL('../../public', import.meta.url));

const MiB = 1024 * 1024;

export const DEFAULT_AUDIT_OPTIONS = {
  gridWidth: 256,
  overlapWarn: 0.45,
  rgbDiffMax: 28,
  lumCorrWarn: 0.5,
  alphaMaskThreshold: 48,
  dustThreshold: 7,
  dustPixelWarn: 32,
  dustRatioWarn: 0.05,
  dustInflateWarnPx: 4,
  scleraAlphaThreshold: 200,
  eyeYMinRatio: 0.2,
  eyeYMaxRatio: 0.36,
  maxPartDimHard: MAX_PART_DIM_HARD,
  packVramWarnBytes: PACK_VRAM_WARN_BYTES,
  packVramHardBytes: PACK_VRAM_HARD_BYTES,
};

function formatMiB(bytes) {
  return `${(bytes / MiB).toFixed(2)} MiB`;
}

function resolveCanvasY(pair, schema, canvasHeight) {
  if (!Array.isArray(pair) || pair.length < 2) return null;
  const y = Number(pair[1]);
  if (!Number.isFinite(y)) return null;
  if (schema === 2 || y > 1.5) return y;
  return y * canvasHeight;
}

function isBackHairId(id) {
  return /^(?:back_hair|hair_back|rear_hair|hair_rear)(?:_|$)/i.test(id);
}

function isFrontOrSideHairId(id) {
  return /^(?:hair_side|hair_bangs|bangs|ahoge|hair_front|hair_top|hair_tuft)/i.test(id);
}

function isFaceOverlayId(id) {
  return /^(?:eye_|brow_|mouth_|blush_|nose(?:_|$)|ear_|lips?|teeth|tongue)/i.test(id);
}

function isAlternateStatePartId(id) {
  return /(?:_closed|_pout|_happy|_smile|_sad|_angry|_starry|_shock|_lip_open)(?:_|$)/i.test(id);
}

function isBodyBaseId(id) {
  return id === 'body_inner' || id === 'body_base';
}

function isShadowOrGlowOverlayId(id) {
  return /(?:_shadow|_glow|_highlight)(?:_|$)/i.test(id);
}

function shouldCompareOverlapPair(partA, partB) {
  if (partA.clipBy === partB.id || partB.clipBy === partA.id) return false;
  if (partA.clipBy && partB.clipBy && partA.clipBy === partB.clipBy) return false;
  if (isAlternateStatePartId(partA.id) || isAlternateStatePartId(partB.id)) return false;
  if (isShadowOrGlowOverlayId(partA.id) || isShadowOrGlowOverlayId(partB.id)) return false;

  const gA = partA.group;
  const gB = partB.group;

  if (gA === 'hair' && gB === 'hair') {
    if (
      (isBackHairId(partA.id) && isFrontOrSideHairId(partB.id)) ||
      (isBackHairId(partB.id) && isFrontOrSideHairId(partA.id))
    ) {
      return false;
    }
    return true;
  }

  const isBodyClothingA = gA === 'body' || gA === 'accessory';
  const isBodyClothingB = gB === 'body' || gB === 'accessory';
  if (isBodyClothingA && isBodyClothingB) {
    if (isBodyBaseId(partA.id) || isBodyBaseId(partB.id)) return false;
    return true;
  }

  if (gA === gB && (gA === 'head' || gA === 'face')) {
    if (
      (partA.id === 'face_base' && isFaceOverlayId(partB.id)) ||
      (partB.id === 'face_base' && isFaceOverlayId(partA.id))
    ) {
      return false;
    }
    return true;
  }

  return false;
}

function projectPartToGrid(png, bounds, canvasWidth, canvasHeight, gridW, gridH, alphaMaskThreshold) {
  const gx0 = Math.max(0, Math.floor((bounds.x / canvasWidth) * gridW));
  const gy0 = Math.max(0, Math.floor((bounds.y / canvasHeight) * gridH));
  const gx1 = Math.min(gridW - 1, Math.ceil(((bounds.x + bounds.w) / canvasWidth) * gridW) - 1);
  const gy1 = Math.min(gridH - 1, Math.ceil(((bounds.y + bounds.h) / canvasHeight) * gridH) - 1);
  if (gx1 < gx0 || gy1 < gy0) return null;

  const gw = gx1 - gx0 + 1;
  const gh = gy1 - gy0 + 1;
  const mask = new Uint8Array(gw * gh);
  const rgb = new Uint8Array(gw * gh * 3);
  let area = 0;

  for (let gy = gy0; gy <= gy1; gy++) {
    const ly = ((gy + 0.5) / gridH) * canvasHeight;
    const v = (ly - bounds.y) / bounds.h;
    if (v < 0 || v >= 1) continue;
    const py = Math.min(png.height - 1, Math.floor(v * png.height));
    const rowOut = (gy - gy0) * gw;

    for (let gx = gx0; gx <= gx1; gx++) {
      const lx = ((gx + 0.5) / gridW) * canvasWidth;
      const u = (lx - bounds.x) / bounds.w;
      if (u < 0 || u >= 1) continue;
      const px = Math.min(png.width - 1, Math.floor(u * png.width));
      const si = (py * png.width + px) * 4;
      if (png.data[si + 3] >= alphaMaskThreshold) {
        const cell = rowOut + (gx - gx0);
        mask[cell] = 1;
        rgb[cell * 3] = png.data[si];
        rgb[cell * 3 + 1] = png.data[si + 1];
        rgb[cell * 3 + 2] = png.data[si + 2];
        area++;
      }
    }
  }

  return area > 0 ? { gx0, gy0, gx1, gy1, gw, gh, mask, rgb, area } : null;
}

function measureGridOverlap(projA, projB) {
  const ix0 = Math.max(projA.gx0, projB.gx0);
  const iy0 = Math.max(projA.gy0, projB.gy0);
  const ix1 = Math.min(projA.gx1, projB.gx1);
  const iy1 = Math.min(projA.gy1, projB.gy1);
  if (ix1 < ix0 || iy1 < iy0) return null;

  let intersection = 0;
  let sumDiff = 0;
  let sumA = 0;
  let sumB = 0;
  let sumAA = 0;
  let sumBB = 0;
  let sumAB = 0;

  for (let gy = iy0; gy <= iy1; gy++) {
    const rowA = (gy - projA.gy0) * projA.gw;
    const rowB = (gy - projB.gy0) * projB.gw;
    for (let gx = ix0; gx <= ix1; gx++) {
      const idxA = rowA + (gx - projA.gx0);
      if (!projA.mask[idxA]) continue;
      const idxB = rowB + (gx - projB.gx0);
      if (!projB.mask[idxB]) continue;
      intersection++;
      const cA = idxA * 3;
      const cB = idxB * 3;
      sumDiff +=
        (Math.abs(projA.rgb[cA] - projB.rgb[cB]) +
          Math.abs(projA.rgb[cA + 1] - projB.rgb[cB + 1]) +
          Math.abs(projA.rgb[cA + 2] - projB.rgb[cB + 2])) /
        3;
      const lumA = 0.299 * projA.rgb[cA] + 0.587 * projA.rgb[cA + 1] + 0.114 * projA.rgb[cA + 2];
      const lumB = 0.299 * projB.rgb[cB] + 0.587 * projB.rgb[cB + 1] + 0.114 * projB.rgb[cB + 2];
      sumA += lumA;
      sumB += lumB;
      sumAA += lumA * lumA;
      sumBB += lumB * lumB;
      sumAB += lumA * lumB;
    }
  }

  if (intersection === 0) return null;
  const minArea = Math.min(projA.area, projB.area);
  const maxArea = Math.max(projA.area, projB.area);
  const varA = sumAA / intersection - (sumA / intersection) ** 2;
  const varB = sumBB / intersection - (sumB / intersection) ** 2;
  // Below one luminance level of spread a flat fill has no texture to correlate, so lumCorr stays null.
  const lumCorr =
    varA >= 1 && varB >= 1 ? (sumAB / intersection - (sumA / intersection) * (sumB / intersection)) / Math.sqrt(varA * varB) : null;
  return {
    intersection,
    minArea,
    overlapRatio: intersection / minArea,
    largeOverlapRatio: intersection / maxArea,
    meanRgbDiff: sumDiff / intersection,
    lumCorr,
  };
}

function inspectAlphaDust(png, dustThreshold) {
  const { width: W, height: H, data } = png;
  let dustCount = 0;
  let rawMinX = W, rawMinY = H, rawMaxX = -1, rawMaxY = -1;
  let cleanMinX = W, cleanMinY = H, cleanMaxX = -1, cleanMaxY = -1;

  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const a = data[(y * W + x) * 4 + 3];
      if (a === 0) continue;
      if (x < rawMinX) rawMinX = x;
      if (x > rawMaxX) rawMaxX = x;
      if (y < rawMinY) rawMinY = y;
      if (y > rawMaxY) rawMaxY = y;

      if (a <= dustThreshold) {
        dustCount++;
      } else {
        if (x < cleanMinX) cleanMinX = x;
        if (x > cleanMaxX) cleanMaxX = x;
        if (y < cleanMinY) cleanMinY = y;
        if (y > cleanMaxY) cleanMaxY = y;
      }
    }
  }

  const hasRaw = rawMaxX >= rawMinX;
  const hasClean = cleanMaxX >= cleanMinX;
  const totalPixels = W * H;
  const dustRatio = totalPixels > 0 ? dustCount / totalPixels : 0;
  let inflatePx = 0;
  if (hasRaw && hasClean) {
    inflatePx = Math.max(
      cleanMinX - rawMinX,
      rawMaxX - cleanMaxX,
      cleanMinY - rawMinY,
      rawMaxY - cleanMaxY
    );
  }
  return { dustCount, dustRatio, hasRaw, hasClean, inflatePx };
}

function countEnclosedScleraPinholes(png, alphaThreshold) {
  const { width: W, height: H, data } = png;
  const n = W * H;
  if (n === 0) return 0;

  const transparent = new Uint8Array(n);
  let transparentTotal = 0;
  for (let p = 0; p < n; p++) {
    if (data[p * 4 + 3] < alphaThreshold) {
      transparent[p] = 1;
      transparentTotal++;
    }
  }
  if (transparentTotal === 0 || transparentTotal === n) return 0;

  const visited = new Uint8Array(n);
  const queue = new Int32Array(n);
  let head = 0;
  let tail = 0;

  const enqueue = (p) => {
    if (transparent[p] && !visited[p]) {
      visited[p] = 1;
      queue[tail++] = p;
    }
  };

  for (let x = 0; x < W; x++) {
    enqueue(x);
    enqueue((H - 1) * W + x);
  }
  for (let y = 1; y < H - 1; y++) {
    enqueue(y * W);
    enqueue(y * W + (W - 1));
  }

  while (head < tail) {
    const p = queue[head++];
    const x = p % W;
    const y = (p - x) / W;
    if (x > 0) enqueue(p - 1);
    if (x + 1 < W) enqueue(p + 1);
    if (y > 0) enqueue(p - W);
    if (y + 1 < H) enqueue(p + W);
  }

  return transparentTotal - tail;
}

function isPartVisible(part) {
  return part?.visible !== false && (part?.opacity === undefined || Number(part.opacity) > 0);
}

function isOpenMouthLayerId(id) {
  return id === 'mouth_cavity' || id.startsWith('mouth_teeth') || id === 'mouth_tongue' || id === 'mouth_lip_open';
}

function formatRange(range) {
  return `${range.minExclusive ? '(' : '['}${range.min}, ${range.max}${range.maxExclusive ? ')' : ']'}`;
}

function auditMouthProfile(rig, add) {
  const rawMouth = rig.mouth;
  if (rawMouth === undefined) return;
  if (typeof rawMouth !== 'object' || rawMouth === null || Array.isArray(rawMouth)) {
    add(
      'MOUTH_PROFILE_OUT_OF_RANGE',
      'error',
      [],
      'Invalid "mouth" block in rig.json: expected an object of numeric gains',
      `Set "mouth" to an object using keys from: ${Object.keys(MOUTH_PROFILE_RANGES).join(', ')} (or remove "mouth" to use defaults).`,
      { type: Array.isArray(rawMouth) ? 'array' : rawMouth === null ? 'null' : typeof rawMouth }
    );
    return;
  }

  for (const key of Object.keys(rawMouth)) {
    if (!(key in MOUTH_PROFILE_RANGES)) {
      add(
        'MOUTH_PROFILE_OUT_OF_RANGE',
        'error',
        [],
        `Unknown key "mouth.${key}" in rig.json`,
        `Remove "mouth.${key}" or use one of: ${Object.keys(MOUTH_PROFILE_RANGES).join(', ')}.`,
        { field: key },
        { allowedKeys: Object.keys(MOUTH_PROFILE_RANGES) }
      );
      continue;
    }
    const val = rawMouth[key];
    const range = MOUTH_PROFILE_RANGES[key];
    const invalid =
      typeof val !== 'number' ||
      !Number.isFinite(val) ||
      (range.minExclusive ? val <= range.min : val < range.min) ||
      (range.maxExclusive ? val >= range.max : val > range.max);
    if (invalid) {
      add(
        'MOUTH_PROFILE_OUT_OF_RANGE',
        'error',
        [],
        `Invalid mouth.${key} (${String(val)}) in rig.json: expected a finite number in ${formatRange(range)}`,
        `Set mouth.${key} to a finite number in ${formatRange(range)}, or omit it to use the schema-2 default.`,
        { field: key, value: typeof val === 'number' && !Number.isFinite(val) ? String(val) : (val ?? null) },
        {
          min: range.min,
          max: range.max,
          minExclusive: range.minExclusive,
          maxExclusive: range.maxExclusive,
        }
      );
    }
  }

  if (rig.jawMesh !== undefined && rawMouth.fallbackJawGain !== undefined) {
    add(
      'MOUTH_FALLBACK_JAW_WITH_JAW_MESH',
      'warning',
      [],
      'rig.json declares mouth.fallbackJawGain together with jawMesh; the fallback chin pull only runs without jawMesh, so the gain has no effect',
      'Remove mouth.fallbackJawGain, or remove jawMesh if the rig should use the fixed fallback chin pull instead.',
      { fallbackJawGain: rawMouth.fallbackJawGain }
    );
  }

  const visiblePoutIds = rig.parts
    .filter((p) => p?.id === 'mouth_pout' && isPartVisible(p))
    .map((p) => p.id);
  if (rawMouth.roundGain === 0 && visiblePoutIds.length > 0) {
    add(
      'MOUTH_POUT_WITH_ZERO_ROUND_GAIN',
      'warning',
      visiblePoutIds,
      'rig.json sets mouth.roundGain to 0 while mouth_pout is visible; funnel and pucker are zeroed so mouth_pout can never fade in',
      'Set mouth.roundGain > 0 so O/U rounding drives mouth_pout, or remove/hide mouth_pout for a non-rounding rig.',
      { roundGain: 0 },
      { roundGain: { minExclusive: 0 } }
    );
  }

  const activeOpenIds = rig.parts
    .filter((p) => typeof p?.id === 'string' && isOpenMouthLayerId(p.id) && isPartVisible(p))
    .map((p) => p.id);
  if (rawMouth.openGain === 0 && activeOpenIds.length > 0) {
    add(
      'MOUTH_OPEN_ZERO_WITH_ACTIVE_CAVITY',
      'warning',
      activeOpenIds,
      `rig.json sets mouth.openGain to 0 while ${activeOpenIds.length} open-mouth layer(s) are visible (${activeOpenIds.join(', ')}); they stay permanently hidden and waste texture VRAM`,
      'Set mouth.openGain > 0 so the mouth can open, or remove/hide open-mouth cavity/teeth/tongue layers for a slit or visor rig.',
      { openGain: 0, activeOpenParts: activeOpenIds.length },
      { activeOpenParts: 0 }
    );
  }
}

function auditAnatomyContract(rig, rigDirAbs, rigPartIds, opts, add) {
  let rawAnatomy;
  if (opts.anatomy !== undefined) {
    rawAnatomy = opts.anatomy;
  } else {
    const explicitPath = opts.anatomyPath ? path.resolve(opts.anatomyPath) : null;
    const candidatePath = explicitPath ?? path.join(rigDirAbs, 'anatomy.json');
    if (!fs.existsSync(candidatePath)) {
      if (explicitPath) {
        add(
          'INVALID_ANATOMY_JSON',
          'error',
          [],
          `Missing Phase 0 anatomy file: ${opts.anatomyPath}`,
          'Pass a valid --anatomy <path> pointing to a Phase 0 anatomy.json file, or remove the flag.'
        );
      }
      return;
    }
    try {
      rawAnatomy = JSON.parse(fs.readFileSync(candidatePath, 'utf-8'));
    } catch (err) {
      add(
        'INVALID_ANATOMY_JSON',
        'error',
        [],
        `Invalid JSON in anatomy declaration: ${err.message}`,
        'Fix the JSON syntax error in anatomy.json so it parses cleanly.'
      );
      return;
    }
  }

  const validation = validatePhase0Anatomy(rawAnatomy);
  if (!validation.ok) {
    for (const err of validation.errors) {
      add(
        'INVALID_ANATOMY_JSON',
        'error',
        [],
        `Invalid Phase 0 anatomy declaration (${err.field}): ${err.message}`,
        'Update anatomy.json to match Phase 0 schema 1 (schema: 1, mouthArchetype, optional proportion/jawDriven/bust/mouthBlepClosed/figureHeightM/expectedParts).',
        { field: err.field }
      );
    }
    return;
  }

  const anatomy = validation.normalized;
  if (anatomy.jawDriven === true && rig.jawMesh === undefined) {
    add(
      'ANATOMY_CONTRACT_MISMATCH',
      'warning',
      [],
      'Phase 0 anatomy declares jawDriven: true, but rig.json omits jawMesh',
      'Derive jawMesh with deriveJawMeshFromLandmarks(...) in scripts/rigkit/anatomy.mjs and write it to rig.json, or set jawDriven: false.',
      { jawDriven: true, hasJawMesh: false },
      { hasJawMesh: true }
    );
  }

  const visibleMouthIds = rig.parts
    .filter((p) => typeof p?.id === 'string' && p.id.startsWith('mouth_') && isPartVisible(p))
    .map((p) => p.id);

  if (anatomy.mouthArchetype === 'visor') {
    if (visibleMouthIds.length > 0) {
      add(
        'ANATOMY_CONTRACT_MISMATCH',
        'warning',
        visibleMouthIds,
        `Phase 0 anatomy declares mouthArchetype "visor", but rig.json has ${visibleMouthIds.length} visible mouth layer(s)`,
        'Remove or hide mouth_* layers for a visor rig, or update anatomy.mouthArchetype.',
        { mouthArchetype: 'visor', visibleMouthParts: visibleMouthIds.length },
        { visibleMouthParts: 0 }
      );
    }
    const openGain = rig.mouth?.openGain ?? 1;
    const formGain = rig.mouth?.formGain ?? 1;
    if (openGain > 0 || formGain > 0) {
      add(
        'ANATOMY_CONTRACT_MISMATCH',
        'warning',
        [],
        'Phase 0 anatomy declares mouthArchetype "visor", but rig.json leaves mouth openGain or formGain non-zero',
        'Derive rig.mouth via deriveMouthProfile("visor") so all mouth gains are 0.',
        { openGain, formGain },
        { openGain: 0, formGain: 0 }
      );
    }
  } else if (anatomy.mouthArchetype === 'slit') {
    const activeOpenIds = rig.parts
      .filter((p) => typeof p?.id === 'string' && isOpenMouthLayerId(p.id) && isPartVisible(p))
      .map((p) => p.id);
    if (activeOpenIds.length > 0) {
      add(
        'ANATOMY_CONTRACT_MISMATCH',
        'warning',
        activeOpenIds,
        `Phase 0 anatomy declares mouthArchetype "slit", but rig.json has visible open-mouth layer(s): ${activeOpenIds.join(', ')}`,
        'Remove or hide open-mouth cavity/teeth/tongue layers for a slit rig, or change anatomy.mouthArchetype.',
        { mouthArchetype: 'slit', activeOpenParts: activeOpenIds.length },
        { activeOpenParts: 0 }
      );
    }
  }

  if (anatomy.expectedParts) {
    const missing = anatomy.expectedParts.filter((id) => !rigPartIds.has(id));
    if (missing.length > 0) {
      add(
        'ANATOMY_CONTRACT_MISMATCH',
        'warning',
        missing,
        `Phase 0 anatomy expects ${missing.length} part(s) missing from rig.json: ${missing.join(', ')}`,
        'Register the missing parts in rig.json or remove them from anatomy.expectedParts.',
        { missingCount: missing.length },
        { missingCount: 0 }
      );
    }
  }

  const meta = getMouthArchetypeMeta(anatomy.mouthArchetype);
  if (!meta.validated) {
    add(
      'UNVALIDATED_MOUTH_ARCHETYPE',
      'note',
      [],
      `Phase 0 mouthArchetype "${anatomy.mouthArchetype}" uses unvalidated starting gains (${meta.note})`,
      'Run node scripts/qa/capture-motion.mjs --scenario speech,mouth-extremes and inspect the rendered mouth frames to confirm or tune rig.mouth gains.',
      { mouthArchetype: anatomy.mouthArchetype, validated: false }
    );
  }
}

function makeFinding(ruleId, severity, partIds, message, remediation, measured, expected) {
  const finding = { ruleId, severity, partIds, message };
  if (measured) finding.measured = measured;
  if (expected) finding.expected = expected;
  finding.remediation = remediation;
  return finding;
}

/**
 * Audit a Live2D rig directory (`rig.json` + referenced part textures) for layer overlap,
 * alpha dust, sclera interior pinholes, semantic naming/clipping pitfalls, framing, and VRAM/dimension budgets.
 * Returns `{ rigDir, ok, findings, metrics }`; each finding is
 * `{ ruleId, severity: 'error'|'warning'|'note', partIds, message, measured?, expected?, remediation }`.
 * Part paths resolve like the app's: web-root URLs for a rig inside `opts.publicDir` (default: the repo's
 * public/), rig-relative paths for a package-format rig anywhere else.
 */
export function auditRigDirectory(rigDir, opts = {}) {
  const cfg = { ...DEFAULT_AUDIT_OPTIONS, ...opts };
  const rigDirAbs = path.resolve(rigDir);
  const rigJsonPath = path.join(rigDirAbs, 'rig.json');

  const findings = [];
  const add = (...args) => findings.push(makeFinding(...args));
  const result = () => ({ rigDir, ok: !findings.some((f) => f.severity === 'error'), findings, metrics });
  const metrics = {
    canvasWidth: 0,
    canvasHeight: 0,
    partCount: 0,
    pngPartCount: 0,
    webpPartCount: 0,
    remotePartCount: 0,
    maxDim: 0,
    vramMipBytes: 0,
    eyeYRatio: null,
    overlapPairsChecked: 0,
  };

  if (!fs.existsSync(rigJsonPath)) {
    add(
      'MISSING_RIG_JSON',
      'error',
      [],
      'Missing rig.json in target directory',
      'Point the auditor at the directory that contains rig.json, or write rig.json there.'
    );
    return result();
  }

  let rig;
  try {
    rig = JSON.parse(fs.readFileSync(rigJsonPath, 'utf-8'));
  } catch (err) {
    add(
      'INVALID_RIG_JSON',
      'error',
      [],
      `Invalid JSON in rig.json: ${err.message}`,
      'Fix the JSON syntax error at the reported position so rig.json parses.'
    );
    return result();
  }

  const schema = rig.schema === 2 ? 2 : 1;
  const canvasWidth = Number(rig.canvasWidth);
  const canvasHeight = Number(rig.canvasHeight);
  if (!Number.isFinite(canvasWidth) || canvasWidth <= 0 || !Number.isFinite(canvasHeight) || canvasHeight <= 0) {
    add(
      'INVALID_CANVAS_DIMENSIONS',
      'error',
      [],
      `Invalid canvas dimensions in rig.json (${rig.canvasWidth}x${rig.canvasHeight})`,
      'Set canvasWidth and canvasHeight in rig.json to the positive pixel size of the source canvas.',
      { canvasWidth: rig.canvasWidth ?? null, canvasHeight: rig.canvasHeight ?? null }
    );
    return result();
  }

  if (!Array.isArray(rig.parts)) {
    add(
      'INVALID_RIG_PARTS',
      'error',
      [],
      'rig.json is missing a parts array',
      'Add a "parts" array to rig.json with one entry per layer.'
    );
    return result();
  }

  metrics.canvasWidth = canvasWidth;
  metrics.canvasHeight = canvasHeight;
  metrics.partCount = rig.parts.length;

  // Eye vertical framing check (mobile drawer clearance advisory)
  const eyeLY = resolveCanvasY(rig.eyeLCenter, schema, canvasHeight);
  const eyeRY = resolveCanvasY(rig.eyeRCenter, schema, canvasHeight);
  if (eyeLY !== null && eyeRY !== null) {
    const eyeYRatio = ((eyeLY + eyeRY) * 0.5) / canvasHeight;
    metrics.eyeYRatio = Number(eyeYRatio.toFixed(4));
    if (eyeYRatio < cfg.eyeYMinRatio || eyeYRatio > cfg.eyeYMaxRatio) {
      add(
        'EYE_FRAMING_OUT_OF_RANGE',
        'warning',
        [],
        `Eye vertical framing ratio ${eyeYRatio.toFixed(3)} is outside [${cfg.eyeYMinRatio.toFixed(2)}, ${cfg.eyeYMaxRatio.toFixed(2)}] ` +
          '(may clip head or sink behind mobile drawer)',
        'Pad or crop the canvas vertically so the eye centers land inside the expected ratio of canvasHeight, then shift every bounds, pivot, and center by the same offset.',
        { eyeYRatio: metrics.eyeYRatio },
        { eyeYRatio: { min: cfg.eyeYMinRatio, max: cfg.eyeYMaxRatio } }
      );
    }
  }

  const rigPartIds = new Set(rig.parts.map((part) => part?.id));

  auditMouthProfile(rig, add);
  auditAnatomyContract(rig, rigDirAbs, rigPartIds, opts, add);

  const gridW = Math.max(16, Math.min(cfg.gridWidth, Math.round(canvasWidth)));
  const gridH = Math.max(16, Math.round((canvasHeight / canvasWidth) * gridW));
  const minOverlapArea = Math.max(4, Math.floor(gridW * gridH * 0.0002));

  const seenPngFiles = new Set();
  const decodedCache = new Map();
  const projectedParts = [];
  let rawVramMipBytes = 0;

  for (const part of rig.parts) {
    const partId = typeof part?.id === 'string' && part.id ? part.id : '<unknown>';

    if (part && typeof part === 'object') {
      const unknownKeys = Object.keys(part).filter((k) => !KNOWN_RIG_PART_KEYS.has(k));
      if (unknownKeys.length > 0) {
        add(
          'UNKNOWN_PART_KEY',
          'warning',
          [partId],
          `Part "${partId}" has unknown rig.json key(s) ignored by parseRig: ${unknownKeys.join(', ')}`,
          `Remove dead/typo key(s) (${unknownKeys.join(', ')}) from "${partId}" or replace them with supported declarative fields.`,
          { unknownKeys },
          { allowedKeys: [...KNOWN_RIG_PART_KEYS] }
        );
      }
    }

    if (typeof part?.clipBy === 'string' && !rigPartIds.has(part.clipBy)) {
      add(
        'CLIPBY_TARGET_MISSING',
        'error',
        [partId, part.clipBy],
        `Part "${partId}" is clipped by "${part.clipBy}", which is not a part in this rig, so "${partId}" is never drawn`,
        `Set "clipBy" on "${partId}" to the id of an existing mask part, or remove "clipBy" to draw it unclipped.`
      );
    }

    // Semantic checks on metadata (independent of texture format)
    if (partId.includes('teeth_upper') && typeof part.clipBy === 'string' && part.clipBy.includes('mouth_cavity')) {
      add(
        'TEETH_UPPER_CLIPPED',
        'warning',
        [partId],
        `Part "${partId}" is clipped by "${part.clipBy}"; overhanging upper teeth tips will get clipped`,
        `Remove "clipBy" from "${partId}" so the tooth tips can overhang the mouth cavity.`
      );
    }

    if (
      partId.startsWith('prop_') &&
      partId.includes('hat') &&
      !/(?:^|[_-])hat(?:[_-]|\d|$)/.test(partId) &&
      !part.attach
    ) {
      add(
        'PROP_HAT_SUBSTRING',
        'warning',
        [partId],
        `Prop "${partId}" contains non-word-boundary "hat" substring (matches PROP_HEAD in partRole.ts); rename or set explicit "attach"`,
        `Rename "${partId}" so "hat" is not a substring of another word, or set an explicit "attach" on the part.`
      );
    }

    if (partId.startsWith('pendant_') && part.grip === undefined && part.attach === undefined) {
      add(
        'PENDANT_WITHOUT_GRIP',
        'error',
        [partId],
        `Part "${partId}" uses the pendant_* prefix without a grip, so it loads as a regular part instead of a hanging pendant`,
        `Add "grip": { "part": "<target part id>", "at": [x, y] } to "${partId}" with the hinge point in canvas px, or rename the part without the pendant_ prefix.`
      );
    }

    if (partId.startsWith('cat_ear') && part.glowOverlay !== true && part.ledGlow !== false) {
      add(
        'CAT_EAR_LED_GLOW',
        'note',
        [partId],
        `Part "${partId}" will trigger procedural cat-ear LED glow unless ledGlow: false or a head_fin_* ID is used.`,
        `Set "ledGlow": false on "${partId}" if the LED glow is not wanted.`
      );
    }

    const resolved = resolvePartFile({ rigFile: rigJsonPath, src: part.src, publicDir: opts.publicDir ?? REPO_PUBLIC_DIR });
    if (resolved.kind === 'remote') {
      metrics.remotePartCount++;
      continue;
    }
    if (resolved.kind === 'unsafe') {
      add(
        'INVALID_PART_SRC',
        'error',
        [partId],
        `Invalid or unsafe part src on "${partId}": ${String(part.src)}`,
        `Set "src" on "${partId}" to a relative path inside the rig directory such as ./parts/${partId}.png, without "..", backslashes, or an absolute path.`,
        { src: part.src ?? null }
      );
      continue;
    }
    if (resolved.kind === 'missing') {
      add(
        'MISSING_PART_FILE',
        'error',
        [partId],
        `Missing texture file for part "${partId}": ${resolved.cleanSrc}`,
        `Write the texture for "${partId}" to ${resolved.cleanSrc} or point "src" at an existing file under parts/.`,
        { src: resolved.cleanSrc }
      );
      continue;
    }

    const ext = path.extname(resolved.filePath).toLowerCase();
    if (ext === '.webp') {
      metrics.webpPartCount++;
      continue;
    }

    if (ext !== '.png') {
      add(
        'NON_PNG_SKIPPED',
        'note',
        [partId],
        `Skipped pixel inspection for non-PNG part "${partId}" (${ext || 'no extension'}).`,
        `Export "${partId}" as .png or .webp so the loader and the pixel checks accept it.`,
        { ext: ext || null }
      );
      continue;
    }

    let png = decodedCache.get(resolved.filePath);
    if (!png) {
      try {
        png = PNG.sync.read(fs.readFileSync(resolved.filePath));
        decodedCache.set(resolved.filePath, png);
      } catch (err) {
        add(
          'CORRUPT_PNG',
          'error',
          [partId],
          `Failed to decode PNG for part "${partId}": ${err.message}`,
          `Re-export the texture of "${partId}" as a valid RGBA PNG.`
        );
        continue;
      }
    }

    metrics.pngPartCount++;

    if (!seenPngFiles.has(resolved.filePath)) {
      seenPngFiles.add(resolved.filePath);
      const partMaxDim = Math.max(png.width, png.height);
      if (partMaxDim > metrics.maxDim) metrics.maxDim = partMaxDim;

      if (png.width > cfg.maxPartDimHard || png.height > cfg.maxPartDimHard) {
        add(
          'PART_DIM_EXCEEDED',
          'error',
          [partId],
          `Part "${partId}" texture is ${png.width}x${png.height} (hard limit: ${cfg.maxPartDimHard}px)`,
          `Downscale the texture of "${partId}" so neither side exceeds ${cfg.maxPartDimHard}px and keep its "bounds" unchanged.`,
          { width: png.width, height: png.height },
          { width: { max: cfg.maxPartDimHard }, height: { max: cfg.maxPartDimHard } }
        );
      }

      rawVramMipBytes += (png.width * png.height * 4 * 4) / 3;
    }

    // Stray alpha dust check
    const dust = inspectAlphaDust(png, cfg.dustThreshold);
    const hasDenseDust = dust.dustCount >= cfg.dustPixelWarn && dust.dustRatio >= cfg.dustRatioWarn;
    if ((dust.dustCount > 0 && !dust.hasClean) || dust.inflatePx >= cfg.dustInflateWarnPx || hasDenseDust) {
      add(
        'ALPHA_DUST',
        'warning',
        [partId],
        `Part "${partId}" has ${dust.dustCount} stray alpha-dust pixel(s) (${(dust.dustRatio * 100).toFixed(1)}%, alpha 1..${cfg.dustThreshold})` +
          (dust.inflatePx > 0 ? ` inflating bounds by ${dust.inflatePx}px` : ''),
        `Re-register "${partId}" with registerPart({ ..., cleanDust: true }) (or zero every pixel with alpha 1..${cfg.dustThreshold}) and re-crop to the remaining opaque pixels.`,
        {
          dustCount: dust.dustCount,
          dustRatio: Number(dust.dustRatio.toFixed(4)),
          inflatePx: dust.inflatePx,
          dustAlphaMax: cfg.dustThreshold,
        },
        { dustCount: 0, inflatePx: 0 }
      );
    }

    // Sclera interior pinhole check
    if (/(?:^|_)sclera(?:$|_)/i.test(partId)) {
      const pinholeCount = countEnclosedScleraPinholes(png, cfg.scleraAlphaThreshold);
      if (pinholeCount > 0) {
        add(
          'SCLERA_PINHOLE',
          'warning',
          [partId],
          `Sclera part "${partId}" has ${pinholeCount} enclosed interior transparent pixel(s) ` +
            `(alpha < ${cfg.scleraAlphaThreshold}) that can punch holes through clipBy iris/highlight layers`,
          `Regenerate "${partId}" via NB3 so the sclera interior stays opaque with no pinholes (alpha >= ${cfg.scleraAlphaThreshold}): ` +
            `python3 scripts/nb3-batch-split/batch_split.py <master> --out <dir> --part ${partId} ` +
            `--prompt "Complete solid opaque sclera with no interior holes; match original shading."`,
          { pinholeCount, alphaMin: cfg.scleraAlphaThreshold },
          { pinholeCount: 0 }
        );
      }
    }

    // Project visible part into comparison grid for duplicate-overlap audit
    const isVisible = part.visible !== false && (part.opacity === undefined || Number(part.opacity) > 0);
    if (
      isVisible &&
      part.bounds &&
      Number.isFinite(part.bounds.x) &&
      Number.isFinite(part.bounds.y) &&
      Number.isFinite(part.bounds.w) &&
      Number.isFinite(part.bounds.h) &&
      part.bounds.w > 0 &&
      part.bounds.h > 0
    ) {
      const proj = projectPartToGrid(
        png,
        part.bounds,
        canvasWidth,
        canvasHeight,
        gridW,
        gridH,
        cfg.alphaMaskThreshold
      );
      if (proj && proj.area >= minOverlapArea) {
        projectedParts.push({ part, proj });
      }
    }
  }

  // Pairwise duplicate / unseparated overlap check
  for (let i = 0; i < projectedParts.length; i++) {
    const a = projectedParts[i];
    for (let j = i + 1; j < projectedParts.length; j++) {
      const b = projectedParts[j];
      if (!shouldCompareOverlapPair(a.part, b.part)) continue;
      metrics.overlapPairsChecked++;

      const overlap = measureGridOverlap(a.proj, b.proj);
      if (!overlap) continue;
      if (
        overlap.overlapRatio >= cfg.overlapWarn &&
        overlap.meanRgbDiff < cfg.rgbDiffMax &&
        (overlap.lumCorr === null || overlap.lumCorr >= cfg.lumCorrWarn)
      ) {
        const zA = Number(a.part.zIndex) || 0;
        const zB = Number(b.part.zIndex) || 0;
        const lower = zA <= zB ? a.part.id : b.part.id;
        const upper = lower === a.part.id ? b.part.id : a.part.id;
        const corrText = overlap.lumCorr === null ? 'n/a (flat fill)' : overlap.lumCorr.toFixed(2);
        add(
          'DUPLICATE_OVERLAP_PAIR',
          'warning',
          [a.part.id, b.part.id],
          `High-overlap similar layer pair "${a.part.id}" <-> "${b.part.id}": ` +
            `${(overlap.overlapRatio * 100).toFixed(1)}% overlap, mean RGB diff ${overlap.meanRgbDiff.toFixed(1)}, ` +
            `luminance correlation ${corrText} (possible unseparated duplicate causing ghosting during sway)`,
          `Regenerate "${lower}" via NB3 with "${upper}" removed (or delete one part if both are the same element): ` +
            `python3 scripts/nb3-batch-split/batch_split.py <master> --out <dir> --part ${lower} ` +
            `--prompt "Remove ${upper} completely and paint continuous ${lower} texture underneath."`,
          {
            overlapRatio: Number(overlap.overlapRatio.toFixed(4)),
            largeOverlapRatio: Number(overlap.largeOverlapRatio.toFixed(4)),
            meanRgbDiff: Number(overlap.meanRgbDiff.toFixed(2)),
            lumCorr: overlap.lumCorr === null ? null : Number(overlap.lumCorr.toFixed(4)),
            intersection: overlap.intersection,
            minArea: overlap.minArea,
          },
          { lumCorr: { max: cfg.lumCorrWarn }, overlapRatio: { max: cfg.overlapWarn } }
        );
      }
    }
  }

  // Pack VRAM budget check
  metrics.vramMipBytes = Math.round(rawVramMipBytes);
  if (metrics.vramMipBytes > cfg.packVramHardBytes) {
    add(
      'PACK_VRAM_HARD',
      'error',
      [],
      `Estimated mipmapped VRAM ${formatMiB(metrics.vramMipBytes)} exceeds hard limit ${formatMiB(cfg.packVramHardBytes)}`,
      `Downscale the largest part textures or crop their transparent margins until estimated VRAM is under ${formatMiB(cfg.packVramHardBytes)}.`,
      { vramMipBytes: metrics.vramMipBytes },
      { vramMipBytes: { max: cfg.packVramHardBytes } }
    );
  } else if (metrics.vramMipBytes > cfg.packVramWarnBytes) {
    add(
      'PACK_VRAM_WARN',
      'warning',
      [],
      `Estimated mipmapped VRAM ${formatMiB(metrics.vramMipBytes)} exceeds advisory threshold ${formatMiB(cfg.packVramWarnBytes)}`,
      `Downscale the largest part textures or crop their transparent margins until estimated VRAM is under ${formatMiB(cfg.packVramWarnBytes)}.`,
      { vramMipBytes: metrics.vramMipBytes },
      { vramMipBytes: { max: cfg.packVramWarnBytes } }
    );
  }

  return result();
}

function parseCliArgs(argv) {
  let rigDir = null;
  let jsonMode = false;
  let overlapWarn;
  let anatomyPath;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--json') {
      jsonMode = true;
    } else if (arg === '--overlap-warn') {
      const next = argv[++i];
      const val = Number(next);
      if (!Number.isFinite(val) || val <= 0 || val > 1) {
        throw new Error(`Invalid --overlap-warn value "${next}": expected number in (0, 1]`);
      }
      overlapWarn = val;
    } else if (arg === '--anatomy') {
      const next = argv[++i];
      if (!next) {
        throw new Error('Missing path after --anatomy');
      }
      anatomyPath = next;
    } else if (!arg.startsWith('-') && !rigDir) {
      rigDir = arg;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  if (!rigDir) {
    throw new Error('Usage: node scripts/rigkit/audit-layers.mjs <rigDir> [--json] [--overlap-warn 0.35] [--anatomy <path>]');
  }
  return { rigDir, jsonMode, overlapWarn, anatomyPath };
}

function runCli() {
  let parsed;
  try {
    parsed = parseCliArgs(process.argv.slice(2));
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }

  const opts = {};
  if (parsed.overlapWarn !== undefined) opts.overlapWarn = parsed.overlapWarn;
  if (parsed.anatomyPath !== undefined) opts.anatomyPath = parsed.anatomyPath;
  const result = auditRigDirectory(parsed.rigDir, opts);

  if (parsed.jsonMode) {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    process.exit(result.ok ? 0 : 1);
  }

  const { metrics } = result;
  console.log(
    `Layer audit (${parsed.rigDir}): ${metrics.partCount} part(s) ` +
      `(${metrics.pngPartCount} PNG, ${metrics.webpPartCount} WebP), ` +
      `canvas ${metrics.canvasWidth}x${metrics.canvasHeight}, ` +
      `maxDim ${metrics.maxDim}px, VRAM(mip) ${formatMiB(metrics.vramMipBytes)}, ` +
      `eyeYRatio ${metrics.eyeYRatio ?? 'n/a'}.`
  );
  const counts = { error: 0, warning: 0, note: 0 };
  const label = { error: 'FAIL', warning: 'WARN', note: 'NOTE' };
  const stream = { error: console.error, warning: console.warn, note: console.log };
  for (const severity of ['note', 'warning', 'error']) {
    for (const f of result.findings) {
      if (f.severity !== severity) continue;
      counts[severity]++;
      stream[severity](`${label[severity]} [${f.ruleId}]: ${f.message}\n  fix: ${f.remediation}`);
    }
  }
  if (!result.ok) {
    console.error(`Layer audit FAILED (${counts.error} error(s), ${counts.warning} warning(s)).`);
    process.exit(1);
  }
  console.log(`PASS: Layer audit passed (0 errors, ${counts.warning} warning(s), ${counts.note} note(s)).`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  runCli();
}
