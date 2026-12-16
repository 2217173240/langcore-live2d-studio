import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { parseRigManifest } from '../src/characters/parseRig.ts';
import { PartRole, classifyPartRole } from '../src/engine/partRole.ts';
import {
  computeInnerTongueOpacity,
  computeTongueOutPartOpacity,
  coupleMouthOpenWithTongueOut,
} from '../src/engine/tongueOut.ts';
import { resolvePartDownloadHref } from '../src/utils/optimizedPartSrc.ts';
import { evaluatePerfBudget } from '../scripts/check-perf-budget.mjs';
import { DEFAULT_PERF_BUDGET_CONFIG } from '../scripts/perf-budget-config.mjs';

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function makePngHeader(width, height) {
  const buf = Buffer.alloc(24);
  PNG_SIG.copy(buf, 0);
  buf.writeUInt32BE(13, 8);
  buf.write('IHDR', 12, 4, 'ascii');
  buf.writeUInt32BE(width, 16);
  buf.writeUInt32BE(height, 20);
  return buf;
}

function makePart(id, extra = {}) {
  return {
    id,
    name: id,
    nameZh: id,
    group: 'body',
    zIndex: 10,
    pivot: [50, 50],
    meshCols: 4,
    meshRows: 4,
    src: `./parts/${id}.png`,
    bounds: { x: 20, y: 20, w: 120, h: 120 },
    visible: true,
    opacity: 1,
    ...extra,
  };
}

function makeRig(parts, extra = {}) {
  return {
    schema: 2,
    modelName: 'Semantic Rigging Fix Fixture',
    version: '1.0.0',
    canvasWidth: 400,
    canvasHeight: 400,
    headPivot: [200, 140],
    neckPivot: [200, 170],
    eyeLCenter: [230, 120],
    eyeRCenter: [170, 120],
    mouthCenter: [200, 150],
    bust: false,
    parts,
    ...extra,
  };
}

test('word-boundary prop hat/helmet classification avoids false positives on chat/what substrings', () => {
  assert.equal(classifyPartRole({ id: 'prop_hat', group: 'accessory' }).role, PartRole.PROP_HEAD);
  assert.equal(classifyPartRole({ id: 'prop_straw_hat', group: 'accessory' }).role, PartRole.PROP_HEAD);
  assert.equal(classifyPartRole({ id: 'prop_hat_ribbon', group: 'accessory' }).role, PartRole.PROP_HEAD);
  assert.equal(classifyPartRole({ id: 'prop_iron_basin_hat', group: 'accessory' }).role, PartRole.PROP_HEAD);
  assert.equal(classifyPartRole({ id: 'prop_helmet', group: 'accessory' }).role, PartRole.PROP_HEAD);
  assert.equal(classifyPartRole({ id: 'prop_space_helmet_visor', group: 'accessory' }).role, PartRole.PROP_HEAD);

  assert.equal(classifyPartRole({ id: 'prop_chat_badge', group: 'accessory' }).role, PartRole.PROP_FLOAT);
  assert.equal(classifyPartRole({ id: 'prop_what_card', group: 'accessory' }).role, PartRole.PROP_FLOAT);
  assert.equal(classifyPartRole({ id: 'prop_that_bubble', group: 'accessory' }).role, PartRole.PROP_FLOAT);
  assert.equal(classifyPartRole({ id: 'prop_chatter_hand', group: 'accessory' }).role, PartRole.PROP_HAND);
});

test('glowOverlay: false is preserved on parts, busts contentHash distinctly, and opts CAT_EAR out of ledGlow', () => {
  const defaultEars = parseRigManifest(
    makeRig([
      makePart('cat_ear_L', { group: 'head', zIndex: 20 }),
      makePart('cat_ear_R', { group: 'head', zIndex: 21 }),
    ]),
    'cat-ears'
  );
  assert.equal(defaultEars.capabilities.catEars, true);
  assert.equal(defaultEars.capabilities.ledGlow, true);
  assert.equal(defaultEars.parts[0].glowOverlay, undefined);

  const matteEars = parseRigManifest(
    makeRig([
      makePart('cat_ear_L', { group: 'head', zIndex: 20, glowOverlay: false }),
      makePart('cat_ear_R', { group: 'head', zIndex: 21, glowOverlay: false }),
    ]),
    'cat-ears'
  );
  assert.equal(matteEars.capabilities.catEars, true);
  assert.equal(matteEars.capabilities.ledGlow, false);
  assert.equal(matteEars.parts[0].glowOverlay, false);
  assert.equal(matteEars.parts[1].glowOverlay, false);
  assert.notEqual(matteEars.contentHash, defaultEars.contentHash);

  const emissiveEars = parseRigManifest(
    makeRig([
      makePart('cat_ear_L', { group: 'head', zIndex: 20, glowOverlay: true }),
      makePart('cat_ear_R', { group: 'head', zIndex: 21, glowOverlay: false }),
    ]),
    'cat-ears'
  );
  assert.equal(emissiveEars.capabilities.ledGlow, true);
  assert.notEqual(emissiveEars.contentHash, matteEars.contentHash);
  assert.notEqual(emissiveEars.contentHash, defaultEars.contentHash);
});

test('parseRigManifest accepts acyclic multi-hop grip chains and rejects self-loops and cycles', () => {
  const a = makePart('part_a', { zIndex: 10 });
  const b = makePart('part_b', { zIndex: 20, grip: { part: 'part_a', at: [80, 90] } });
  const c = makePart('part_c', { zIndex: 30, grip: { part: 'part_b', at: [90, 100] } });

  // Order-independent: C listed before B listed before A.
  const parsed = parseRigManifest(makeRig([c, b, a]), 'chain');
  assert.deepEqual(parsed.parts.find((p) => p.id === 'part_b')?.grip, { part: 'part_a', at: [80, 90] });
  assert.deepEqual(parsed.parts.find((p) => p.id === 'part_c')?.grip, { part: 'part_b', at: [90, 100] });

  // 3-node cycle A -> B -> C -> A must fail cleanly.
  const aCyc = makePart('part_a', { zIndex: 10, grip: { part: 'part_c', at: [70, 80] } });
  assert.throws(() => parseRigManifest(makeRig([aCyc, b, c]), 'cycle3'), /cycle/i);

  // 2-node cycle A <-> B must fail cleanly.
  const a2 = makePart('part_a', { zIndex: 10, grip: { part: 'part_b', at: [70, 80] } });
  assert.throws(() => parseRigManifest(makeRig([a2, b]), 'cycle2'), /cycle/i);

  // Missing and duplicate targets must still fail.
  assert.throws(
    () => parseRigManifest(makeRig([makePart('part_x', { grip: { part: 'nope', at: [80, 90] } })]), 'missing'),
    /grip/i
  );
  assert.throws(() => parseRigManifest(makeRig([a, a, b]), 'dup'), /unique target/i);
});

test('mouthBlepClosed opt-in parses cleanly, preserves omitted hash identity, and gates closed-mouth blep helpers', () => {
  const omitted = parseRigManifest(makeRig([makePart('mouth_tongue_out', { group: 'face' })]), 'blep');
  const explicitFalse = parseRigManifest(
    makeRig([makePart('mouth_tongue_out', { group: 'face' })], { mouthBlepClosed: false }),
    'blep'
  );
  const optedIn = parseRigManifest(
    makeRig([makePart('mouth_tongue_out', { group: 'face' })], { mouthBlepClosed: true }),
    'blep'
  );

  assert.equal(omitted.mouthBlepClosed, undefined);
  assert.equal(explicitFalse.mouthBlepClosed, undefined);
  assert.equal(explicitFalse.contentHash, omitted.contentHash);
  assert.equal(optedIn.mouthBlepClosed, true);
  assert.notEqual(optedIn.contentHash, omitted.contentHash);

  assert.throws(
    () => parseRigManifest(makeRig([makePart('mouth_tongue_out', { group: 'face' })], { mouthBlepClosed: 'yes' }), 'blep'),
    /mouthBlepClosed/
  );

  // Default behavior (allowClosedBlep = false) stays unchanged.
  assert.ok(coupleMouthOpenWithTongueOut(0, 0.8) >= 0.25);
  assert.equal(computeTongueOutPartOpacity(1, 0.8, 0), 0);

  // Opted-in closed-mouth blep keeps mouth closed while showing dedicated mouth_tongue_out,
  // and cleanly retracts the closed blep when the mouth opens to speak while keeping inner mouth_tongue visible.
  assert.equal(coupleMouthOpenWithTongueOut(0, 0.8, true), 0);
  assert.equal(coupleMouthOpenWithTongueOut(0.6, 0.8, true), 0.6);
  assert.equal(computeTongueOutPartOpacity(1, 0.8, 0, true), 1);
  assert.equal(computeTongueOutPartOpacity(1, 0.8, 1, true), 0);
  assert.equal(computeTongueOutPartOpacity(1, 0, 0, true), 0);
  assert.equal(computeInnerTongueOpacity(1, 1, 0, 0.8, true, true, true, true), 1);
  assert.equal(computeInnerTongueOpacity(1, 1, 0, 0.8, true, true, true, false), 0);
});

test('check-perf-budget resolves web-root leading / paths while rejecting .. traversal segments', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'live2d-perf-rootpath-'));
  try {
    const write = (rel, content) => {
      const full = path.join(tmpDir, rel);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, content);
    };

    write('public/model/parts/body.png', makePngHeader(256, 256));
    write('public/model/parts/head.png', makePngHeader(128, 128));
    write(
      'public/model/rig.json',
      JSON.stringify({
        schema: 2,
        parts: [
          { id: 'body', src: '/model/parts/body.png' },
          { id: 'head', src: '/model\\parts\\head.png' },
        ],
      })
    );
    write(
      'src/characters/webroot/pack.json',
      JSON.stringify({ id: 'webroot', assetBase: '/model', license: 'MIT' })
    );

    const okRes = evaluatePerfBudget(tmpDir, {
      ...DEFAULT_PERF_BUDGET_CONFIG,
      PACK_BASELINES: {},
    });
    assert.equal(okRes.ok, true, `unexpected errors: ${JSON.stringify(okRes.errors)}`);
    assert.equal(okRes.packs.length, 1);
    assert.equal(okRes.packs[0].maxDim, 256);

    // Traversal with leading slash or backslash must still be rejected.
    write('outside.png', makePngHeader(64, 64));
    write(
      'public/model/rig.json',
      JSON.stringify({
        schema: 2,
        parts: [
          { id: 'esc1', src: '/../outside.png' },
          { id: 'esc2', src: '/model/../../outside.png' },
          { id: 'esc3', src: 'model\\..\\..\\outside.png' },
        ],
      })
    );
    const badRes = evaluatePerfBudget(tmpDir, {
      ...DEFAULT_PERF_BUDGET_CONFIG,
      PACK_BASELINES: {},
    });
    assert.equal(badRes.ok, false);
    assert.equal(
      badRes.errors.filter((e) => e.code === 'PART_PATH_OUTSIDE_PUBLIC').length,
      3
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('resolvePartDownloadHref restores non-ASCII and space-bearing paths while rejecting traversal and queries', () => {
  assert.equal(
    resolvePartDownloadHref('./assets/opt/characters/星河/parts/头发 01.1234abcd.webp'),
    './characters/星河/parts/头发 01.png'
  );
  assert.equal(
    resolvePartDownloadHref('./assets/opt/model/parts/eye (left)+glow.deadbeef.webp'),
    './model/parts/eye (left)+glow.png'
  );

  for (const rejected of [
    './assets/opt/../secret.1234abcd.webp',
    './assets/opt/model/../secret.1234abcd.webp',
    './assets/opt/./model/face.1234abcd.webp',
    './assets/opt/..\\secret.1234abcd.webp',
    './assets/opt/model/face.1234abcd.webp?v=1',
    './assets/opt/model/face.1234abcd.webp#hash',
    './assets/opt/model/face?bad.1234abcd.webp',
    './model/parts/头发 01.png',
  ]) {
    assert.equal(resolvePartDownloadHref(rejected), rejected, `must reject ${rejected}`);
  }
});
