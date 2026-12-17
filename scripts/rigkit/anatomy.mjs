import { MOUTH_PROFILE_RANGES } from '../../src/engine/mouthProfile.ts';
import {
  CHAIN_DAMPING_RATIO_RANGE,
  CHAIN_FREQUENCY_RANGE_HZ,
  PHYSICS_CHAIN_NAMES,
} from '../../src/engine/physicsChains.ts';

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function roundTo(v, digits = 3) {
  const f = 10 ** digits;
  return Math.round(v * f) / f;
}

function isPlainObject(v) {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

// Fundamental of a uniform flexible chain hanging from a fixed point: ω = (j₀,₁ / 2)·√(g/L), where
// j₀,₁ ≈ 2.4048 is the first zero of the Bessel function J₀ (Bernoulli/Euler). A strand's mass is spread
// along its length, so it swings faster than a point-mass pendulum of the same length (factor 1 there).
const HANGING_CHAIN_MODE_FACTOR = 2.404825557695773 / 2;
const GRAVITY_M_S2 = 9.81;

/**
 * Suggested rig.json `physics.chains.<name>.frequencyHz` for a strand of the given drawn length, by
 * scaling the drawing to a real figure height and treating the strand as a hanging chain.
 */
export function suggestChainFrequency({ strandLengthPx, figureHeightPx, figureHeightM = 1.6 }) {
  for (const [name, v] of [
    ['strandLengthPx', strandLengthPx],
    ['figureHeightPx', figureHeightPx],
    ['figureHeightM', figureHeightM],
  ]) {
    if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) {
      throw new Error(`suggestChainFrequency: ${name} must be a positive number`);
    }
  }
  const lengthM = (strandLengthPx / figureHeightPx) * figureHeightM;
  return (HANGING_CHAIN_MODE_FACTOR * Math.sqrt(GRAVITY_M_S2 / lengthM)) / (2 * Math.PI);
}

export const MOUTH_ARCHETYPES = Object.freeze(['humanoid', 'muzzle', 'beak', 'slit', 'visor']);

export const PROPORTION_PRESETS = Object.freeze(['standard', 'compact', 'chibi', 'expressive']);

const PROPORTION_HEAD_RANGES = Object.freeze({
  standard: Object.freeze({ x: 1, y: 1, z: 1 }),
  compact: Object.freeze({ x: 0.85, y: 0.88, z: 0.92 }),
  chibi: Object.freeze({ x: 0.72, y: 0.75, z: 0.85 }),
  expressive: Object.freeze({ x: 1.15, y: 1.1, z: 1.1 }),
});

const ARCHETYPE_PROFILES = Object.freeze({
  humanoid: Object.freeze({
    hingeV: 0.24,
    openGain: 1,
    formGain: 1,
    roundGain: 1,
    pressGain: 1,
    shiftGain: 1,
    pxScale: 1,
    fallbackJawGain: 1,
  }),
  muzzle: Object.freeze({
    hingeV: 0.05,
    openGain: 1.3,
    formGain: 0.6,
    roundGain: 0.3,
    pressGain: 0.5,
    shiftGain: 1,
    pxScale: 1,
    fallbackJawGain: 0,
  }),
  beak: Object.freeze({
    hingeV: 0.5,
    openGain: 0.6,
    formGain: 0,
    roundGain: 0,
    pressGain: 0,
    shiftGain: 1,
    pxScale: 1,
    fallbackJawGain: 0.3,
  }),
  slit: Object.freeze({
    hingeV: 0.24,
    openGain: 0,
    formGain: 0.6,
    roundGain: 0,
    pressGain: 0.5,
    shiftGain: 1,
    pxScale: 1,
    fallbackJawGain: 0,
  }),
  visor: Object.freeze({
    hingeV: 0.24,
    openGain: 0,
    formGain: 0,
    roundGain: 0,
    pressGain: 0,
    shiftGain: 0,
    pxScale: 1,
    fallbackJawGain: 0,
  }),
});

/**
 * Out-of-band archetype provenance metadata (kept outside rig.json so rig.json stays pure numeric).
 * Only `humanoid` is measured on bundled packs; every other archetype is an unvalidated starting point.
 */
export const MOUTH_ARCHETYPE_META = Object.freeze({
  humanoid: Object.freeze({
    archetype: 'humanoid',
    validated: true,
    note: 'measured baseline across bundled humanoid packs',
    recommendedLayers: Object.freeze([
      'mouth_cavity',
      'mouth_teeth',
      'mouth_tongue',
      'mouth_lip_open',
      'mouth_pout',
      'mouth_closed',
    ]),
    jawDrivenDefault: false,
  }),
  muzzle: Object.freeze({
    archetype: 'muzzle',
    validated: false,
    note: 'unvalidated starting point; verify with capture-motion',
    recommendedLayers: Object.freeze(['mouth_cavity', 'mouth_teeth', 'mouth_closed']),
    jawDrivenDefault: true,
  }),
  beak: Object.freeze({
    archetype: 'beak',
    validated: false,
    note: 'unvalidated starting point; verify with capture-motion',
    recommendedLayers: Object.freeze(['mouth_cavity', 'mouth_closed']),
    jawDrivenDefault: false,
  }),
  slit: Object.freeze({
    archetype: 'slit',
    validated: false,
    note: 'unvalidated starting point; verify with capture-motion',
    recommendedLayers: Object.freeze(['mouth_closed']),
    jawDrivenDefault: false,
  }),
  visor: Object.freeze({
    archetype: 'visor',
    validated: false,
    note: 'unvalidated starting point; verify with capture-motion',
    recommendedLayers: Object.freeze([]),
    jawDrivenDefault: false,
  }),
});

function assertMouthArchetype(archetype) {
  if (typeof archetype !== 'string' || !(archetype in ARCHETYPE_PROFILES)) {
    throw new Error(
      `Unknown mouth archetype "${String(archetype)}" (expected one of: ${MOUTH_ARCHETYPES.join(', ')})`
    );
  }
}

/** Return out-of-band provenance and recommended-layer metadata for a mouth archetype. */
export function getMouthArchetypeMeta(archetype) {
  assertMouthArchetype(archetype);
  const meta = MOUTH_ARCHETYPE_META[archetype];
  return {
    archetype: meta.archetype,
    validated: meta.validated,
    note: meta.note,
    recommendedLayers: [...meta.recommendedLayers],
    jawDrivenDefault: meta.jawDrivenDefault,
  };
}

/**
 * Emit a pure numeric `RigMouthProfile` for `rig.json` from a named archetype.
 * Never attaches species names or metadata strings to the returned object.
 * When `hasJawMesh` is true, omits `fallbackJawGain` so `audit-layers.mjs` stays free of
 * `MOUTH_FALLBACK_JAW_WITH_JAW_MESH` warnings.
 */
export function deriveMouthProfile(
  archetype,
  { mouthWidthPx, referenceMouthWidthPx = 32, hasJawMesh = false } = {}
) {
  assertMouthArchetype(archetype);
  const base = ARCHETYPE_PROFILES[archetype];
  const profile = { ...base };

  if (mouthWidthPx !== undefined) {
    if (typeof mouthWidthPx !== 'number' || !Number.isFinite(mouthWidthPx) || mouthWidthPx <= 0) {
      throw new Error('deriveMouthProfile: mouthWidthPx must be a positive number');
    }
    if (
      typeof referenceMouthWidthPx !== 'number' ||
      !Number.isFinite(referenceMouthWidthPx) ||
      referenceMouthWidthPx <= 0
    ) {
      throw new Error('deriveMouthProfile: referenceMouthWidthPx must be a positive number');
    }
    if (archetype !== 'visor') {
      const range = MOUTH_PROFILE_RANGES.pxScale;
      profile.pxScale = roundTo(clamp(mouthWidthPx / referenceMouthWidthPx, 0.25, range.max), 3);
    }
  }

  if (hasJawMesh) {
    delete profile.fallbackJawGain;
  }

  return profile;
}

/**
 * Derive a pure numeric `rig.json` `headRange` multiplier from a proportion preset
 * (`standard`, `compact`, `chibi`, `expressive`) or a numeric `headToBodyRatio` in `(0, 1)`.
 */
export function deriveHeadRange({ proportion = 'standard', headToBodyRatio } = {}) {
  if (headToBodyRatio !== undefined) {
    if (
      typeof headToBodyRatio !== 'number' ||
      !Number.isFinite(headToBodyRatio) ||
      headToBodyRatio <= 0 ||
      headToBodyRatio >= 1
    ) {
      throw new Error('deriveHeadRange: headToBodyRatio must be a finite number in (0, 1)');
    }
    // 6-head anime (~0.165) maps near 1.0; 2.5-head chibi (~0.38) maps near 0.72.
    const t = clamp((headToBodyRatio - 0.165) / (0.38 - 0.165), -0.35, 1.25);
    return {
      x: roundTo(clamp(1 - 0.28 * t, 0.2, 1.5), 2),
      y: roundTo(clamp(1 - 0.25 * t, 0.2, 1.5), 2),
      z: roundTo(clamp(1 - 0.15 * t, 0.2, 1.5), 2),
    };
  }
  if (typeof proportion !== 'string' || !(proportion in PROPORTION_HEAD_RANGES)) {
    throw new Error(
      `Unknown proportion "${String(proportion)}" (expected one of: ${PROPORTION_PRESETS.join(', ')})`
    );
  }
  return { ...PROPORTION_HEAD_RANGES[proportion] };
}

/**
 * Derive a pure numeric `rig.json` `jawMesh` config from canvas-space `faceBounds` and `mouthCenter`.
 * Guarantees every field stays inside `parseRigManifest` bounds:
 * `dropPx in [0, 80]`, `pivotY in [0, canvasHeight]`, `width in [20, canvasWidth]`,
 * `bottomY in (pivotY, canvasHeight]`.
 */
export function deriveJawMeshFromLandmarks({
  faceBounds,
  mouthCenter,
  anatomy = {},
  canvasWidth,
  canvasHeight,
} = {}) {
  if (
    !isPlainObject(faceBounds) ||
    !Number.isFinite(faceBounds.x) ||
    !Number.isFinite(faceBounds.y) ||
    !Number.isFinite(faceBounds.w) ||
    !Number.isFinite(faceBounds.h) ||
    faceBounds.w <= 0 ||
    faceBounds.h <= 0
  ) {
    throw new Error('deriveJawMeshFromLandmarks: faceBounds must be finite { x, y, w > 0, h > 0 }');
  }
  if (
    !Array.isArray(mouthCenter) ||
    mouthCenter.length < 2 ||
    !Number.isFinite(mouthCenter[0]) ||
    !Number.isFinite(mouthCenter[1])
  ) {
    throw new Error('deriveJawMeshFromLandmarks: mouthCenter must be a finite [x, y] pair');
  }

  const archetype = anatomy?.mouthArchetype ?? 'humanoid';
  assertMouthArchetype(archetype);

  const maxW = Number.isFinite(canvasWidth) && canvasWidth > 0 ? canvasWidth : Math.max(faceBounds.x + faceBounds.w, 20);
  const maxH = Number.isFinite(canvasHeight) && canvasHeight > 0 ? canvasHeight : faceBounds.y + faceBounds.h;

  const dropFactor =
    archetype === 'muzzle'
      ? 0.085
      : archetype === 'beak'
        ? 0.06
        : archetype === 'slit' || archetype === 'visor'
          ? 0
          : 0.055;
  const widthFactor = archetype === 'muzzle' ? 0.75 : archetype === 'beak' ? 0.45 : 0.65;
  const pivotLead = archetype === 'muzzle' ? 0.07 : 0.04;

  const faceBottomY = clamp(faceBounds.y + faceBounds.h, 2, maxH);
  const rawPivotY = mouthCenter[1] - faceBounds.h * pivotLead;
  const pivotY = roundTo(clamp(rawPivotY, Math.max(0, faceBounds.y), faceBottomY - 2), 2);
  const bottomY = roundTo(clamp(Math.max(faceBottomY, pivotY + 2), pivotY + 1, maxH), 2);
  const width = roundTo(clamp(faceBounds.w * widthFactor, Math.min(20, maxW), maxW), 2);
  const dropPx = dropFactor === 0 ? 0 : roundTo(clamp(faceBounds.h * dropFactor, 4, 80), 2);

  return { dropPx, pivotY, width, bottomY };
}

const PHASE0_ALLOWED_KEYS = new Set([
  'schema',
  'proportion',
  'mouthArchetype',
  'jawDriven',
  'bust',
  'mouthBlepClosed',
  'figureHeightM',
  'expectedParts',
]);

/**
 * Validate a Phase 0 machine-checkable anatomy declaration (`anatomy.json`).
 * Returns `{ ok, errors, normalized }`.
 */
export function validatePhase0Anatomy(raw) {
  const errors = [];
  if (!isPlainObject(raw)) {
    return {
      ok: false,
      errors: [{ field: '$', message: 'anatomy declaration must be a JSON object' }],
      normalized: null,
    };
  }

  for (const key of Object.keys(raw)) {
    if (!PHASE0_ALLOWED_KEYS.has(key)) {
      errors.push({
        field: key,
        message: `unknown anatomy declaration key "${key}" (allowed: ${[...PHASE0_ALLOWED_KEYS].join(', ')})`,
      });
    }
  }

  if (raw.schema !== 1) {
    errors.push({ field: 'schema', message: `anatomy.schema must be 1 (got ${JSON.stringify(raw.schema)})` });
  }

  const proportion = raw.proportion === undefined ? 'standard' : raw.proportion;
  if (typeof proportion !== 'string' || !PROPORTION_PRESETS.includes(proportion)) {
    errors.push({
      field: 'proportion',
      message: `anatomy.proportion must be one of: ${PROPORTION_PRESETS.join(', ')}`,
    });
  }

  if (typeof raw.mouthArchetype !== 'string' || !MOUTH_ARCHETYPES.includes(raw.mouthArchetype)) {
    errors.push({
      field: 'mouthArchetype',
      message: `anatomy.mouthArchetype must be one of: ${MOUTH_ARCHETYPES.join(', ')}`,
    });
  }

  const defaultJawDriven =
    typeof raw.mouthArchetype === 'string' && raw.mouthArchetype in MOUTH_ARCHETYPE_META
      ? MOUTH_ARCHETYPE_META[raw.mouthArchetype].jawDrivenDefault
      : false;
  const jawDriven = raw.jawDriven === undefined ? defaultJawDriven : raw.jawDriven;
  if (typeof jawDriven !== 'boolean') {
    errors.push({ field: 'jawDriven', message: 'anatomy.jawDriven must be a boolean' });
  }

  if (raw.bust !== undefined && typeof raw.bust !== 'boolean') {
    errors.push({ field: 'bust', message: 'anatomy.bust must be a boolean' });
  }

  if (raw.mouthBlepClosed !== undefined && typeof raw.mouthBlepClosed !== 'boolean') {
    errors.push({ field: 'mouthBlepClosed', message: 'anatomy.mouthBlepClosed must be a boolean' });
  }

  const figureHeightM = raw.figureHeightM === undefined ? 1.6 : raw.figureHeightM;
  if (typeof figureHeightM !== 'number' || !Number.isFinite(figureHeightM) || figureHeightM < 0.3 || figureHeightM > 4) {
    errors.push({
      field: 'figureHeightM',
      message: 'anatomy.figureHeightM must be a finite number in [0.3, 4]',
    });
  }

  let expectedParts;
  if (raw.expectedParts !== undefined) {
    if (
      !Array.isArray(raw.expectedParts) ||
      !raw.expectedParts.every((id) => typeof id === 'string' && id.trim().length > 0)
    ) {
      errors.push({
        field: 'expectedParts',
        message: 'anatomy.expectedParts must be an array of non-empty part ID strings',
      });
    } else {
      expectedParts = [...raw.expectedParts];
    }
  }

  if (errors.length > 0) {
    return { ok: false, errors, normalized: null };
  }

  return {
    ok: true,
    errors: [],
    normalized: {
      schema: 1,
      proportion,
      mouthArchetype: raw.mouthArchetype,
      jawDriven,
      ...(raw.bust !== undefined ? { bust: raw.bust } : {}),
      ...(raw.mouthBlepClosed !== undefined ? { mouthBlepClosed: raw.mouthBlepClosed } : {}),
      figureHeightM,
      ...(expectedParts !== undefined ? { expectedParts } : {}),
    },
  };
}

const VALID_CHAIN_SET = new Set(PHYSICS_CHAIN_NAMES);

/**
 * Derive a ready-to-merge `rig.json` patch (pure numeric fields, zero species enums) plus
 * out-of-band provenance metadata from a Phase 0 anatomy declaration and measured canvas landmarks.
 */
export function derivePhase0RigPatch(declaration, landmarks = {}) {
  const validation = validatePhase0Anatomy(declaration);
  if (!validation.ok) {
    const details = validation.errors.map((e) => `${e.field}: ${e.message}`).join('; ');
    throw new Error(`Invalid Phase 0 anatomy declaration: ${details}`);
  }
  const anatomy = validation.normalized;
  if (!isPlainObject(landmarks)) {
    throw new Error('derivePhase0RigPatch: landmarks must be an object');
  }

  const rigPatch = {};

  const headRange = deriveHeadRange({
    proportion: anatomy.proportion,
    headToBodyRatio: landmarks.headToBodyRatio,
  });
  if (headRange.x !== 1 || headRange.y !== 1 || headRange.z !== 1) {
    rigPatch.headRange = headRange;
  }

  const hasJawMesh = anatomy.jawDriven === true;
  if (hasJawMesh) {
    rigPatch.jawMesh = deriveJawMeshFromLandmarks({
      faceBounds: landmarks.faceBounds,
      mouthCenter: landmarks.mouthCenter,
      anatomy,
      canvasWidth: landmarks.canvasWidth,
      canvasHeight: landmarks.canvasHeight,
    });
  }

  const mouthWidthPx =
    landmarks.mouthBounds && Number.isFinite(landmarks.mouthBounds.w) && landmarks.mouthBounds.w > 0
      ? landmarks.mouthBounds.w
      : landmarks.mouthWidthPx;

  rigPatch.mouth = deriveMouthProfile(anatomy.mouthArchetype, {
    mouthWidthPx,
    referenceMouthWidthPx: landmarks.referenceMouthWidthPx,
    hasJawMesh,
  });

  if (anatomy.bust === false) {
    rigPatch.bust = false;
  }
  if (anatomy.mouthBlepClosed === true) {
    rigPatch.mouthBlepClosed = true;
  }

  const physicsHints = {};
  if (landmarks.strands !== undefined) {
    if (!isPlainObject(landmarks.strands)) {
      throw new Error('derivePhase0RigPatch: landmarks.strands must be an object keyed by physics chain name');
    }
    const figureHeightPx =
      landmarks.figureHeightPx ??
      (Number.isFinite(landmarks.canvasHeight) && landmarks.canvasHeight > 0 ? landmarks.canvasHeight * 0.9 : null);
    if (!Number.isFinite(figureHeightPx) || figureHeightPx <= 0) {
      throw new Error(
        'derivePhase0RigPatch: landmarks.figureHeightPx (or canvasHeight) is required when landmarks.strands is set'
      );
    }
    const chains = {};
    const [minHz, maxHz] = CHAIN_FREQUENCY_RANGE_HZ;
    const [minZeta, maxZeta] = CHAIN_DAMPING_RATIO_RANGE;
    for (const [chainName, spec] of Object.entries(landmarks.strands)) {
      if (!VALID_CHAIN_SET.has(chainName)) {
        throw new Error(
          `derivePhase0RigPatch: unknown physics chain "${chainName}" (expected one of: ${PHYSICS_CHAIN_NAMES.join(', ')})`
        );
      }
      const lengthPx = typeof spec === 'number' ? spec : spec?.lengthPx;
      const rawHz = suggestChainFrequency({
        strandLengthPx: lengthPx,
        figureHeightPx,
        figureHeightM: anatomy.figureHeightM,
      });
      const frequencyHz = roundTo(clamp(rawHz, minHz, maxHz), 3);
      const entry = { frequencyHz };
      if (isPlainObject(spec) && spec.dampingRatio !== undefined) {
        if (
          typeof spec.dampingRatio !== 'number' ||
          !Number.isFinite(spec.dampingRatio) ||
          spec.dampingRatio < minZeta ||
          spec.dampingRatio > maxZeta
        ) {
          throw new Error(
            `derivePhase0RigPatch: strands.${chainName}.dampingRatio must be in [${minZeta}, ${maxZeta}]`
          );
        }
        entry.dampingRatio = roundTo(spec.dampingRatio, 3);
      }
      chains[chainName] = entry;
      physicsHints[chainName] = { rawFrequencyHz: roundTo(rawHz, 3), clampedFrequencyHz: frequencyHz };
    }
    if (Object.keys(chains).length > 0) {
      rigPatch.physics = { chains };
    }
  }

  return {
    rigPatch,
    metadata: {
      mouthArchetype: getMouthArchetypeMeta(anatomy.mouthArchetype),
      proportion: anatomy.proportion,
      jawDriven: anatomy.jawDriven,
      headRange,
      physicsHints,
    },
  };
}
