import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import postcss from 'postcss';

test('Studio slider and thumb rules allow the focus and hover glow to extend beyond the track', () => {
  const css = postcss.parse(readFileSync(new URL('../src/index.css', import.meta.url), 'utf8'));
  const rules = [];
  css.walkRules(/\.studio-slider(?:--[\w-]+)?(?![\w-])/, rule => rules.push(rule));
  assert.ok(rules.length, 'Expected custom range styles');
  for (const rule of rules) {
    rule.walkDecls(decl => {
      if (decl.prop === 'contain') assert.doesNotMatch(decl.value, /\b(?:paint|strict|content)\b/i, rule.selector);
      assert.doesNotMatch(decl.value, /\bscaleX\s*\(/i, rule.selector);
    });
  }
});
