import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import {
  checkPackReferentialIntegrity,
  checkSourceText,
  isTypeOnlyImportClause,
  stripCommentsPreservingLines,
} from '../scripts/check-character-decoupling.mjs';

const REPO_ROOT = '/virtual-repo';
const CHARS_DIR = path.join(REPO_ROOT, 'src', 'characters');
const ENGINE_DIR = path.join(REPO_ROOT, 'src', 'engine');
const PACK_IDS = ['langcore', 'dafeiyu', 'sori'];

function checkEngine(src, relPath = 'src/engine/sample.ts') {
  return checkSourceText({
    src,
    filePath: path.join(REPO_ROOT, relPath),
    repoRoot: REPO_ROOT,
    charsDir: CHARS_DIR,
    engineDir: ENGINE_DIR,
    packIds: PACK_IDS,
  });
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

test('stripCommentsPreservingLines strips // and /* */ while preserving strings and exact line numbers', () => {
  const src = [
    "const url = 'https://example.com/*not-a-comment*/'; // trailing comment",
    'const escaped = "quote \\" // still string";',
    'const tpl = `line1 // keep',
    '/* also keep */ \\` still tpl`;',
    '/* block comment',
    "   import '../characters/registry';",
    '*/',
    'const ok = 1;',
  ].join('\n');

  const clean = stripCommentsPreservingLines(src);
  assert.equal(clean.split('\n').length, src.split('\n').length);
  assert.match(clean, /https:\/\/example\.com\/\*not-a-comment\*\//);
  assert.match(clean, /still string/);
  assert.match(clean, /\/\* also keep \*\//);
  assert.doesNotMatch(clean, /trailing comment/);
  assert.doesNotMatch(clean, /\.\.\/characters\/registry/);
  assert.equal(clean.split('\n')[7], 'const ok = 1;');
});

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

test('engine allows strictly type-only imports from characters/types across single and multiple lines', () => {
  const validCases = [
    "import type { RigCapabilities } from '../characters/types';",
    "import type { RigCapabilities, EyeGazeConfig } from '../characters/types.ts';",
    "import type {\n  RigCapabilities,\n  EyeGazeConfig,\n} from '../characters/types';",
    "import { type RigCapabilities, type EyeGazeConfig } from '../characters/types';",
    "import {\n  type RigCapabilities,\n  type EyeGazeConfig as Gaze,\n} from '../characters/types.ts';",
    "import type * as CharacterTypes from '../characters/types';",
    "import { foo } from './foo';\nimport type { RigCapabilities } from '../characters/types';",
    "export const version = 1\nimport type { RigCapabilities } from '../characters/types'",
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
});

test('engine rejects multi-line runtime imports, deep relative paths, bare imports, dynamic import(), require(), exports, and value imports of types', () => {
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
      're-export from types',
      "export type { RigCapabilities } from '../characters/types';",
      'src/engine/sample.ts',
    ],
    [
      'star re-export from types',
      "export * from '../characters/types';",
      'src/engine/sample.ts',
    ],
  ];

  for (const [label, src, relPath] of invalidCases) {
    const violations = checkEngine(src, relPath);
    assert.ok(violations.length > 0, `Expected violation for ${label}:\n${src}`);
  }
});

test('isTypeOnlyImportClause distinguishes type-only clauses from value imports', () => {
  assert.equal(isTypeOnlyImportClause('type { A, B }'), true);
  assert.equal(isTypeOnlyImportClause('type * as T'), true);
  assert.equal(isTypeOnlyImportClause('{ type A, type B as C, }'), true);
  assert.equal(isTypeOnlyImportClause('{ A }'), false);
  assert.equal(isTypeOnlyImportClause('{ type A, B }'), false);
  assert.equal(isTypeOnlyImportClause('{ type }'), false);
  assert.equal(isTypeOnlyImportClause('{ type as Foo }'), false);
  assert.equal(isTypeOnlyImportClause('type'), false);
  assert.equal(isTypeOnlyImportClause('{}'), false);
});

test('packPathRegex catches hardcoded character pack paths at arbitrary relative depths', () => {
  assert.ok(checkSrc("const p = '../characters/dafeiyu/pack.json';").length > 0);
  assert.ok(checkSrc("const p = '../../characters/dafeiyu/pack.json';", 'src/a/b/c.ts').length > 0);
  assert.ok(checkSrc("const p = '../../../characters/langcore';", 'src/a/b/c/d.ts').length > 0);
});

test('checkPackReferentialIntegrity validates prop.id, prop.hidesParts, and expression.partVisibility', () => {
  const rig = {
    parts: [{ id: 'face_base' }, { id: 'prop_hat' }, { id: 'hair_bangs' }, { id: 'blush' }],
  };

  const validPack = {
    props: [{ id: 'prop_hat', hidesParts: ['hair_bangs'] }],
    expressions: [{ id: 'shy', partVisibility: { blush: true } }],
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
    expressions: [{ id: 'shy', partVisibility: { blush: true, missing_expr_part: false } }],
  };
  const violations = checkPackReferentialIntegrity({
    pack: brokenPack,
    rig,
    packRelPath: 'src/characters/demo/pack.json',
    rigRelPath: 'public/characters/demo/rig.json',
  });
  assert.equal(violations.length, 3);
  assert.match(violations[0], /prop_missing/);
  assert.match(violations[1], /ghost_part/);
  assert.match(violations[2], /missing_expr_part/);
});
