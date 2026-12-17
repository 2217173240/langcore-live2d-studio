import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PNG } from 'pngjs';
import {
  PartRole,
  classifyPartRole,
  isHead9AxisEligiblePart,
  isHeadAttachedRole,
} from '../src/engine/partRole.ts';
import {
  applyRigidGripOffsetInPlace,
  deformPendantRestInPlace,
  evalPendantSwingAngle,
  evalRigidGripOffset,
  gripAxisBreaks,
  sampleGridInto,
} from '../src/engine/gripBinding.ts';
import { parseRigManifest } from '../src/characters/parseRig.ts';
import { auditRigDirectory } from '../scripts/rigkit/audit-layers.mjs';

function makePart(id, extra = {}) {
  return {
    id,
    name: id,
    nameZh: id,
    group: 'accessory',
    zIndex: 10,
    pivot: [50, 50],
    meshCols: 4,
    meshRows: 4,
    src: `./parts/${id}.png`,
    bounds: { x: 20, y: 20, w: 60, h: 120 },
    visible: true,
    opacity: 1,
    ...extra,
  };
}

function makeRig(parts, extra = {}) {
  return {
    schema: 2,
    modelName: 'Pendant Test Rig',
    version: '1.0.0',
    canvasWidth: 200,
    canvasHeight: 300,
    headPivot: [100, 100],
    neckPivot: [100, 120],
    eyeLCenter: [115, 80],
    eyeRCenter: [85, 80],
    mouthCenter: [100, 96],
    bust: false,
    parts,
    ...extra,
  };
}

function buildGrid(bounds, cols, rows, gripAt = null) {
  const uBreaks = gripAt
    ? gripAxisBreaks(null, cols, bounds.x, bounds.w, gripAt[0], gripAt[0])
    : null;
  const vBreaks = gripAt
    ? gripAxisBreaks(null, rows, bounds.y, bounds.h, gripAt[1], gripAt[1])
    : null;
  const effCols = uBreaks ? uBreaks.length - 1 : cols;
  const effRows = vBreaks ? vBreaks.length - 1 : rows;
  const positions = new Float32Array((effCols + 1) * (effRows + 1) * 2);
  let idx = 0;
  for (let r = 0; r <= effRows; r++) {
    const v = vBreaks ? vBreaks[r] : r / effRows;
    for (let c = 0; c <= effCols; c++) {
      const u = uBreaks ? uBreaks[c] : c / effCols;
      positions[idx++] = bounds.x + u * bounds.w;
      positions[idx++] = bounds.y + v * bounds.h;
    }
  }
  return {
    base: positions.slice(),
    grid: {
      positions,
      cols: effCols,
      rows: effRows,
      uBreaks,
      vBreaks,
      x: bounds.x,
      y: bounds.y,
      w: bounds.w,
      h: bounds.h,
    },
  };
}

test('classifyPartRole maps pendant_* to PartRole.PENDANT only with a grip and excludes it from head9Axis', () => {
  const grip = { part: 'ear_R', at: [55, 92] };
  const earPendant = classifyPartRole({ id: 'pendant_ear_R', group: 'head', grip });
  assert.equal(earPendant.role, PartRole.PENDANT);
  assert.equal(earPendant.sideSign, -1);

  const butterflyPendant = classifyPartRole({ id: 'pendant_butterfly_L', group: 'accessory', grip });
  assert.equal(butterflyPendant.role, PartRole.PENDANT);
  assert.equal(butterflyPendant.sideSign, 1);

  // Even when a pendant id contains body/ribbon/ear keywords, pendant_ prefix wins before body branch
  assert.equal(classifyPartRole({ id: 'pendant_ribbon_gem', group: 'body', grip }).role, PartRole.PENDANT);

  // An explicit attach anchor still takes precedence over the pendant_ prefix
  assert.equal(
    classifyPartRole({ id: 'pendant_ear_R', group: 'accessory', attach: 'head', grip }).role,
    PartRole.PROP_HEAD
  );

  // PENDANT must never enter isHeadAttachedRole or head9Axis eligibility
  assert.equal(isHeadAttachedRole(PartRole.PENDANT), false);
  assert.equal(isHead9AxisEligiblePart({ id: 'pendant_ear_R', group: 'head', grip }), false);
  assert.equal(isHead9AxisEligiblePart({ id: 'pendant_butterfly_L', group: 'accessory', grip }), false);
});

test('pendant_* without grip keeps its legacy group-fallback role', () => {
  for (const [group, legacyRole] of [
    ['accessory', PartRole.FALLBACK_BODY],
    ['body', PartRole.FALLBACK_BODY],
    ['hair', PartRole.FALLBACK_HEAD],
    ['face', PartRole.FALLBACK_HEAD],
  ]) {
    assert.equal(classifyPartRole({ id: 'pendant_charm', group }).role, legacyRole, group);
  }
  assert.equal(classifyPartRole({ id: 'pendant_charm', group: 'body', attach: 'head' }).role, PartRole.PROP_HEAD);
  assert.equal(isHead9AxisEligiblePart({ id: 'pendant_charm', group: 'hair' }), true);
});

test('parseRigManifest loads pendant_* without grip, allows pivot === grip.at for pendants, and rejects head9Axis binding', () => {
  const ear = makePart('ear_R', { group: 'head', bounds: { x: 40, y: 60, w: 30, h: 40 }, pivot: [55, 80] });

  // External packs with a grip-less pendant_* part still load, as a regular part
  const legacy = parseRigManifest(
    makeRig([ear, makePart('pendant_ear_R', { group: 'hair', bounds: { x: 40, y: 80, w: 30, h: 90 } })]),
    'pack'
  );
  const legacyPendant = legacy.parts.find((p) => p.id === 'pendant_ear_R');
  assert.equal(legacyPendant.grip, undefined);
  assert.equal(classifyPartRole(legacyPendant).role, PartRole.FALLBACK_HEAD);

  // Valid pendant_* with pivot identical to grip.at succeeds without altering rig schema
  const gripAt = [55, 92];
  const validPendant = makePart('pendant_ear_R', {
    group: 'head',
    pivot: gripAt,
    bounds: { x: 40, y: 80, w: 30, h: 90 },
    grip: { part: 'ear_R', at: gripAt },
    physicsScale: 0.85,
  });
  const parsed = parseRigManifest(makeRig([ear, validPendant]), 'pack');
  const parsedPendant = parsed.parts.find((p) => p.id === 'pendant_ear_R');
  assert.deepEqual(parsedPendant.grip, { part: 'ear_R', at: gripAt });
  assert.equal(parsedPendant.physicsScale, 0.85);
  assert.equal(classifyPartRole(parsedPendant).role, PartRole.PENDANT);

  // Non-pendant grip parts still reject an anchor that coincides with the pivot
  assert.throws(
    () =>
      parseRigManifest(
        makeRig([ear, makePart('charm_ear_R', { pivot: gripAt, grip: { part: 'ear_R', at: gripAt } })]),
        'pack'
      ),
    /grip/i
  );

  // Binding pendant_* to head9Axis.parts must be rejected
  const zeroGrid = { dx: new Array(16).fill(0), dy: new Array(16).fill(0) };
  const gridSet = {
    L: zeroGrid, R: zeroGrid, U: zeroGrid, D: zeroGrid,
    LU: zeroGrid, RU: zeroGrid, LD: zeroGrid, RD: zeroGrid,
  };
  assert.throws(
    () =>
      parseRigManifest(
        makeRig([ear, validPendant], {
          head9Axis: { groups: {}, parts: { pendant_ear_R: gridSet } },
        }),
        'pack'
      ),
    /head9Axis|pendant_ear_R/i
  );
});

test('auditRigDirectory reports PENDANT_WITHOUT_GRIP only for grip-less pendant_* parts', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pendant-audit-'));
  try {
    const partsDir = path.join(dir, 'parts');
    fs.mkdirSync(partsDir);
    const png = new PNG({ width: 8, height: 8 });
    png.data.fill(255);
    for (const id of ['ear_R', 'pendant_loose', 'pendant_gripped']) {
      fs.writeFileSync(path.join(partsDir, `${id}.png`), PNG.sync.write(png));
    }
    const rig = makeRig([
      makePart('ear_R', { bounds: { x: 0, y: 0, w: 8, h: 8 } }),
      makePart('pendant_loose', { bounds: { x: 100, y: 0, w: 8, h: 8 } }),
      makePart('pendant_gripped', {
        bounds: { x: 0, y: 100, w: 8, h: 8 },
        grip: { part: 'ear_R', at: [4, 104] },
      }),
    ]);
    fs.writeFileSync(path.join(dir, 'rig.json'), JSON.stringify(rig));

    const result = auditRigDirectory(dir);
    const findings = result.findings.filter((f) => f.ruleId === 'PENDANT_WITHOUT_GRIP');
    assert.equal(result.ok, false);
    assert.deepEqual(findings.map((f) => [f.severity, f.partIds]), [['error', ['pendant_loose']]]);
    assert.match(findings[0].remediation, /grip/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('PENDANT rest pose is bit-identical at zero params and stays world-plumb with 0px gap under ±14° head roll', () => {
  const headPivot = [100, 100];
  const earBounds = { x: 40, y: 60, w: 30, h: 40 };
  const pendantBounds = { x: 45, y: 90, w: 20, h: 100 };
  const gripAt = [55, 95];

  const ear = buildGrid(earBounds, 4, 4);
  const pendant = buildGrid(pendantBounds, 4, 4, gripAt);
  const targetSample = new Float32Array(2);
  const selfSample = new Float32Array(2);

  // 1. Zero params: theta === 0, target unmoved -> bit-for-bit identical to rest basePositions
  assert.equal(evalPendantSwingAngle(0, 0.85), 0);
  deformPendantRestInPlace(pendant.base, pendant.grid.positions, gripAt[0], gripAt[1], 0);
  sampleGridInto(ear.grid, gripAt[0], gripAt[1], targetSample);
  sampleGridInto(pendant.grid, gripAt[0], gripAt[1], selfSample);
  applyRigidGripOffsetInPlace(
    pendant.grid.positions,
    targetSample[0] - selfSample[0],
    targetSample[1] - selfSample[1]
  );
  assert.deepEqual(pendant.grid.positions, pendant.base);

  // 2. Pure evalRigidGripOffset returns a new array without mutating input
  const shifted = evalRigidGripOffset(pendant.base, 12.5, -4.25);
  assert.notEqual(shifted, pendant.base);
  for (let i = 0; i < pendant.base.length; i += 2) {
    assert.equal(shifted[i], pendant.base[i] + 12.5);
    assert.equal(shifted[i + 1], pendant.base[i + 1] - 4.25);
  }

  // 3. Head tilts ±14° (steady state: lag delta = 0 -> theta = 0):
  //    ear rotates rigidly around headPivot, while pendant stays strictly world-plumb (~0°)
  //    and its attachment point lands on the ear's live attachment point with 0px gap.
  for (const deg of [14, -14]) {
    const rad = (deg * Math.PI) / 180;
    const cosZ = Math.cos(rad);
    const sinZ = Math.sin(rad);
    for (let i = 0; i < ear.base.length; i += 2) {
      const rx = ear.base[i] - headPivot[0];
      const ry = ear.base[i + 1] - headPivot[1];
      ear.grid.positions[i] = headPivot[0] + rx * cosZ - ry * sinZ;
      ear.grid.positions[i + 1] = headPivot[1] + rx * sinZ + ry * cosZ;
    }

    const theta = evalPendantSwingAngle(0, 0.85);
    assert.equal(theta, 0);
    deformPendantRestInPlace(pendant.base, pendant.grid.positions, gripAt[0], gripAt[1], theta);
    sampleGridInto(ear.grid, gripAt[0], gripAt[1], targetSample);
    sampleGridInto(pendant.grid, gripAt[0], gripAt[1], selfSample);
    applyRigidGripOffsetInPlace(
      pendant.grid.positions,
      targetSample[0] - selfSample[0],
      targetSample[1] - selfSample[1]
    );

    // Attachment point gap MUST be strictly ~0px
    const postAttach = new Float32Array(2);
    sampleGridInto(pendant.grid, gripAt[0], gripAt[1], postAttach);
    assert.ok(
      Math.hypot(postAttach[0] - targetSample[0], postAttach[1] - targetSample[1]) < 1e-4,
      `expected 0px attachment gap at head roll ${deg}°, got (${postAttach[0] - targetSample[0]}, ${postAttach[1] - targetSample[1]})`
    );

    // Pendant spine vector from attachment point to bottom tip stays strictly vertical (world-plumb ~0°)
    const bottomTip = new Float32Array(2);
    sampleGridInto(pendant.grid, gripAt[0], pendantBounds.y + pendantBounds.h, bottomTip);
    const worldAngleRad = Math.atan2(bottomTip[0] - postAttach[0], bottomTip[1] - postAttach[1]);
    assert.ok(
      Math.abs(worldAngleRad) < 1e-5,
      `expected world-plumb angle ~0 rad under head roll ${deg}°, got ${worldAngleRad}`
    );
  }

  // 4. Dynamic pendulum swing formula & [-0.35, 0.35] clamp
  assert.ok(Math.abs(evalPendantSwingAngle(0.5, 0.8) - (-0.3 * 0.8 * 0.5)) < 1e-9);
  assert.equal(evalPendantSwingAngle(5.0, 2.0), -0.35);
  assert.equal(evalPendantSwingAngle(-5.0, 2.0), 0.35);
  assert.equal(evalPendantSwingAngle(1.0, 0), 0);
});
