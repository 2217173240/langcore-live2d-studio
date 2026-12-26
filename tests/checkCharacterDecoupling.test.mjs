import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  checkPackMetadataCompleteness,
  checkPackReferentialIntegrity,
  checkSourceText,
  runDecouplingCheck,
} from '../scripts/check-character-decoupling.mjs';

const REPO_ROOT = '/virtual-repo';
const CHARS_DIR = path.join(REPO_ROOT, 'src', 'characters');
const ENGINE_DIR = path.join(REPO_ROOT, 'src', 'engine');
const PACK_IDS = ['langcore', 'dafeiyu', 'sori'];

function checkEngine(src, relPath = 'src/engine/sample.ts') {
  return checkSrc(src, relPath);
}

function checkSrc(src, relPath = 'src/components/sample.ts') {
  return checkSourceText({
    src,
    filePath: path.join(REPO_ROOT, relPath),
    repoRoot: REPO_ROOT,
    charsDir: CHARS_DIR,
    engineDir: ENGINE_DIR,
    packIds: PACK_IDS,
  });
}

test('comments mentioning character packs or ../characters/ never false-positive', () => {
  const src = [
    "// Example: import { findCharacterPack } from '../characters/registry';",
    '/* Multi-line comment referencing ../characters/dafeiyu/pack.json',
    "   and 'langcore' and import('../characters/registry') */",
    "import type { RigCapabilities } from '../characters/types';",
    'export const ok = 42;',
  ].join('\n');

  assert.deepEqual(checkEngine(src), []);
  assert.deepEqual(checkSrc(src), []);
});

test('regex literals and nested template backticks neither bypass nor false-positive', () => {
  // Regex ending in \// must not swallow the rest of the line as a // comment
  const slashSlashBypass = "const u = /^https?:\\/\\//.test(x) ? 'langcore' : '';";
  assert.ok(checkSrc(slashSlashBypass).length > 0);
  assert.ok(checkEngine(slashSlashBypass).length > 0);

  // Regex containing /* must not swallow the rest of the file as a /* comment
  const slashStarBypass = [
    'const re = /^\\/*/;',
    "const leaked = 'dafeiyu';",
  ].join('\n');
  assert.ok(checkSrc(slashStarBypass).length > 0);
  assert.ok(checkEngine(slashStarBypass).length > 0);

  // Regex containing quotes/backticks must not invert string-vs-comment state
  const quoteInRegexClean = [
    'const q = /[`\']/;',
    "// comment mentioning 'langcore' and '../characters/registry'",
    'export const ok = q.test("hello");',
  ].join('\n');
  assert.deepEqual(checkSrc(quoteInRegexClean), []);
  assert.deepEqual(checkEngine(quoteInRegexClean), []);

  // Nested template backticks with // inside interpolation must not invert state or bypass
  const nestedTemplateClean = [
    "const s = `a ${cond ? `//` : 'x'}`;",
    "// comment mentioning 'sori' and '../characters/registry'",
  ].join('\n');
  assert.deepEqual(checkSrc(nestedTemplateClean), []);
  assert.deepEqual(checkEngine(nestedTemplateClean), []);

  const nestedTemplateViolation = "const s = `a ${cond ? `//` : 'langcore'}`;";
  assert.ok(checkSrc(nestedTemplateViolation).length > 0);
  assert.ok(checkEngine(nestedTemplateViolation).length > 0);

  // Mismatched quotes inside strings/prose must not false-positive
  const mismatchedQuotes = 'const s = "\'sori\\"";';
  assert.deepEqual(checkSrc(mismatchedQuotes), []);
});

test('engine allows strictly type-only imports and import() type references from characters/types', () => {
  const validCases = [
    "import type { RigCapabilities } from '../characters/types';",
    "import type { RigCapabilities, EyeGazeConfig } from '../characters/types.ts';",
    "import type {\n  RigCapabilities,\n  EyeGazeConfig,\n} from '../characters/types';",
    "import { type RigCapabilities, type EyeGazeConfig } from '../characters/types';",
    "import {\n  type RigCapabilities,\n  type EyeGazeConfig as Gaze,\n} from '../characters/types.ts';",
    "import type * as CharacterTypes from '../characters/types';",
    "import { foo } from './foo';\nimport type { RigCapabilities } from '../characters/types';",
    "export const version = 1\nimport type { RigCapabilities } from '../characters/types'",
    "type Caps = import('../characters/types').RigCapabilities;",
    "type Caps2 = import('../characters/types.ts').RigCapabilities;",
  ];

  for (const src of validCases) {
    assert.deepEqual(checkEngine(src), [], `Expected valid type-only import to pass:\n${src}`);
  }

  assert.deepEqual(
    checkEngine(
      "import type { RigCapabilities } from '../../characters/types';",
      'src/engine/sub/deep.ts'
    ),
    []
  );
  assert.deepEqual(
    checkEngine(
      "type Caps = import('../../characters/types').RigCapabilities;",
      'src/engine/sub/deep.ts'
    ),
    []
  );
});

test('engine rejects runtime imports, normalized traversal paths, globs, import=, dynamic import(), require(), exports, and value imports of types', () => {
  const invalidCases = [
    [
      'multi-line runtime import from registry',
      "import {\n  findCharacterPack,\n} from '../characters/registry';",
      'src/engine/sample.ts',
    ],
    [
      'nested subdir ../../characters/registry',
      "import { findCharacterPack } from '../../characters/registry';",
      'src/engine/sub/deep.ts',
    ],
    [
      'normalized traversal ../engine/../characters/registry',
      "import { findCharacterPack } from '../engine/../characters/registry';",
      'src/engine/sample.ts',
    ],
    [
      'import.meta.glob targeting characters/**',
      "const mods = import.meta.glob('../characters/**');",
      'src/engine/sample.ts',
    ],
    [
      'import.meta.glob array targeting characters',
      "const mods = import.meta.glob(['./ok/*.ts', '../characters/*/pack.json']);",
      'src/engine/sample.ts',
    ],
    [
      'bare side-effect import of registry',
      "import '../characters/registry';",
      'src/engine/sample.ts',
    ],
    [
      'bare side-effect import of types',
      "import '../characters/types';",
      'src/engine/sample.ts',
    ],
    [
      'dynamic import() of registry',
      "const mod = await import('../characters/registry');",
      'src/engine/sample.ts',
    ],
    [
      'dynamic import() of types',
      "const mod = await import('../characters/types');",
      'src/engine/sample.ts',
    ],
    [
      'require() of registry',
      "const mod = require('../characters/registry');",
      'src/engine/sample.ts',
    ],
    [
      'require() of types',
      "const mod = require('../characters/types');",
      'src/engine/sample.ts',
    ],
    [
      'import = require() of registry',
      "import reg = require('../characters/registry');",
      'src/engine/sample.ts',
    ],
    [
      'import() type pointing at registry instead of types',
      "type Reg = import('../characters/registry').CharacterPack;",
      'src/engine/sample.ts',
    ],
    [
      'value import from types',
      "import { RigCapabilities } from '../characters/types';",
      'src/engine/sample.ts',
    ],
    [
      'mixed type + value import from types',
      "import { type RigCapabilities, CharacterPack } from '../characters/types';",
      'src/engine/sample.ts',
    ],
    [
      'default value import from types',
      "import Types from '../characters/types';",
      'src/engine/sample.ts',
    ],
    [
      'default value import named type from types',
      "import type from '../characters/types';",
      'src/engine/sample.ts',
    ],
    [
      'named value import literally named type',
      "import { type } from '../characters/types';",
      'src/engine/sample.ts',
    ],
    [
      'named value import type as Foo',
      "import { type as Foo } from '../characters/types';",
      'src/engine/sample.ts',
    ],
    [
      'namespace value import from types',
      "import * as Types from '../characters/types';",
      'src/engine/sample.ts',
    ],
    [
      'empty specifier runtime import from types',
      "import {} from '../characters/types';",
      'src/engine/sample.ts',
    ],
    [
      'query-suffixed type import from types?raw',
      "import type Raw from '../characters/types?raw';",
      'src/engine/sample.ts',
    ],
    [
      're-export from types',
      "export type { RigCapabilities } from '../characters/types';",
      'src/engine/sample.ts',
    ],
    [
      'star re-export from types',
      "export * from '../characters/types';",
      'src/engine/sample.ts',
    ],
    [
      'engine string literal referencing characters/<packId>',
      "const url = './characters/dafeiyu/rig.json';",
      'src/engine/sample.ts',
    ],
    [
      'engine template literal referencing characters/<packId>',
      'const url = `./characters/sori/${part}.png`;',
      'src/engine/sample.ts',
    ],
  ];

  for (const [label, src, relPath] of invalidCases) {
    const violations = checkEngine(src, relPath);
    assert.ok(violations.length > 0, `Expected violation for ${label}:\n${src}`);
  }
});

test('catches hardcoded character pack paths at arbitrary relative depths and normalized traversals', () => {
  assert.ok(checkSrc("const p = '../characters/dafeiyu/pack.json';").length > 0);
  assert.ok(checkSrc("const p = '../../characters/dafeiyu/pack.json';", 'src/a/b/c.ts').length > 0);
  assert.ok(checkSrc("const p = '../../../characters/langcore';", 'src/a/b/c/d.ts').length > 0);
  assert.ok(checkSrc("const p = '../engine/../characters/sori/pack.json';").length > 0);
  assert.ok(checkSrc('const p = `../characters/dafeiyu/${file}`;').length > 0);
});

test('checkPackReferentialIntegrity validates prop.id, prop.hidesParts, expression.params, and expression.partVisibility', () => {
  const rig = {
    parts: [{ id: 'face_base' }, { id: 'prop_hat' }, { id: 'hair_bangs' }, { id: 'blush' }],
  };

  const validPack = {
    extraFutureField: { enabled: true },
    props: [{ id: 'prop_hat', hidesParts: ['hair_bangs'], extraPropMeta: 1 }],
    expressions: [
      {
        id: 'shy',
        params: { ParamMouthForm: 0.75, ParamCheek: 1 },
        partVisibility: { blush: true },
        unknownFutureField: 'ignored',
      },
    ],
  };
  assert.deepEqual(
    checkPackReferentialIntegrity({
      pack: validPack,
      rig,
      packRelPath: 'src/characters/demo/pack.json',
      rigRelPath: 'public/characters/demo/rig.json',
    }),
    []
  );

  const brokenPack = {
    props: [{ id: 'prop_missing', hidesParts: ['hair_bangs', 'ghost_part'] }],
    expressions: [
      {
        id: 'shy',
        params: { ParamMouthForm: '0.8', ParamCheek: Number.NaN },
        partVisibility: { blush: 'yes', missing_expr_part: false },
      },
      {
        id: 'bad_shapes',
        params: [1, 2],
        partVisibility: ['blush'],
      },
    ],
  };
  const violations = checkPackReferentialIntegrity({
    pack: brokenPack,
    rig,
    packRelPath: 'src/characters/demo/pack.json',
    rigRelPath: 'public/characters/demo/rig.json',
  });
  for (const problem of [
    /prop_missing/, /ghost_part/, /ParamMouthForm.*finite number/, /ParamCheek.*finite number/,
    /partVisibility\["blush"\].*boolean/, /missing_expr_part/,
    /bad_shapes.*params must be a plain object/, /bad_shapes.*partVisibility must be a plain object/,
  ]) assert.match(violations.join('\n'), problem);
});

test('checkPackReferentialIntegrity validates extraOutfitAccessoryIds against rig parts', () => {
  const rig = { parts: [{ id: 'face_base' }, { id: 'bow_head_L' }, { id: 'strap_L' }] };
  assert.deepEqual(
    checkPackReferentialIntegrity({
      pack: { extraOutfitAccessoryIds: ['bow_head_L'] },
      rig,
      packRelPath: 'src/characters/demo/pack.json',
      rigRelPath: 'public/characters/demo/rig.json',
    }),
    []
  );
  const violations = checkPackReferentialIntegrity({
    pack: { extraOutfitAccessoryIds: ['ghost_part', '', 42] },
    rig,
    packRelPath: 'src/characters/demo/pack.json',
    rigRelPath: 'public/characters/demo/rig.json',
  });
  assert.equal(violations.length, 3);
  assert.match(violations[0], /extraOutfitAccessoryIds "ghost_part" does not exist/);
  assert.match(violations[1], /extraOutfitAccessoryIds entry must be a non-empty string/);
  assert.match(violations[2], /extraOutfitAccessoryIds entry must be a non-empty string/);

  const badShape = checkPackReferentialIntegrity({
    pack: { extraOutfitAccessoryIds: 'bow_head_L' },
    rig,
    packRelPath: 'src/characters/demo/pack.json',
    rigRelPath: 'public/characters/demo/rig.json',
  });
  assert.equal(badShape.length, 1);
  assert.match(badShape[0], /extraOutfitAccessoryIds must be a string array/);
});

test('checkPackReferentialIntegrity rejects unknown ParamIds in expression.params', () => {
  const rig = { parts: [{ id: 'face_base' }, { id: 'blush' }] };
  const validPack = {
    expressions: [
      {
        id: 'sparkle',
        params: { ParamEyeLOpen: 1.1, ParamEyeStarry: 1, ParamCheek: 0.7 },
        partVisibility: { blush: true },
      },
    ],
  };
  assert.deepEqual(
    checkPackReferentialIntegrity({
      pack: validPack,
      rig,
      packRelPath: 'src/characters/demo/pack.json',
      rigRelPath: 'public/characters/demo/rig.json',
    }),
    []
  );

  const invalidPack = {
    expressions: [
      {
        id: 'typo_expr',
        params: { ParamEyeLOpen: 1.0, ParamNotARealParam: 0.5 },
      },
    ],
  };
  const violations = checkPackReferentialIntegrity({
    pack: invalidPack,
    rig,
    packRelPath: 'src/characters/demo/pack.json',
    rigRelPath: 'public/characters/demo/rig.json',
  });
  assert.equal(violations.length, 1);
  assert.match(violations[0], /ParamNotARealParam/);

});

test('single-gateway enforcement forbids importing EXPRESSION_PRESETS outside types/live2d.ts and characters/expressions.ts via AST', () => {
  const directImport = "import { EXPRESSION_PRESETS } from '../types/live2d';";
  const defaultAndNamed = "import Foo, { EXPRESSION_PRESETS } from '../types/live2d';";
  const aliasedImport = "import { EXPRESSION_PRESETS as PRESETS } from '../types/live2d';";
  const multiLineImport = "import {\n  VOWEL_PRESETS,\n  EXPRESSION_PRESETS,\n} from '../types/live2d';";
  const reExport = "export { EXPRESSION_PRESETS } from '../types/live2d';";
  const starReExport = "export * from '../types/live2d';";
  const nsImportUsed = "import * as T from '../types/live2d';\nexport const x = T.EXPRESSION_PRESETS;";
  const nsImportBracketUsed = "import * as T from '../types/live2d';\nexport const x = T['EXPRESSION_PRESETS'];";
  const nsImportDestructured = "import * as T from '../types/live2d';\nconst { EXPRESSION_PRESETS } = T;\nexport const x = EXPRESSION_PRESETS;";
  const nsImportUnused = "import * as T from '../types/live2d';\nexport const x = T.VOWEL_PRESETS;";
  const dynamicImport = "const mod = await import('../types/live2d');\nexport const x = mod;";
  const inlineTypeOnly = "import { type EXPRESSION_PRESETS } from '../types/live2d';";
  const fullTypeOnly = "import type { EXPRESSION_PRESETS } from '../types/live2d';";
  const stringLiteral = "const doc = \"import { EXPRESSION_PRESETS } from '../types/live2d';\";";
  const commented = "// import { EXPRESSION_PRESETS } from '../types/live2d';\nexport const ok = true;";

  assert.ok(checkSrc(directImport, 'src/App.tsx').length > 0);
  assert.ok(checkSrc(defaultAndNamed, 'src/App.tsx').length > 0);
  assert.ok(checkSrc(aliasedImport, 'src/App.tsx').length > 0);
  assert.ok(checkSrc(multiLineImport, 'src/components/TrackingDock.tsx').length > 0);
  assert.ok(checkSrc(reExport, 'src/export/cubismExport.ts').length > 0);
  assert.ok(checkSrc(starReExport, 'src/export/cubismExport.ts').length > 0);
  assert.ok(checkSrc(nsImportUsed, 'src/components/sample.ts').length > 0);
  assert.ok(checkSrc(nsImportBracketUsed, 'src/components/sample.ts').length > 0);
  assert.ok(checkSrc(nsImportDestructured, 'src/components/sample.ts').length > 0);
  assert.ok(checkSrc(dynamicImport, 'src/components/sample.ts').length > 0);
  assert.ok(checkSrc(directImport, 'src/characters/registry.ts').length > 0);
  assert.ok(checkSrc("import { EXPRESSION_PRESETS } from '../../types/live2d';", 'src/characters/helpers/sub.ts').length > 0);

  assert.deepEqual(checkSrc(inlineTypeOnly, 'src/App.tsx'), []);
  assert.deepEqual(checkSrc(fullTypeOnly, 'src/App.tsx'), []);
  assert.deepEqual(checkSrc(nsImportUnused, 'src/components/sample.ts'), []);
  assert.deepEqual(checkSrc(stringLiteral, 'src/App.tsx'), []);
  assert.deepEqual(checkSrc(directImport, 'src/characters/expressions.ts'), []);
  assert.deepEqual(checkSrc('export const EXPRESSION_PRESETS = [];', 'src/types/live2d.ts'), []);
  assert.deepEqual(checkSrc(commented, 'src/App.tsx'), []);
});

function standalonePack(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'live2d-decoupling-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, 'src', 'characters', 'demo');
  const assets = path.join(root, 'public', 'characters', 'demo');
  fs.mkdirSync(dir, { recursive: true });
  fs.mkdirSync(assets, { recursive: true });
  const pack = JSON.parse(fs.readFileSync(new URL('../src/characters/langcore/pack.json', import.meta.url)));
  const source = JSON.parse(fs.readFileSync(new URL('../public/model/rig.json', import.meta.url)));
  const assetBase = './characters/demo';
  const part = source.parts.find(p => p.id === 'back_hair');
  const src = `${assetBase}/part.png`;
  const rig = {
    schema: 2, modelName: 'Demo', canvasWidth: source.canvasWidth, canvasHeight: source.canvasHeight,
    headPivot: [432, 340], neckPivot: [432, 412], eyeLCenter: [480, 278], eyeRCenter: [384, 278],
    mouthCenter: [432, 337], bust: false, parts: [{ ...part, src, pivot: [432, 210] }],
  };
  fs.copyFileSync(new URL(`../public/${part.src}`, import.meta.url), path.join(assets, 'part.png'));
  fs.writeFileSync(path.join(dir, 'pack.json'), JSON.stringify({ ...pack, id: 'demo', assetBase }));
  const rigPath = path.join(assets, 'rig.json');
  fs.writeFileSync(rigPath, JSON.stringify(rig));
  return { root, assets, rigPath, rig };
}

test('pack check scans nested helpers and engine modules for direct access to player presets', (t) => {
  const { root, assets } = standalonePack(t);
  fs.writeFileSync(path.join(assets, 'LICENSE.md'), 'CC-BY-NC-ND-4.0\n');
  const helperDir = path.join(root, 'src', 'characters', 'helpers');
  fs.mkdirSync(helperDir, { recursive: true });
  const cases = {
    'leak.ts': "import { EXPRESSION_PRESETS } from '../../types/live2d';",
    'view.jsx': "import * as B from 'banana-live2d-player'; export const view = <span>{B.EXPRESSION_PRESETS.length}</span>;",
    'reexport.mts': "export * from 'banana-live2d-player';",
    'access.cts': "import B = require('banana-live2d-player'); const {EXPRESSION_PRESETS: presets} = B;",
    'late.mjs': "const presets = B['EXPRESSION_PRESETS']; import * as B from 'banana-live2d-player';",
  };
  for (const [name, src] of Object.entries(cases)) fs.writeFileSync(path.join(helperDir, name), src);
  fs.writeFileSync(path.join(helperDir, 'allowed.ts'),
    "import * as B from 'banana-live2d-player'; export const defaults = B.createDefaultParams();");
  const engine = path.join(root, 'src', 'engine');
  fs.mkdirSync(engine);
  fs.writeFileSync(path.join(engine, 'loader.cjs'), "require('../characters/registry');");

  const { packDirs, violations } = runDecouplingCheck(root);
  assert.deepEqual(packDirs, ['demo']);
  assert.equal(violations.length, Object.keys(cases).length + 1);
  for (const name of Object.keys(cases)) {
    assert.ok(violations.some(v => v.includes(path.join('helpers', name)) && v.includes('EXPRESSION_PRESETS')), name);
  }
  assert.ok(violations.some(v => v.includes(path.join('engine', 'loader.cjs'))));
});

test('checkPackMetadataCompleteness enforces license, assetBase, avatar, 5 locales, and relative ./ rig part paths', () => {
  const validPack = {
    license: 'CC-BY-NC-ND-4.0',
    assetBase: './characters/demo',
    avatar: { candidates: ['avatar.png'], badgeStyle: 'portrait' },
    i18n: {
      'zh-CN': { name: '示例' },
      'zh-TW': { name: '範例' },
      en: { name: 'Demo' },
      ja: { name: 'デモ' },
      ko: { name: '데모' },
    },
  };
  const validRig = {
    parts: [{ id: 'face_base', src: './characters/demo/parts/face_base.png' }],
  };
  assert.deepEqual(
    checkPackMetadataCompleteness({
      pack: validPack,
      rig: validRig,
      packRelPath: 'src/characters/demo/pack.json',
      rigRelPath: 'public/characters/demo/rig.json',
    }),
    []
  );

  const brokenPack = {
    license: '  ',
    assetBase: '',
    avatar: { candidates: [] },
    i18n: {
      'zh-CN': { name: '示例' },
      en: { name: '' },
    },
  };
  const brokenRig = {
    parts: [
      { id: 'abs_part', src: '/characters/demo/parts/abs.png' },
      { id: 'trav_part', src: './characters/../secret.png' },
      null,
    ],
  };
  const violations = checkPackMetadataCompleteness({
    pack: brokenPack,
    rig: brokenRig,
    packRelPath: 'src/characters/demo/pack.json',
    rigRelPath: 'public/characters/demo/rig.json',
  });
  assert.ok(violations.some((v) => v.includes('license')));
  assert.ok(violations.some((v) => v.includes('assetBase')));
  assert.ok(violations.some((v) => v.includes('avatar.candidates')));
  assert.ok(violations.some((v) => v.includes('i18n["zh-TW"].name')));
  assert.ok(violations.some((v) => v.includes('i18n["en"].name')));
  assert.ok(violations.some((v) => v.includes('i18n["ja"].name')));
  assert.ok(violations.some((v) => v.includes('i18n["ko"].name')));
  assert.ok(violations.some((v) => v.includes('abs_part')));
  assert.ok(violations.some((v) => v.includes('trav_part')));
  assert.ok(violations.some((v) => v.includes('<unknown>')));
});

test('runDecouplingCheck requires non-empty LICENSE.md for characters/* packs', (t) => {
  const { root, assets } = standalonePack(t);
  assert.ok(runDecouplingCheck(root).violations.some(v => v.includes('LICENSE.md')));
  fs.writeFileSync(path.join(assets, 'LICENSE.md'), '   \n');
  assert.ok(runDecouplingCheck(root).violations.some(v => v.includes('LICENSE.md')));
  fs.writeFileSync(path.join(assets, 'LICENSE.md'), 'CC-BY-NC-ND-4.0\n');
  assert.deepEqual(runDecouplingCheck(root).violations, []);
});

test('pack check reports invalid rigs at their source path before rendering', (t) => {
  const { root, assets, rig, rigPath } = standalonePack(t);
  fs.writeFileSync(path.join(assets, 'LICENSE.md'), 'CC-BY-NC-ND-4.0\n');
  for (const patch of [{ parts: [] }, { parts: [null] }, { headRange: { x: -1 } }]) {
    fs.writeFileSync(rigPath, JSON.stringify({ ...rig, ...patch }));
    const { violations } = runDecouplingCheck(root);
    assert.ok(violations.some(v => v.includes(path.relative(root, rigPath))), JSON.stringify(patch));
  }
});
