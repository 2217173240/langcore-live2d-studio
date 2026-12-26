import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { PNG } from 'pngjs';
import { compositeOver } from '../src/export/psdComposite.ts';

test('PSD preview matches straight-alpha source-over across all four canvas edges', () => {
  const { width, height, data: rgba } = PNG.sync.read(
    readFileSync(new URL('../public/model/avatar.png', import.meta.url))
  );
  // Overlap antialiased layers on a canvas with a different row stride.
  const w = width + 13;
  const h = height + 7;
  const actual = Buffer.alloc(w * h * 4);
  const expected = Buffer.alloc(actual.length);
  for (const [left, top, opacity] of [[-37, -23, 1], [29, 41, 0.37], [7, -11, 0], [w, 0, 1]]) {
    compositeOver(actual, w, h, { rgba, width, height, left, top, opacity });

    // Sample each destination pixel independently, without the clipped loop or opaque shortcut.
    for (let d = 0; d < expected.length; d += 4) {
      const x = (d / 4) % w - left;
      const y = Math.floor(d / 4 / w) - top;
      if (x < 0 || x >= width || y < 0 || y >= height) continue;
      const s = (y * width + x) * 4;
      const sa = rgba[s + 3] / 255 * opacity;
      if (!sa) continue;
      const da = expected[d + 3] / 255;
      const alpha = sa + da * (1 - sa);
      for (let c = 0; c < 3; c++) {
        expected[d + c] = Math.round((rgba[s + c] * sa + expected[d + c] * da * (1 - sa)) / alpha);
      }
      expected[d + 3] = Math.round(alpha * 255);
    }
    assert.ok(actual.equals(expected), JSON.stringify({ left, top, opacity }));
  }
});
