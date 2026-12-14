import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import ts from 'typescript';

const SCRIPT_PATH = fileURLToPath(import.meta.url);
const REPO_ROOT = path.resolve(path.dirname(SCRIPT_PATH), '..');

function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function getScriptKind(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  switch (ext) {
    case '.tsx':
      return ts.ScriptKind.TSX;
    case '.ts':
    case '.mts':
    case '.cts':
      return ts.ScriptKind.TS;
    case '.jsx':
      return ts.ScriptKind.JSX;
    case '.js':
    case '.mjs':
    case '.cjs':
      return ts.ScriptKind.JS;
    default:
      return ts.ScriptKind.TS;
  }
}

function isInsideDir(targetPath, dirPath) {
  const rel = path.relative(dirPath, targetPath);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function parseSpecifierTarget(spec, absFile, absRepoRoot) {
  if (typeof spec !== 'string' || spec.length === 0) return null;
  const normalized = spec.replace(/\\/g, '/');
  const queryIndex = normalized.search(/[?#]/);
  const hasQueryOrHash = queryIndex !== -1;
  const cleanSpec = hasQueryOrHash ? normalized.slice(0, queryIndex) : normalized;

  let resolved = null;
  if (
    cleanSpec === '.' ||
    cleanSpec === '..' ||
    cleanSpec.startsWith('./') ||
    cleanSpec.startsWith('../')
  ) {
    resolved = path.resolve(path.dirname(absFile), cleanSpec);
  } else if (cleanSpec.startsWith('/src/')) {
    resolved = path.resolve(absRepoRoot, cleanSpec.slice(1));
  }

  if (!resolved) return null;
  const withoutExt = resolved.replace(/(?:\.d)?\.[cm]?[jt]sx?$/i, '');
  return { resolved, withoutExt, hasQueryOrHash };
}

function getStringLiteralText(node) {
  if (!node) return null;
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
    return node.text;
  }
  return null;
}

/**
 * Returns true iff an AST `ts.ImportClause` imports exclusively TypeScript types
 * (`import type ...` or `import { type A, type B } from ...`), never runtime values.
 */
function isTypeOnlyImportClauseNode(importClause) {
  if (!importClause) return false;
  if (importClause.isTypeOnly) return true;
  if (importClause.name) return false;
  const bindings = importClause.namedBindings;
  if (!bindings || !ts.isNamedImports(bindings) || bindings.elements.length === 0) {
    return false;
  }
  return bindings.elements.every((el) => el.isTypeOnly);
}

function extractCallSpecifiers(callNode) {
  const specs = [];
  const expr = callNode.expression;
  let kind = null;
  let allowGlobNegation = false;

  if (expr.kind === ts.SyntaxKind.ImportKeyword) {
    kind = 'dynamic-import';
  } else if (
    (ts.isIdentifier(expr) && expr.text === 'require') ||
    (ts.isPropertyAccessExpression(expr) &&
      ts.isIdentifier(expr.expression) &&
      expr.expression.text === 'require' &&
      expr.name.text === 'resolve')
  ) {
    kind = 'require';
  } else if (
    ts.isPropertyAccessExpression(expr) &&
    (expr.name.text === 'glob' || expr.name.text === 'globEager') &&
    ts.isMetaProperty(expr.expression) &&
    expr.expression.keywordToken === ts.SyntaxKind.ImportKeyword &&
    expr.expression.name.text === 'meta'
  ) {
    kind = 'import-meta-glob';
    allowGlobNegation = true;
  }

  if (!kind || callNode.arguments.length === 0) {
    return { kind: null, specs };
  }

  const collectFromArg = (arg) => {
    if (ts.isParenthesizedExpression(arg)) {
      collectFromArg(arg.expression);
    } else if (ts.isConditionalExpression(arg)) {
      collectFromArg(arg.whenTrue);
      collectFromArg(arg.whenFalse);
    } else if (ts.isStringLiteral(arg) || ts.isNoSubstitutionTemplateLiteral(arg)) {
      specs.push(allowGlobNegation ? arg.text.replace(/^!+/, '') : arg.text);
    } else if (ts.isTemplateExpression(arg)) {
      specs.push(allowGlobNegation ? arg.head.text.replace(/^!+/, '') : arg.head.text);
    } else if (allowGlobNegation && ts.isArrayLiteralExpression(arg)) {
      for (const el of arg.elements) {
        collectFromArg(el);
      }
    }
  };

  collectFromArg(callNode.arguments[0]);
  return { kind, specs };
}

/**
 * Parses a single JS/TS source file with the TypeScript compiler AST and checks
 * character decoupling and structural engine import boundary invariants.
 */
export function checkSourceText({
  src,
  filePath,
  repoRoot = REPO_ROOT,
  charsDir = path.join(repoRoot, 'src', 'characters'),
  engineDir = path.join(repoRoot, 'src', 'engine'),
  packIds,
}) {
  const violations = [];
  const absRepoRoot = path.resolve(repoRoot);
  const absFile = path.resolve(filePath);
  const relPath = path.relative(absRepoRoot, absFile);
  const absCharsDir = path.resolve(charsDir);
  const absEngineDir = path.resolve(engineDir);
  const inEngine = isInsideDir(absFile, absEngineDir);
  const allowedTypesTarget = path.join(absCharsDir, 'types');

  const sf = ts.createSourceFile(
    absFile,
    src,
    ts.ScriptTarget.Latest,
    true,
    getScriptKind(absFile)
  );
  const rawLines = src.split('\n');
  const lineOf = (node) => sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
  const lineText = (line) => (rawLines[line - 1] ?? '').trim();

  const packSet = new Set(packIds);
  const enginePackPathRegex =
    packIds.length > 0
      ? new RegExp(
          `(?<![a-zA-Z0-9_-])characters\\/(?:${packIds
            .map((id) => id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
            .join('|')})(?![a-zA-Z0-9_-])`,
          'i'
        )
      : null;

  const reportedLiteralLines = new Set();

  function checkLiteralToken(node, text, isWholeLiteral) {
    if (packIds.length === 0) return;

    const line = lineOf(node);
    let flaggedGeneral = false;

    if (isWholeLiteral && packSet.has(text)) {
      flaggedGeneral = true;
    } else {
      const target = parseSpecifierTarget(text, absFile, absRepoRoot);
      if (target && isInsideDir(target.resolved, absCharsDir)) {
        const relToChars = path.relative(absCharsDir, target.resolved);
        const firstSegment = relToChars ? relToChars.split(path.sep)[0] : '';
        if (firstSegment && packSet.has(firstSegment)) {
          flaggedGeneral = true;
        }
      }
    }

    if (flaggedGeneral && !reportedLiteralLines.has(line)) {
      reportedLiteralLines.add(line);
      violations.push(`${relPath}:${line}: ${lineText(line)}`);
    }

    if (inEngine && enginePackPathRegex && enginePackPathRegex.test(text)) {
      violations.push(`${relPath}:${line}: character pack path in engine (${lineText(line)})`);
    }
  }

  function checkEngineModuleTarget(node, spec, checkFn) {
    const target = parseSpecifierTarget(spec, absFile, absRepoRoot);
    if (!target || !isInsideDir(target.resolved, absCharsDir)) return;
    const isAllowedTypes = !target.hasQueryOrHash && target.withoutExt === allowedTypesTarget;
    checkFn(lineOf(node), isAllowedTypes);
  }

  function visit(node) {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      checkLiteralToken(node, node.text, true);
    } else if (
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddle(node) ||
      ts.isTemplateTail(node)
    ) {
      checkLiteralToken(node, node.text, false);
    }

    if (inEngine) {
      if (ts.isImportDeclaration(node)) {
        const spec = getStringLiteralText(node.moduleSpecifier);
        if (spec !== null) {
          checkEngineModuleTarget(node, spec, (line, isAllowedTypes) => {
            if (!node.importClause) {
              violations.push(
                `${relPath}:${line}: engine must not use bare side-effect import from characters (${lineText(line)})`
              );
            } else if (!isAllowedTypes) {
              violations.push(
                `${relPath}:${line}: engine must not import character runtime modules (${lineText(line)})`
              );
            } else if (!isTypeOnlyImportClauseNode(node.importClause)) {
              violations.push(
                `${relPath}:${line}: engine may only use type-only imports from characters/types (${lineText(line)})`
              );
            }
          });
        }
      } else if (ts.isExportDeclaration(node)) {
        const spec = getStringLiteralText(node.moduleSpecifier);
        if (spec !== null) {
          checkEngineModuleTarget(node, spec, (line) => {
            violations.push(
              `${relPath}:${line}: engine must not re-export from characters (${lineText(line)})`
            );
          });
        }
      } else if (ts.isImportEqualsDeclaration(node)) {
        if (ts.isExternalModuleReference(node.moduleReference)) {
          const spec = getStringLiteralText(node.moduleReference.expression);
          if (spec !== null) {
            checkEngineModuleTarget(node, spec, (line) => {
              violations.push(
                `${relPath}:${line}: engine must not import characters via import = require() (${lineText(line)})`
              );
            });
          }
        }
      } else if (ts.isCallExpression(node)) {
        const { kind, specs } = extractCallSpecifiers(node);
        if (kind) {
          for (const spec of specs) {
            checkEngineModuleTarget(node, spec, (line) => {
              violations.push(
                `${relPath}:${line}: engine must not dynamically import, require, or glob characters modules (${lineText(line)})`
              );
            });
          }
        }
      } else if (ts.isImportTypeNode(node)) {
        if (ts.isLiteralTypeNode(node.argument)) {
          const spec = getStringLiteralText(node.argument.literal);
          if (spec !== null) {
            checkEngineModuleTarget(node, spec, (line, isAllowedTypes) => {
              if (!isAllowedTypes) {
                violations.push(
                  `${relPath}:${line}: engine may only reference characters/types in import() type (${lineText(line)})`
                );
              }
            });
          }
        }
      }
    }

    ts.forEachChild(node, visit);
  }

  visit(sf);

  return violations;
}

const REQUIRED_PACK_LOCALES = ['zh-CN', 'zh-TW', 'en', 'ja', 'ko'];

/**
 * Verifies pack metadata completeness and rig part path hygiene:
 * - non-empty `license`, `assetBase`, and `avatar.candidates`
 * - all 5 Studio UI locales (`zh-CN`, `zh-TW`, `en`, `ja`, `ko`) with non-empty `name`
 * - relative `./` part `src` paths in `rig.json` (no absolute URLs or `..` traversal)
 */
export function checkPackMetadataCompleteness({
  pack,
  rig,
  packRelPath = 'pack.json',
  rigRelPath = 'rig.json',
}) {
  const violations = [];

  if (typeof pack?.license !== 'string' || pack.license.trim().length === 0) {
    violations.push(`${packRelPath} must declare a non-empty license field`);
  }

  if (typeof pack?.assetBase !== 'string' || pack.assetBase.trim().length === 0) {
    violations.push(`${packRelPath} must declare a non-empty assetBase field`);
  }

  const avatarOk =
    isPlainObject(pack?.avatar) &&
    Array.isArray(pack.avatar.candidates) &&
    pack.avatar.candidates.length > 0 &&
    pack.avatar.candidates.every((c) => typeof c === 'string' && c.trim().length > 0);
  if (!avatarOk) {
    violations.push(`${packRelPath} must declare avatar.candidates with at least one non-empty path`);
  }

  if (!isPlainObject(pack?.i18n)) {
    violations.push(`${packRelPath} must declare an i18n map for ${REQUIRED_PACK_LOCALES.join(', ')}`);
  } else {
    for (const locale of REQUIRED_PACK_LOCALES) {
      const copy = pack.i18n[locale];
      if (!isPlainObject(copy) || typeof copy.name !== 'string' || copy.name.trim().length === 0) {
        violations.push(`${packRelPath} must declare non-empty i18n["${locale}"].name`);
      }
    }
  }

  if (Array.isArray(rig?.parts)) {
    for (const p of rig.parts) {
      if (typeof p?.src !== 'string' || !p.src.startsWith('./') || p.src.includes('..')) {
        violations.push(`${rigRelPath}: part "${p?.id ?? '<unknown>'}" src must be a relative "./..." path (got "${p?.src}")`);
      }
    }
  }

  return violations;
}

/**
 * Verifies pack-to-rig referential integrity: every declared `prop.id`, `prop.hidesParts[*]`,
 * and `expression.partVisibility` key must exist in the pack's `rig.json` `parts`. Also
 * validates `expression.params` (plain object of finite numbers) and `expression.partVisibility`
 * (plain object of booleans) when present, while ignoring unknown extra fields.
 */
export function checkPackReferentialIntegrity({
  pack,
  rig,
  packRelPath = 'pack.json',
  rigRelPath = 'rig.json',
}) {
  const violations = [];
  const partIds = new Set(Array.isArray(rig?.parts) ? rig.parts.map((p) => p.id) : []);

  if (Array.isArray(pack?.props)) {
    for (const prop of pack.props) {
      if (typeof prop?.id !== 'string' || !partIds.has(prop.id)) {
        violations.push(`${packRelPath}: prop.id "${prop?.id}" does not exist in ${rigRelPath}`);
      }
      if (Array.isArray(prop?.hidesParts)) {
        for (const hiddenId of prop.hidesParts) {
          if (typeof hiddenId !== 'string' || !partIds.has(hiddenId)) {
            violations.push(
              `${packRelPath}: prop "${prop?.id}" hidesParts "${hiddenId}" does not exist in ${rigRelPath}`
            );
          }
        }
      }
    }
  }

  const exprEntries = Array.isArray(pack?.expressions)
    ? pack.expressions.map((expr, idx) => [expr?.id ?? `#${idx}`, expr])
    : isPlainObject(pack?.expressions)
      ? Object.entries(pack.expressions)
      : [];

  for (const [exprLabel, expr] of exprEntries) {
    if (expr?.params !== undefined) {
      if (!isPlainObject(expr.params)) {
        violations.push(`${packRelPath}: expression "${exprLabel}" params must be a plain object`);
      } else {
        for (const [paramKey, paramVal] of Object.entries(expr.params)) {
          if (typeof paramVal !== 'number' || !Number.isFinite(paramVal)) {
            violations.push(
              `${packRelPath}: expression "${exprLabel}" params["${paramKey}"] must be a finite number`
            );
          }
        }
      }
    }

    if (expr?.partVisibility !== undefined) {
      if (!isPlainObject(expr.partVisibility)) {
        violations.push(
          `${packRelPath}: expression "${exprLabel}" partVisibility must be a plain object`
        );
      } else {
        for (const [partId, visible] of Object.entries(expr.partVisibility)) {
          if (typeof visible !== 'boolean') {
            violations.push(
              `${packRelPath}: expression "${exprLabel}" partVisibility["${partId}"] must be a boolean`
            );
          }
          if (!partIds.has(partId)) {
            violations.push(
              `${packRelPath}: expression "${exprLabel}" partVisibility "${partId}" does not exist in ${rigRelPath}`
            );
          }
        }
      }
    }
  }

  return violations;
}

export function runDecouplingCheck(repoRoot = REPO_ROOT) {
  const srcRoot = path.join(repoRoot, 'src');
  const charsDir = path.join(srcRoot, 'characters');
  const engineDir = path.join(srcRoot, 'engine');

  const packDirs = fs
    .readdirSync(charsDir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name);

  if (packDirs.length === 0) {
    return { packDirs, violations: ['No character packs found in src/characters/'] };
  }

  const violations = [];

  function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (full === charsDir) continue;
      if (entry.isDirectory()) {
        walk(full);
      } else if (/\.(ts|tsx|js|mjs)$/.test(entry.name)) {
        const src = fs.readFileSync(full, 'utf-8');
        violations.push(
          ...checkSourceText({
            src,
            filePath: full,
            repoRoot,
            charsDir,
            engineDir,
            packIds: packDirs,
          })
        );
      }
    }
  }

  walk(srcRoot);

  // Also verify every pack.json resolves to a valid rig.json, all part PNGs exist under public/,
  // and all prop / expression part references exist in rig.json.
  for (const id of packDirs) {
    const packJsonPath = path.join(charsDir, id, 'pack.json');
    const packRelPath = path.relative(repoRoot, packJsonPath);
    if (!fs.existsSync(packJsonPath)) {
      violations.push(`Missing ${packRelPath}`);
      continue;
    }
    const pack = JSON.parse(fs.readFileSync(packJsonPath, 'utf-8'));
    const assetBaseRel = String(pack.assetBase || `./characters/${id}`)
      .replace(/^\.\//, '')
      .replace(/\/+$/, '');
    const rigFile = typeof pack.rig === 'string' && pack.rig.length > 0 ? pack.rig : 'rig.json';
    const rigPath = path.join(repoRoot, 'public', assetBaseRel, rigFile);
    const rigRelPath = path.relative(repoRoot, rigPath);
    if (assetBaseRel.startsWith('characters/')) {
      const licensePath = path.join(repoRoot, 'public', assetBaseRel, 'LICENSE.md');
      const licenseRelPath = path.relative(repoRoot, licensePath);
      if (!fs.existsSync(licensePath) || fs.readFileSync(licensePath, 'utf-8').trim().length === 0) {
        violations.push(`Missing or empty ${licenseRelPath}`);
      }
    }
    if (!fs.existsSync(rigPath)) {
      violations.push(
        ...checkPackMetadataCompleteness({
          pack,
          rig: null,
          packRelPath,
          rigRelPath,
        })
      );
      violations.push(`Missing ${rigRelPath}`);
      continue;
    }
    const rig = JSON.parse(fs.readFileSync(rigPath, 'utf-8'));
    violations.push(
      ...checkPackMetadataCompleteness({
        pack,
        rig,
        packRelPath,
        rigRelPath,
      })
    );
    if (assetBaseRel.startsWith('characters/') && rig.schema !== 2) {
      violations.push(`${rigRelPath} must declare schema: 2`);
    }
    for (const p of rig.parts) {
      if (typeof p.src !== 'string' || !p.src.startsWith('./') || p.src.includes('..')) continue;
      const assetPath = path.join(repoRoot, 'public', p.src.replace(/^\.\//, ''));
      if (!fs.existsSync(assetPath)) {
        violations.push(`Missing part PNG: ${p.src}`);
      }
    }
    violations.push(
      ...checkPackReferentialIntegrity({
        pack,
        rig,
        packRelPath,
        rigRelPath,
      })
    );
  }

  return { packDirs, violations };
}

const isMain =
  Boolean(process.argv[1]) && path.resolve(process.argv[1]) === path.resolve(SCRIPT_PATH);

if (isMain) {
  const { packDirs, violations } = runDecouplingCheck(REPO_ROOT);
  if (violations.length > 0) {
    console.error(
      'Character decoupling check FAILED:\n' + violations.map((v) => `  - ${v}`).join('\n')
    );
    process.exit(1);
  }
  console.log(
    `PASS: Character decoupling verified (${packDirs.length} standalone packs: ${packDirs.join(', ')}, 0 hardcoded literals in src/).`
  );
}
