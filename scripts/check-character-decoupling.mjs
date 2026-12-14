import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const SCRIPT_PATH = fileURLToPath(import.meta.url);
const REPO_ROOT = path.resolve(path.dirname(SCRIPT_PATH), '..');

/**
 * Strips JS/TS `//` and `/* ... *\/` comments while preserving `'...'`, `"..."`, and `` `...` ``
 * string literals (respecting `\` escapes). Every stripped non-newline character is replaced
 * with a space so line numbers and character offsets stay 1:1 with the original source.
 */
export function stripCommentsPreservingLines(src) {
  let out = '';
  let i = 0;
  const n = src.length;
  while (i < n) {
    const ch = src[i];
    const next = src[i + 1];

    if (ch === "'" || ch === '"' || ch === '`') {
      const quote = ch;
      const allowMultiline = quote === '`';
      out += ch;
      i++;
      while (i < n) {
        const c = src[i];
        out += c;
        i++;
        if (c === '\\' && i < n) {
          out += src[i];
          i++;
        } else if (c === quote) {
          break;
        } else if (!allowMultiline && c === '\n') {
          break;
        }
      }
      continue;
    }

    if (ch === '/' && next === '/') {
      while (i < n && src[i] !== '\n') {
        out += src[i] === '\r' ? '\r' : ' ';
        i++;
      }
      continue;
    }

    if (ch === '/' && next === '*') {
      out += '  ';
      i += 2;
      while (i < n) {
        if (src[i] === '*' && src[i + 1] === '/') {
          out += '  ';
          i += 2;
          break;
        }
        out += src[i] === '\n' || src[i] === '\r' ? src[i] : ' ';
        i++;
      }
      continue;
    }

    out += ch;
    i++;
  }
  return out;
}

function lineNumberAt(text, index) {
  let line = 1;
  for (let i = 0; i < index; i++) {
    if (text.charCodeAt(i) === 10) line++;
  }
  return line;
}

/**
 * Returns true iff an `import <clause> from '...'` clause imports exclusively TypeScript types
 * (`import type ...` or `import { type A, type B } from ...`), never runtime values.
 */
export function isTypeOnlyImportClause(clause) {
  const trimmed = clause.trim();
  if (/^type(?:\s*(?:\{|\*)|\s+(?!as\b)[$\w]+)/.test(trimmed)) {
    return true;
  }
  if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) {
    return false;
  }
  const inner = trimmed.slice(1, -1).trim();
  if (inner.length === 0) return false;
  const parts = inner.split(',');
  if (parts[parts.length - 1].trim() === '') {
    parts.pop();
  }
  if (parts.length === 0) return false;
  return parts.every((item) => /^type\s+(?!as\b)[$\w]+(?:\s+as\s+[$\w]+)?$/.test(item.trim()));
}

const IMPORT_EXPORT_FROM_RE =
  /\b(import|export)\s+((?:type(?:\s*(?=\{|\*)|\s+))?(?:\*(?:\s+as\s+[$\w]+)?|\{[^;'"`()=]*\}|[$\w]+(?:\s*,\s*(?:\*\s+as\s+[$\w]+|\{[^;'"`()=]*\}))?))\s+from\s*(['"`])((?:\.\.?\/)+characters(?:\/[^'"`]*)?)\3/g;

const BARE_IMPORT_RE =
  /\bimport\s*(['"`])((?:\.\.?\/)+characters(?:\/[^'"`]*)?)\1/g;

const DYNAMIC_IMPORT_OR_REQUIRE_RE =
  /\b(?:import|require)\s*\(\s*(['"`])((?:\.\.?\/)+characters(?:\/[^'"`]*)?)\1\s*\)/g;

/**
 * Scans a single source file (comment-stripped across newlines) for character decoupling and
 * structural engine import boundary violations.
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
  const relPath = path.relative(repoRoot, filePath);
  const absFile = path.resolve(filePath);
  const absCharsDir = path.resolve(charsDir);
  const absEngineDir = path.resolve(engineDir);
  const inEngine = absFile.startsWith(`${absEngineDir}${path.sep}`);

  const cleanSrc = stripCommentsPreservingLines(src);
  const rawLines = src.split('\n');
  const lineText = (idx) => (rawLines[idx - 1] ?? '').trim();

  if (packIds.length > 0) {
    const escapedPackIds = packIds.map((id) => id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    const packAlternation = escapedPackIds.join('|');
    const forbiddenRegex = new RegExp(`['"\`](${packAlternation})['"\`]`, 'g');
    const packPathRegex = new RegExp(
      `['"\`](?:\\.\\.?\\/)+characters\\/(?:${packAlternation})(?=[/'"\`])`,
      'g'
    );
    const enginePackPathRegex = new RegExp(
      `characters\\/(?:${packAlternation})(?![a-zA-Z0-9_-])`,
      'gi'
    );

    const reportedLines = new Set();
    for (const match of cleanSrc.matchAll(forbiddenRegex)) {
      const line = lineNumberAt(cleanSrc, match.index);
      if (!reportedLines.has(line)) {
        reportedLines.add(line);
        violations.push(`${relPath}:${line}: ${lineText(line)}`);
      }
    }

    for (const match of cleanSrc.matchAll(packPathRegex)) {
      const line = lineNumberAt(cleanSrc, match.index);
      if (!reportedLines.has(line)) {
        reportedLines.add(line);
        violations.push(`${relPath}:${line}: ${lineText(line)}`);
      }
    }

    if (inEngine) {
      for (const match of cleanSrc.matchAll(enginePackPathRegex)) {
        const line = lineNumberAt(cleanSrc, match.index);
        violations.push(`${relPath}:${line}: character pack path in engine (${lineText(line)})`);
      }
    }
  }

  if (inEngine) {
    const allowedTypesTarget = path.join(absCharsDir, 'types');
    const resolveSpec = (spec) =>
      path.resolve(path.dirname(absFile), spec.replace(/\.(?:[cm]?[jt]sx?)$/, ''));

    for (const match of cleanSrc.matchAll(IMPORT_EXPORT_FROM_RE)) {
      const [, kind, clause, , spec] = match;
      const line = lineNumberAt(cleanSrc, match.index);
      const resolved = resolveSpec(spec);
      if (resolved !== allowedTypesTarget) {
        violations.push(
          `${relPath}:${line}: engine must not import character runtime modules (${lineText(line)})`
        );
      } else if (kind !== 'import' || !isTypeOnlyImportClause(clause)) {
        violations.push(
          `${relPath}:${line}: engine may only use type-only imports from characters/types (${lineText(line)})`
        );
      }
    }

    for (const match of cleanSrc.matchAll(BARE_IMPORT_RE)) {
      const line = lineNumberAt(cleanSrc, match.index);
      violations.push(
        `${relPath}:${line}: engine must not use bare side-effect import from characters (${lineText(line)})`
      );
    }

    for (const match of cleanSrc.matchAll(DYNAMIC_IMPORT_OR_REQUIRE_RE)) {
      const line = lineNumberAt(cleanSrc, match.index);
      violations.push(
        `${relPath}:${line}: engine must not dynamically import or require characters modules (${lineText(line)})`
      );
    }
  }

  return violations;
}

/**
 * Verifies pack-to-rig referential integrity: every declared `prop.id`, `prop.hidesParts[*]`,
 * and `expression.partVisibility` key must exist in the pack's `rig.json` `parts`.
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
    : pack?.expressions && typeof pack.expressions === 'object'
      ? Object.entries(pack.expressions)
      : [];

  for (const [exprLabel, expr] of exprEntries) {
    const partVisibility = expr?.partVisibility;
    if (partVisibility && typeof partVisibility === 'object' && !Array.isArray(partVisibility)) {
      for (const partId of Object.keys(partVisibility)) {
        if (!partIds.has(partId)) {
          violations.push(
            `${packRelPath}: expression "${exprLabel}" partVisibility "${partId}" does not exist in ${rigRelPath}`
          );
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
    if (typeof pack.license !== 'string' || pack.license.trim().length === 0) {
      violations.push(`${packRelPath} must declare a non-empty license field`);
    }
    const assetBaseRel = String(pack.assetBase || `./characters/${id}`)
      .replace(/^\.\//, '')
      .replace(/\/+$/, '');
    const rigFile = typeof pack.rig === 'string' && pack.rig.length > 0 ? pack.rig : 'rig.json';
    const rigPath = path.join(repoRoot, 'public', assetBaseRel, rigFile);
    const rigRelPath = path.relative(repoRoot, rigPath);
    if (!fs.existsSync(rigPath)) {
      violations.push(`Missing ${rigRelPath}`);
      continue;
    }
    const rig = JSON.parse(fs.readFileSync(rigPath, 'utf-8'));
    if (assetBaseRel.startsWith('characters/') && rig.schema !== 2) {
      violations.push(`${rigRelPath} must declare schema: 2`);
    }
    for (const p of rig.parts) {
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
