import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { launchPet } from './helpers/petWindow.mjs';
import {
  computeCornerResizeBounds,
  getDefaultBounds,
  PET_ASPECT_RATIO,
  projectCornerWidth,
  scaleBoundsFromCenter,
  scaleBoundsFromTopLeft,
  validateBoundsOnDisplays,
} from '../electron/petBounds.cjs';

const primary = { x: 0, y: 0, width: 1920, height: 1040 };
const defaults = { x: 1556, y: 556, width: 340, height: 460 };

test('startup and reset place the pet 24px from the bottom-right, fitting short displays', () => {
  assert.deepEqual(getDefaultBounds(primary), defaults);
  const small = { x: -640, y: -360, width: 640, height: 360 };
  assert.deepEqual(getDefaultBounds(small), { x: -290, y: -360, width: 266, height: 360 });
  assert.deepEqual(validateBoundsOnDisplays(null, [small], small), getDefaultBounds(small));
});

test('restore keeps a secondary monitor position and recovers it on unplug', () => {
  const secondary = { ...primary, x: 1920 };
  const saved = { x: 2100, y: 300, width: 400, height: 541 };
  assert.deepEqual(validateBoundsOnDisplays(saved, [primary, secondary], primary), saved);
  assert.deepEqual(validateBoundsOnDisplays(saved, [primary], primary), defaults);
});

test('a temporary fallback stays put on reconnect and keeps the saved position until the user moves it', async t => {
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] });
  const secondary = { ...primary, x: 1920 };
  const savedBounds = { x: 2300, y: 220, width: 400, height: 541 };
  for (const action of ['click', 'drag', 'reset']) {
    const workAreas = [primary, secondary];
    const { win, api, cursor, parent, screen, boundsFile } = await launchPet(t, { workAreas, savedBounds });
    win.emit('ready-to-show');
    workAreas.pop();
    screen.emit('display-removed', {}, { workArea: secondary });
    assert.deepEqual(win.getBounds(), defaults);
    if (action === 'reset') {
      parent.emit('message', { type: 'command', action: 'reset-bounds' });
    } else {
      api.startDrag();
      if (action === 'drag') cursor.x -= 100;
      t.mock.timers.tick(50);
      api.endDrag();
    }
    t.mock.timers.tick(500);
    workAreas.push(secondary);
    screen.emit('display-added', {}, { workArea: secondary });
    const expected = action === 'drag' ? { ...defaults, x: 1456 } : defaults;
    assert.deepEqual(win.getBounds(), expected);
    win.emit('close');
    const saved = JSON.parse(readFileSync(boundsFile, 'utf8'));
    const restarted = await launchPet(t, { workAreas, savedBounds: saved });
    assert.deepEqual(restarted.win.getBounds(), action === 'click' ? savedBounds : expected);
  }
});

test('a DPI change refreshes the window region without moving an edge-tucked pet', async t => {
  const workArea = { ...primary, height: 680 };
  const savedBounds = { x: -120, y: 0, width: 505, height: 683 };
  const { screen, win, events } = await launchPet(t, { platform: 'win32', savedBounds, workArea });
  win.emit('ready-to-show');
  const before = events.length;
  screen.emit('display-metrics-changed', {}, { workArea, scaleFactor: 1.5 }, ['scaleFactor']);
  assert.ok(events.slice(before).includes('shape'));
  assert.deepEqual(win.getBounds(), savedBounds);
});

test('a shorter work area keeps the resize corner in reach on change and on restart', async t => {
  const workArea = { ...primary };
  const savedBounds = { x: 20, y: 20, width: 680, height: 920 };
  const { screen, win, boundsFile } = await launchPet(t, { workArea, savedBounds });
  win.emit('ready-to-show');
  workArea.height = 560;
  screen.emit('display-metrics-changed', {}, { workArea }, ['workArea']);
  const fitted = win.getBounds();
  assert.equal(fitted.height, workArea.height);
  assert.equal(fitted.y, workArea.y);
  assert.equal(fitted.x, savedBounds.x);
  assert.equal(fitted.width, Math.round(560 * 17 / 23));
  win.emit('close');
  const saved = JSON.parse(readFileSync(boundsFile, 'utf8'));
  assert.deepEqual(saved, savedBounds);
  const restarted = await launchPet(t, { workArea, savedBounds: saved });
  assert.deepEqual(restarted.win.getBounds(), fitted);
  restarted.win.emit('close');
  assert.deepEqual(JSON.parse(readFileSync(restarted.boundsFile, 'utf8')), savedBounds);
});

test('unplugging the display during a drag recovers the pet and saves the new position', async t => {
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] });
  const secondary = { ...primary, x: -1920 };
  const workAreas = [primary, secondary];
  const savedBounds = { x: -1300, y: 210, width: 400, height: 541 };
  const { win, api, cursor, screen, boundsFile } = await launchPet(t, { workAreas, savedBounds });
  win.emit('ready-to-show');
  api.startDrag();
  cursor.x += 50;
  t.mock.timers.tick(50);
  assert.equal(win.getBounds().x, -1250);
  workAreas.pop();
  screen.emit('display-removed', {}, { workArea: secondary });
  cursor.x += 50;
  t.mock.timers.tick(500);
  assert.deepEqual(win.getBounds(), defaults);
  assert.deepEqual(JSON.parse(readFileSync(boundsFile, 'utf8')), defaults);
});

test('showing a hidden pet recovers it even if the display change was missed', async t => {
  const workArea = { ...primary };
  const { win, parent } = await launchPet(t, { workArea });
  win.emit('ready-to-show');
  parent.emit('message', { type: 'command', action: 'toggle-visible' });
  assert.equal(win.isVisible(), false);
  Object.assign(workArea, { width: 800, height: 600 });
  parent.emit('message', { type: 'show' });
  assert.equal(win.isVisible(), true);
  assert.deepEqual(win.getBounds(), { x: 436, y: 116, width: 340, height: 460 });
});

test('native hide and show preserve a returning display but recover a missing one', async t => {
  const secondary = { ...primary, x: 1920 };
  const workAreas = [primary, secondary];
  const savedBounds = { x: 2100, y: 300, width: 400, height: 541 };
  const { win, screen } = await launchPet(t, { workAreas, savedBounds });
  win.emit('ready-to-show');
  for (const returns of [true, false]) {
    win.hide();
    workAreas.pop();
    screen.emit('display-removed', {}, { workArea: secondary });
    assert.equal(win.isVisible(), false);
    if (returns) workAreas.push(secondary);
    win.showInactive();
    assert.deepEqual(win.getBounds(), returns ? savedBounds : defaults);
  }
});

test('a work area change keeps a reachable edge position until too little remains visible', async t => {
  const workArea = { ...primary };
  const savedBounds = { x: 1200, y: 60, width: 340, height: 460 };
  const { win, screen } = await launchPet(t, { workArea, savedBounds });
  win.emit('ready-to-show');
  workArea.width = 1336;
  screen.emit('display-metrics-changed', {}, { workArea }, ['workArea']);
  assert.deepEqual(win.getBounds(), savedBounds);
  workArea.width--;
  screen.emit('display-metrics-changed', {}, { workArea }, ['workArea']);
  assert.deepEqual(win.getBounds(), { x: 971, y: 556, width: 340, height: 460 });
});

test('display replacement waits for a usable work area before resetting the pet', async t => {
  const workArea = { ...primary, x: -1920 };
  const workAreas = [workArea];
  const savedBounds = { x: -1300, y: 210, width: 400, height: 541 };
  const { win, screen } = await launchPet(t, { workArea, workAreas, savedBounds });
  win.emit('ready-to-show');
  workAreas.pop();
  screen.emit('display-removed', {}, { workArea });
  assert.deepEqual(win.getBounds(), savedBounds);
  Object.assign(workArea, primary);
  workAreas.push(workArea);
  screen.emit('display-added', {}, { workArea });
  assert.deepEqual(win.getBounds(), defaults);
});

test('corner projection grows continuously across dx=30, dy=29,30,31 through native resize IPC', async t => {
  const start = { x: 200, y: 150, width: 340, height: 460 };
  const { win, cursor, api } = await launchPet(t, { savedBounds: start });
  const y = cursor.y;
  api.startResize();
  cursor.x += 30;
  const widths = [];
  const projected = [];
  for (const dy of [29, 30, 31]) {
    cursor.y = y + dy;
    api.resizeMove();
    const bounds = computeCornerResizeBounds(start, 30, dy, primary, PET_ASPECT_RATIO);
    assert.deepEqual(win.getBounds(), bounds);
    widths.push(bounds.width);
    projected.push(projectCornerWidth(start, 30, dy));
  }
  api.endResize();
  const slope = 340 * 460 / (340 ** 2 + 460 ** 2);
  for (const i of [1, 2]) {
    assert.ok(projected[i] > projected[i - 1]);
    assert.ok(Math.abs(projected[i] - projected[i - 1] - slope) < 1e-10);
  }
  // Adjacent measurements can round to the same whole DIP.
  assert.deepEqual(widths, [364, 365, 365]);
});

test('corner projection respects perpendicular travel, size limits and the display work area', () => {
  const start = { x: 200, y: 150, width: 340, height: 460 };
  assert.deepEqual(computeCornerResizeBounds(start, 46, -34, primary), start);
  assert.deepEqual(computeCornerResizeBounds(start, -5000, -5000), { ...start, width: 120, height: 162 });
  assert.deepEqual(computeCornerResizeBounds(start, 5000, 5000), { ...start, width: 900, height: 1218 });
  const small = { x: -640, y: -360, width: 640, height: 360 };
  assert.deepEqual(computeCornerResizeBounds(start, 5000, 5000, small),
    { x: -266, y: -360, width: 266, height: 360 });
  assert.deepEqual(computeCornerResizeBounds({ ...start, height: 340 }, 20, 20, primary, 1),
    { ...start, width: 360, height: 360 });
});

test('corner resize preserves the top-left and the 17:23 aspect ratio at both limits', () => {
  const start = { x: 200, y: 150, width: 340, height: 460 };
  for (const [target, width, height] of [[80, 120, 162], [510, 510, 690], [1600, 900, 1218]]) {
    assert.deepEqual(scaleBoundsFromTopLeft(start, target), { x: 200, y: 150, width, height });
  }
});

test('wheel scaling preserves the center and corner resize only moves the opposite corner', () => {
  const start = { x: 200, y: 150, width: 340, height: 460 };
  assert.deepEqual(scaleBoundsFromCenter(start, 1.5, primary),
    { x: 115, y: 35, width: 510, height: 690 });
  assert.deepEqual(scaleBoundsFromTopLeft(start, 510, primary),
    { x: 200, y: 150, width: 510, height: 690 });
});

test('wheel and corner resize stay on screen at the edges of mixed displays', () => {
  const bottomRight = { x: 960, y: 300, width: 340, height: 460 };
  const leftEdge = { x: -1900, y: -600, width: 340, height: 460 };
  const narrow = { x: 20, y: 100, width: 240, height: 325 };
  for (const [area, start] of [
    [{ x: 0, y: 0, width: 1280, height: 720 }, bottomRight],
    [{ x: -1920, y: -1080, width: 1920, height: 1040 }, leftEdge],
    [{ x: 0, y: 0, width: 300, height: 800 }, narrow],
  ]) {
    for (const next of [
      scaleBoundsFromCenter(start, 2, area),
      scaleBoundsFromTopLeft(start, 800, area),
    ]) {
      assert.ok(next.width > start.width && next.height > start.height);
      assert.ok(next.x >= area.x && next.x + next.width <= area.x + area.width);
      assert.ok(next.y >= area.y && next.y + next.height <= area.y + area.height);
      assert.ok(Math.abs(next.width - next.height * 17 / 23) <= 1);
    }
  }
});
