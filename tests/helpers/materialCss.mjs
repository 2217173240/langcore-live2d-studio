import assert from 'node:assert/strict';
import postcss from 'postcss';

// Chromium ignores the WebKit-only spelling. Check what ships after CSS optimization.
export function assertMaterialCss(css) {
  const missing = new Set(['.hig-material', '.hig-material-elevated', '.hig-material-panel']);
  const rules = [];
  postcss.parse(css).walkRules(/\.hig-material\b/, rule => rules.push(rule));
  for (const rule of rules) {
    const filters = new Map(rule.nodes.filter(node => node.type === 'decl')
      .map(({ prop, value }) => [prop, value]));
    const value = filters.get('backdrop-filter');
    if (!value && !filters.has('-webkit-backdrop-filter')) continue;
    assert.equal(value, filters.get('-webkit-backdrop-filter'), rule.selector);
    if (value === 'none') continue;
    assert.match(value, /\bblur\([\d.]+px\)/, rule.selector);
    assert.doesNotMatch(value, /var\(/, rule.selector);
    for (const selector of rule.selectors) missing.delete(selector);
  }
  assert.deepEqual([...missing], [], 'Missing frosted materials in production CSS');
}
