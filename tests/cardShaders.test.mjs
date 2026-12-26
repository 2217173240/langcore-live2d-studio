import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { buildStandaloneHoloCardHtml } from '../src/engine/holoCardExport.ts';

function stripGlslComments(source) {
  // Single-pass lexical scan so `/*` inside a `//` line comment cannot swallow subsequent code.
  return source.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, (match) =>
    match.startsWith('/*') ? match.replace(/[^\n]/g, ' ') : ''
  );
}

/**
 * Splits a top-level comma-separated argument list while respecting nested parentheses.
 */
function splitTopLevelArgs(argList) {
  const args = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < argList.length; i++) {
    const ch = argList[i];
    if (ch === '(') depth++;
    else if (ch === ')') {
      depth--;
      if (depth < 0) return null;
    } else if (ch === ',' && depth === 0) {
      args.push(argList.slice(start, i).trim());
      start = i + 1;
    }
  }
  if (depth !== 0) return null;
  const tail = argList.slice(start).trim();
  if (tail.length > 0 || args.length > 0) args.push(tail);
  return args;
}

/**
 * Parses `expr` iff the entire trimmed expression is a single function call `fn(a, b, ...)`.
 * Rejects expressions with trailing binary operators such as `length(rp) - rad` or
 * `clamp(a, 0.0, 1.0) - clamp(b, 0.0, 1.0)`.
 */
function parseSingleCall(expr) {
  const trimmed = expr.trim();
  const header = /^([A-Za-z_]\w*)\s*\(/.exec(trimmed);
  if (!header) return null;
  const openIdx = header[0].length - 1;
  let depth = 0;
  for (let i = openIdx; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (ch === '(') depth++;
    else if (ch === ')') {
      depth--;
      if (depth === 0) {
        if (i !== trimmed.length - 1) return null;
        const args = splitTopLevelArgs(trimmed.slice(openIdx + 1, i));
        return args ? { name: header[1], args } : null;
      }
    }
  }
  return null;
}

function isNonNegativeLiteral(expr) {
  const trimmed = expr.trim();
  if (!/^(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(trimmed)) return false;
  const n = Number(trimmed);
  return Number.isFinite(n) && n >= 0;
}

/**
 * Extracts every `pow(base, exponent)` call with balanced parentheses and 1-based line number.
 */
function extractPowCalls(clean) {
  const calls = [];
  const re = /\bpow\s*\(/g;
  let match;
  while ((match = re.exec(clean)) !== null) {
    const start = match.index + match[0].length;
    let depth = 1;
    let i = start;
    for (; i < clean.length && depth > 0; i++) {
      const ch = clean[i];
      if (ch === '(') depth++;
      else if (ch === ')') depth--;
    }
    assert.equal(depth, 0, `Unbalanced parentheses in pow() call near offset ${match.index}`);
    const args = splitTopLevelArgs(clean.slice(start, i - 1));
    assert.ok(args && args.length === 2, `Expected 2 arguments in pow() call near offset ${match.index}`);
    const line = clean.slice(0, match.index).split('\n').length;
    calls.push({
      line,
      offset: match.index,
      base: args[0],
      exponent: args[1],
      raw: clean.slice(match.index, i),
    });
  }
  return calls;
}

function findBlockEnd(source, openBraceIdx) {
  let depth = 0;
  for (let i = openBraceIdx; i < source.length; i++) {
    if (source[i] === '{') depth++;
    else if (source[i] === '}') {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function isUnitVariable(name, source, offset) {
  // Only trust a single, immutable assignment. A branch guard applies inside its own body.
  const assignments = source.match(new RegExp('\\b' + name + '\\s*(?:[+\\-*/]?=(?!=)|\\+\\+|--)', 'g'));
  if (assignments?.length !== 1) return false;
  const decl = new RegExp('\\bfloat\\s+' + name + '\\s*=\\s*([^;]+);').exec(source);
  if (!decl || decl.index > offset) return false;
  const init = parseSingleCall(decl[1]);
  if (init?.name === 'clamp' && init.args.length === 3 && Number(init.args[1]) === 0 && Number(init.args[2]) === 1) return true;
  const guard = new RegExp('\\bif\\s*\\(\\s*' + name + '\\s*>\\s*0\\.0\\s*&&\\s*' + name + '\\s*<\\s*1\\.0\\s*\\)\\s*\\{').exec(source);
  if (!guard) return false;
  const start = guard.index + guard[0].length - 1;
  return offset > start && offset < findBlockEnd(source, start);
}

function safeBase(base, source, offset) {
  const variable = /^(?:1\.0\s*-\s*)?(\w+)$/.exec(base);
  if (variable) return isUnitVariable(variable[1], source, offset);
  const call = parseSingleCall(base);
  if (!call) return false;
  if (['length', 'abs', 'fract'].includes(call.name)) return call.args.length === 1;
  if (call.name === 'max') return call.args.length === 2 && call.args.some(isNonNegativeLiteral);
  if (call.name === 'clamp') {
    const [, lo, hi] = call.args;
    return call.args.length === 3 && isNonNegativeLiteral(lo) && isNonNegativeLiteral(hi) && Number(lo) <= Number(hi);
  }
  const fn = new RegExp('\\bfloat\\s+' + call.name + '\\s*\\([^)]*\\)\\s*\\{\\s*return\\s+([^;]+);\\s*\\}').exec(source);
  return !!fn && parseSingleCall(fn[1])?.name === 'fract';
}

function safeExponent(expr) {
  const call = parseSingleCall(expr);
  if (call) return /^vec[234]$/.test(call.name) && call.args.length > 0 && call.args.every(safeExponent);
  const terms = expr.split('/').map(v => v.trim());
  if (terms.length > 2 || !terms.every(isNonNegativeLiteral)) return false;
  const value = Number(terms[0]) / Number(terms[1] ?? 1);
  return Number.isFinite(value) && value > 0 && value !== 2;
}

function checkPowers(label, shader) {
  const source = stripGlslComments(shader);
  for (const { line, offset, base, exponent, raw } of extractPowCalls(source)) {
    assert.ok(safeBase(base, source, offset), label + ':' + line + ' possibly negative base in ' + raw);
    assert.ok(safeExponent(exponent), label + ':' + line + ' use positive powers and square explicitly in ' + raw);
  }
}

test('SAR and Holo shaders avoid undefined negative bases and quadratic pow calls on mobile GPUs', () => {
  checkPowers('sar.glsl', fs.readFileSync(new URL('../src/sarCard/sar.glsl', import.meta.url), 'utf8'));
  const studio = fs.readFileSync(new URL('../src/engine/holoCardRenderer.ts', import.meta.url), 'utf8');
  const offline = buildStandaloneHoloCardHtml({
    name: 'Card', aspect: 1.4, depth: 0, contourGlow: 1, foilPower: 1, characterDataUrl: '',
  });
  for (const [label, source] of [['studio', studio], ['offline', offline]]) {
    const shaders = source.split('`').filter(part => part.trimStart().startsWith('#version'));
    assert.ok(shaders.length, label + ' must include WebGL2 shaders');
    for (const shader of shaders) checkPowers(label, shader);
  }
});
