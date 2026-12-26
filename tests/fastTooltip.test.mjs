import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeTooltipPosition,
  parseTooltipText,
} from '../src/utils/fastTooltip.ts';

test('parseTooltipText extracts genuine trailing keyboard shortcuts without misclassifying prose', () => {
  assert.deepEqual(parseTooltipText('线框模式 (W)'), { label: '线框模式', shortcut: 'W' });
  assert.deepEqual(parseTooltipText('Undo (⌘Z)'), { label: 'Undo', shortcut: '⌘Z' });
  assert.deepEqual(parseTooltipText('Redo (⌘⇧Z)'), { label: 'Redo', shortcut: '⌘⇧Z' });
  assert.deepEqual(parseTooltipText('Recenter (0)'), { label: 'Recenter', shortcut: '0' });
  assert.deepEqual(parseTooltipText('Command Palette (Ctrl+K)'), {
    label: 'Command Palette',
    shortcut: 'Ctrl+K',
  });
  assert.deepEqual(parseTooltipText('Help (F1)'), { label: 'Help', shortcut: 'F1' });
  assert.deepEqual(parseTooltipText('Custom Label', 'Shift+D'), {
    label: 'Custom Label',
    shortcut: 'Shift+D',
  });

  // Prose parentheticals must remain untouched.
  assert.deepEqual(parseTooltipText('View post on X (Twitter)'), {
    label: 'View post on X (Twitter)',
    shortcut: null,
  });
  assert.deepEqual(parseTooltipText('Recenter view (double-click)'), {
    label: 'Recenter view (double-click)',
    shortcut: null,
  });
  assert.deepEqual(parseTooltipText('Drag to resize proportionally (or scroll wheel)'), {
    label: 'Drag to resize proportionally (or scroll wheel)',
    shortcut: null,
  });
  assert.deepEqual(
    parseTooltipText(
      'Pop out an always-on-top Mini Stage (Chrome/Edge Document PiP with standard opaque window frame)'
    ),
    {
      label:
        'Pop out an always-on-top Mini Stage (Chrome/Edge Document PiP with standard opaque window frame)',
      shortcut: null,
    }
  );
});

test('computeTooltipPosition flips near viewport edges and clamps horizontally', () => {
  const viewport = { viewportWidth: 1280, viewportHeight: 800, padding: 5, offset: 7 };
  // Top toolbar button -> flips below anchor
  const topBarPos = computeTooltipPosition({
    anchor: { left: 1200, top: 18, right: 1234, bottom: 52, width: 34, height: 34 },
    tooltipWidth: 140,
    tooltipHeight: 28,
    ...viewport,
  });
  assert.equal(topBarPos.side, 'bottom');
  assert.equal(topBarPos.y, 52 + viewport.offset);
  assert.equal(topBarPos.x + 140, viewport.viewportWidth - viewport.padding);

  // Bottom HUD button -> stays above anchor
  const bottomHudPos = computeTooltipPosition({
    anchor: { left: 600, top: 744, right: 628, bottom: 772, width: 28, height: 28 },
    tooltipWidth: 100,
    tooltipHeight: 28,
    ...viewport,
  });
  assert.equal(bottomHudPos.side, 'top');
  assert.equal(bottomHudPos.y + 28, 744 - viewport.offset);
  assert.equal(bottomHudPos.x + 100 / 2, (600 + 628) / 2);

  // Far left button -> clamps to viewport padding
  const leftEdgePos = computeTooltipPosition({
    anchor: { left: 4, top: 20, right: 32, bottom: 48, width: 28, height: 28 },
    tooltipWidth: 120,
    tooltipHeight: 28,
    ...viewport,
  });
  assert.equal(leftEdgePos.side, 'bottom');
  assert.equal(leftEdgePos.x, viewport.padding);
});
