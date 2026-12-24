import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const readRepoFile = (relPath) =>
  readFileSync(new URL(`../${relPath}`, import.meta.url), 'utf8');

function extractRuleBlock(cssText, selector) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`${escaped}\\s*\\{([\\s\\S]*?)\\n\\}`);
  const match = cssText.match(re);
  assert.ok(match, `Expected CSS rule block for ${selector}`);
  return match[1];
}

function extractRuleBlurPx(block, selector) {
  assert.doesNotMatch(
    block,
    /(?:-webkit-)?backdrop-filter\s*:\s*[^;]*var\(/,
    `${selector} must use literal blur() rather than var() because WebKit drops var() in -webkit-backdrop-filter`
  );
  const stdMatch = block.match(/(?:^|[\r\n]\s*)backdrop-filter\s*:\s*blur\((\d+(?:\.\d+)?)px\)/);
  const webkitMatch = block.match(/-webkit-backdrop-filter\s*:\s*blur\((\d+(?:\.\d+)?)px\)/);
  assert.ok(stdMatch, `Expected literal backdrop-filter blur() in ${selector}`);
  assert.ok(webkitMatch, `Expected literal -webkit-backdrop-filter blur() in ${selector}`);
  assert.equal(stdMatch[1], webkitMatch[1], `Mismatched blur radii in ${selector}`);
  return Number(stdMatch[1]);
}

test('src/index.css caps literal frosted-glass blur radii (WebKit-safe) and provides light/dark solid fallback tokens', () => {
  const css = readRepoFile('src/index.css');

  const baseBlur = extractRuleBlurPx(extractRuleBlock(css, '.hig-material'), '.hig-material');
  const elevatedBlur = extractRuleBlurPx(
    extractRuleBlock(css, '.hig-material-elevated'),
    '.hig-material-elevated'
  );
  const panelBlur = extractRuleBlurPx(
    extractRuleBlock(css, '.hig-material-panel'),
    '.hig-material-panel'
  );

  assert.ok(baseBlur <= 12, `Expected .hig-material blur <= 12px, got ${baseBlur}`);
  assert.ok(elevatedBlur <= 16, `Expected .hig-material-elevated blur <= 16px, got ${elevatedBlur}`);
  assert.ok(panelBlur <= 8, `Expected .hig-material-panel blur <= 8px, got ${panelBlur}`);

  // Ensure both light and dark themes define solid fallback and panel background tokens
  const lightBlockMatch = css.match(/:root,\s*\[data-theme="light"\]\s*\{([\s\S]*?)\n\}/);
  const darkBlockMatch = css.match(/\[data-theme="dark"\]\s*\{([\s\S]*?)\n\}/);
  assert.ok(lightBlockMatch, 'Expected light theme token block');
  assert.ok(darkBlockMatch, 'Expected dark theme token block');

  for (const [name, block] of [
    ['light', lightBlockMatch[1]],
    ['dark', darkBlockMatch[1]],
  ]) {
    assert.match(block, /--hig-panel-bg:/, `${name} theme must define --hig-panel-bg`);
    assert.match(block, /--hig-glass-solid-bg:/, `${name} theme must define --hig-glass-solid-bg`);
    assert.match(
      block,
      /--hig-glass-solid-elevated:/,
      `${name} theme must define --hig-glass-solid-elevated`
    );
  }
});

test('src/index.css disables backdrop-filter on dense panels during active slider drags and under prefers-reduced-transparency', () => {
  const css = readRepoFile('src/index.css');

  assert.match(
    css,
    /\.hig-material-panel:has\(input\[type="range"\]:active\)\s*\{[\s\S]*?backdrop-filter:\s*none;/
  );
  assert.match(
    css,
    /@media\s*\(prefers-reduced-transparency:\s*reduce\)\s*\{[\s\S]*?\.hig-material,\s*[\r\n]+\s*\.hig-material-panel\s*\{[\s\S]*?backdrop-filter:\s*none;[\s\S]*?\.hig-material-elevated\s*\{[\s\S]*?backdrop-filter:\s*none;/
  );
});

test('dense Studio control panels opt into hig-material-panel', () => {
  const inspector = readRepoFile('src/components/InspectorPanel.tsx');
  const dock = readRepoFile('src/components/TrackingDock.tsx');
  const mobile = readRepoFile('src/components/MobileStudioChrome.tsx');

  assert.match(inspector, /hig-material\s+hig-material-panel/);
  assert.match(dock, /hig-material\s+hig-material-panel/);
  assert.match(mobile, /hig-material-elevated\s+hig-material-panel/);
});
