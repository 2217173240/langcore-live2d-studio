import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { PARAM_DEFINITIONS } from 'banana-live2d-player';
import { EXTENSION_HUB_COPY } from '../src/packages/packageI18n.ts';
import { ALL_PLUGIN_PERMISSIONS } from '../src/packages/packageProtocol.ts';

const TRANSLATIONS_PATH = fileURLToPath(new URL('../src/i18n/translations.tsx', import.meta.url));
const EXPECTED_LOCALES = ['zh-CN', 'zh-TW', 'en', 'ja', 'ko'];

function getPropertyName(nameNode, sf) {
  if (ts.isIdentifier(nameNode) || ts.isStringLiteral(nameNode) || ts.isNumericLiteral(nameNode)) {
    return nameNode.text;
  }
  return nameNode.getText(sf);
}

function isNonEmptyValueExpression(node) {
  if (ts.isParenthesizedExpression(node)) {
    return isNonEmptyValueExpression(node.expression);
  }
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
    return node.text.trim().length > 0;
  }
  if (ts.isTemplateExpression(node)) {
    return (
      node.head.text.trim().length > 0 ||
      node.templateSpans.some((span) => span.literal.text.trim().length > 0 || Boolean(span.expression))
    );
  }
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    return isNonEmptyValueExpression(node.left) || isNonEmptyValueExpression(node.right);
  }
  if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) {
    return true;
  }
  return false;
}

function collectObjectLeafEntries(objNode, sf, prefix = '', entries = new Map(), duplicates = []) {
  for (const prop of objNode.properties) {
    assert.ok(
      ts.isPropertyAssignment(prop),
      `Unsupported dictionary property syntax at ${prefix || '<root>'}: ${prop.getText(sf)}`
    );
    const propName = getPropertyName(prop.name, sf);
    const key = prefix ? `${prefix}.${propName}` : propName;
    if (ts.isObjectLiteralExpression(prop.initializer)) {
      collectObjectLeafEntries(prop.initializer, sf, key, entries, duplicates);
    } else {
      if (entries.has(key)) {
        duplicates.push(key);
      }
      entries.set(key, prop.initializer);
    }
  }
  return { entries, duplicates };
}

function readDeclarations(filePath) {
  const sf = ts.createSourceFile(filePath, readFileSync(filePath, 'utf8'), ts.ScriptTarget.Latest, true);
  const topLevelDecls = new Map();
  for (const stmt of sf.statements) {
    if (ts.isVariableStatement(stmt)) {
      for (const decl of stmt.declarationList.declarations) {
        if (ts.isIdentifier(decl.name) && decl.initializer) {
          topLevelDecls.set(decl.name.text, decl.initializer);
        }
      }
    }
  }

  return { sf, topLevelDecls };
}

function declaredLocaleIds({ sf, topLevelDecls }) {
  const localesExpr = topLevelDecls.get('LOCALES');
  assert.ok(localesExpr && ts.isArrayLiteralExpression(localesExpr), 'LOCALES array must be declared');
  return localesExpr.elements.map((el) => {
    assert.ok(ts.isObjectLiteralExpression(el), 'Each LOCALES item must be an object literal');
    const idProp = el.properties.find(
      (p) => ts.isPropertyAssignment(p) && getPropertyName(p.name, sf) === 'id'
    );
    assert.ok(idProp && ts.isPropertyAssignment(idProp) && ts.isStringLiteral(idProp.initializer));
    return idProp.initializer.text;
  });
}

function assertDictionaryParity({ sf, topLevelDecls }, name) {
  const dictsExpr = topLevelDecls.get(name);
  assert.ok(dictsExpr && ts.isObjectLiteralExpression(dictsExpr), `${name} map must be declared`);

  const localeEntries = new Map();
  for (const prop of dictsExpr.properties) {
    assert.ok(ts.isPropertyAssignment(prop), `${name} entries must be property assignments`);
    const locale = getPropertyName(prop.name, sf);
    const target = ts.isIdentifier(prop.initializer)
      ? topLevelDecls.get(prop.initializer.text)
      : prop.initializer;
    assert.ok(
      target && ts.isObjectLiteralExpression(target),
      `Locale "${locale}" must resolve to an object literal`
    );
    const { entries, duplicates } = collectObjectLeafEntries(target, sf);
    assert.deepEqual(duplicates, [], `Locale "${locale}" has duplicate keys: ${duplicates.join(', ')}`);
    localeEntries.set(locale, entries);
  }

  assert.deepEqual([...localeEntries.keys()].sort(), [...EXPECTED_LOCALES].sort());

  const baselineLocale = 'zh-CN';
  const baselineKeys = new Set(localeEntries.get(baselineLocale).keys());
  assert.ok(baselineKeys.size > 0, 'Baseline locale dictionary must not be empty');

  for (const locale of EXPECTED_LOCALES) {
    const entries = localeEntries.get(locale);
    const keys = new Set(entries.keys());
    const missing = [...baselineKeys].filter((k) => !keys.has(k));
    const extra = [...keys].filter((k) => !baselineKeys.has(k));

    assert.deepEqual(missing, [], `Locale "${locale}" is missing keys: ${missing.join(', ')}`);
    assert.deepEqual(extra, [], `Locale "${locale}" has extra keys: ${extra.join(', ')}`);

    const emptyKeys = [];
    for (const [key, expr] of entries) {
      if (!isNonEmptyValueExpression(expr)) {
        emptyKeys.push(key);
      }
    }
    assert.deepEqual(emptyKeys, [], `Locale "${locale}" has empty translation values: ${emptyKeys.join(', ')}`);
  }
  return baselineKeys;
}

test('src/i18n/translations.tsx keeps all 5 locales in exact key parity with non-empty values', () => {
  const source = readDeclarations(TRANSLATIONS_PATH);
  assert.deepEqual(declaredLocaleIds(source).sort(), [...EXPECTED_LOCALES].sort());
  const keys = assertDictionaryParity(source, 'DICTIONARIES');
  for (const { id } of PARAM_DEFINITIONS) {
    assert.ok(keys.has('paramLabels.' + id), 'Missing parameter translation for ' + id);
  }
});

test('Extension Hub explicitly defines every locale, permission and interpolated message', () => {
  const path = fileURLToPath(new URL('../src/packages/packageI18n.ts', import.meta.url));
  assertDictionaryParity(readDeclarations(path), 'EXTENSION_HUB_COPY');
  assert.equal(new Set(Object.values(EXTENSION_HUB_COPY)).size, EXPECTED_LOCALES.length);
  for (const locale of EXPECTED_LOCALES) {
    const copy = EXTENSION_HUB_COPY[locale];
    assert.deepEqual(Object.keys(copy.permissions).sort(), [...ALL_PLUGIN_PERMISSIONS].sort(), locale);
    for (const permission of ALL_PLUGIN_PERMISSIONS) {
      assert.ok(copy.permissions[permission].trim(), `${locale} ${permission}`);
    }
    assert.ok(copy.shareHint('owner/repo').includes('?pkg=owner/repo'), locale);
    const { assembler } = copy;
    const { errors, warnings } = assembler;
    for (const value of [
      copy.localPackArchiveTooLarge(32), copy.localPackFileTooLarge('face.png', 8),
      copy.localPackTotalTooLarge(64), copy.localPackTooManyFiles(300),
      assembler.packIdPreview('avatar'), assembler.layerCount(2, 3), assembler.downloadedToast('avatar.zip'),
      errors.TOO_MANY_PARTS(129, 128), errors.CANVAS_TOO_LARGE('face.png', 5000, 3000, 4096),
      errors.CANVAS_MISMATCH('640×480'), errors.EMPTY_LAYER('face.png'), errors.INVALID_RGBA('face.png'),
      errors.UNSUPPORTED_FILE('face.txt'), errors.DECODE_FAILED('face.png'),
      warnings.DUPLICATE_ROLE('face.png', 'face_base'), warnings.MULTIPLE_FACE_BASE('face.png', 'face_base'),
    ]) {
      assert.ok(typeof value === 'string' && value.trim(), `${locale} has an empty formatted message`);
    }
  }
});
