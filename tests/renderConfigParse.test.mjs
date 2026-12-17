import test from 'node:test';
import assert from 'node:assert/strict';
import { parseRenderConfig } from '../src/characters/packSpecParsers.ts';
import { parseRemoteCharacterPack } from '../src/packages/githubPackageRepo.ts';
import { parseLocalCharacterFiles } from '../src/packages/localCharacterPack.ts';
import { parseGitHubRepoSpec } from '../src/accessories/githubAccessoryRepo.ts';

const REPO = parseGitHubRepoSpec('demo/render-pack');
const BASE = 'https://raw.githubusercontent.com/demo/render-pack/main';
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const COPY = { name: 'Render', studioTitle: 'Render', tagline: 'Render', featureHint: 'Render', keywords: 'render' };
const RIG = {
  schema: 2,
  modelName: 'render',
  canvasWidth: 1200,
  canvasHeight: 1600,
  headPivot: [600, 620],
  neckPivot: [600, 740],
  eyeLCenter: [660, 450],
  eyeRCenter: [520, 450],
  mouthCenter: [590, 580],
  parts: [
    {
      id: 'hair_bangs',
      name: 'Bangs',
      nameZh: '刘海',
      group: 'hair',
      zIndex: 0,
      pivot: [600, 320],
      meshCols: 8,
      meshRows: 8,
      src: './parts/hair_bangs.png',
      bounds: { x: 460, y: 180, w: 280, h: 200 },
      visible: true,
      opacity: 1,
    },
  ],
};

function packJson(render) {
  return {
    schema: 1,
    id: 'render_pack',
    order: 1,
    accent: '#0284C7',
    assetBase: '.',
    avatar: { candidates: ['avatar.png'] },
    ...(render === undefined ? {} : { render }),
    license: 'MIT',
    i18n: { 'zh-CN': COPY, en: COPY },
  };
}

const utf8 = (obj) => new TextEncoder().encode(JSON.stringify(obj));

// registry.ts parses bundled packs through import.meta.glob, so its leg calls the parser it delegates to.
const ENTRY_POINTS = {
  registry: (render) => parseRenderConfig(render, 'pack.json'),
  github: (render) =>
    parseRemoteCharacterPack(packJson(render), {
      repo: REPO,
      packPath: 'pack.json',
      manifestBaseUrl: BASE,
      assetBaseUrl: BASE,
    }).render,
  local: (render) =>
    parseLocalCharacterFiles(
      [
        { path: 'pack.json', bytes: utf8(packJson(render)) },
        { path: 'rig.json', bytes: utf8(RIG) },
        { path: 'parts/hair_bangs.png', bytes: PNG },
      ],
      { sourceId: 'test', label: 'test', createObjectUrl: () => 'blob:test' }
    )[0].render,
};

const EYE_GAZE = {
  irisX: 4,
  irisUpY: 2.5,
  irisDownY: 2.6,
  pupilX: 4,
  pupilUpY: 2.5,
  pupilDownY: 2.6,
  highlightMainX: 4.3,
  highlightMainY: 2.7,
  highlightSubX: 3.7,
  highlightSubY: 2.3,
};

test('every pack entry point parses the same render block into the same config', () => {
  const cases = [
    [
      { bangsShadow: { alpha: 0.065, offsetY: 6.5 }, eyeGaze: EYE_GAZE, collarTop: 0.328, lashBend: true, mouthLine: true },
      { bangsShadow: { alpha: 0.065, offsetY: 6.5 }, eyeGaze: EYE_GAZE, collarTop: 0.328, lashBend: true, mouthLine: true },
    ],
    [undefined, {}],
    [{ lashBend: false, mouthLine: true }, { mouthLine: true }],
    [{ bangsShadow: { alpha: 1.5, offsetY: -3 } }, { bangsShadow: { alpha: 1.5, offsetY: -3 } }],
  ];
  for (const [render, expected] of cases) {
    for (const [name, parse] of Object.entries(ENTRY_POINTS)) {
      assert.deepEqual(parse(render), expected, `${name}: ${JSON.stringify(render)}`);
    }
  }
});

test('omitted render fields stay omitted so the renderer defaults apply', () => {
  for (const [name, parse] of Object.entries(ENTRY_POINTS)) {
    const config = parse({ collarTop: 0.4 });
    assert.equal('bangsShadow' in config, false, name);
    assert.equal('eyeGaze' in config, false, name);
  }
});

test('malformed render values throw the same error on every pack entry point', () => {
  const { irisUpY: _omitted, ...partialGaze } = EYE_GAZE;
  const cases = [
    ['bad', 'Invalid render in pack.json: expected an object'],
    [{ bangsShadow: 0.2 }, 'Invalid render.bangsShadow in pack.json: expected an object'],
    [{ bangsShadow: { offsetY: 6 } }, 'Invalid render.bangsShadow.alpha in pack.json: expected a finite number'],
    [{ bangsShadow: { alpha: 0.2, offsetY: '6' } }, 'Invalid render.bangsShadow.offsetY in pack.json: expected a finite number'],
    [{ eyeGaze: [] }, 'Invalid render.eyeGaze in pack.json: expected an object'],
    [{ eyeGaze: partialGaze }, 'Invalid render.eyeGaze.irisUpY in pack.json: expected a finite number'],
    [{ collarTop: 1.2 }, 'Invalid render.collarTop in pack.json: expected a canvas fraction between 0 and 1'],
    [{ collarTop: '0.3' }, 'Invalid render.collarTop in pack.json: expected a finite number'],
    [{ lashBend: 'yes' }, 'Invalid render.lashBend in pack.json: expected a boolean'],
    [{ mouthLine: 1 }, 'Invalid render.mouthLine in pack.json: expected a boolean'],
  ];
  for (const [render, message] of cases) {
    for (const [name, parse] of Object.entries(ENTRY_POINTS)) {
      assert.throws(() => parse(render), { message }, `${name}: ${JSON.stringify(render)}`);
    }
  }
});
