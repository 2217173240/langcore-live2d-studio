import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const readRepoFile = (relPath) =>
  readFileSync(new URL(`../${relPath}`, import.meta.url), 'utf8');

function extractBlurPx(cssText, varName) {
  const re = new RegExp(`${varName}\\s*:\\s*blur\\((\\d+(?:\\.\\d+)?)px\\)`);
  const match = cssText.match(re);
  return match ? Number(match[1]) : null;
}

test('src/index.css caps frosted-glass blur radii and provides light/dark solid fallback tokens', () => {
  const css = readRepoFile('src/index.css');

  const baseBlur = extractBlurPx(css, '--hig-glass-blur');
  const elevatedBlur = extractBlurPx(css, '--hig-glass-elevated-blur');
  const panelBlur = extractBlurPx(css, '--hig-panel-blur');

  assert.ok(baseBlur !== null && baseBlur <= 12, `Expected --hig-glass-blur <= 12px, got ${baseBlur}`);
  assert.ok(
    elevatedBlur !== null && elevatedBlur <= 16,
    `Expected --hig-glass-elevated-blur <= 16px, got ${elevatedBlur}`
  );
  assert.ok(panelBlur !== null && panelBlur <= 8, `Expected --hig-panel-blur <= 8px, got ${panelBlur}`);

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
