import assert from 'node:assert/strict';
import test from 'node:test';
import { computeCursorGazeTargets } from '../src/engine/cursorGaze.ts';
import { createCoGazeState, resolveSpatialFocus, stepCoGaze } from '../src/engine/spatialFocus.ts';
import { launchPet } from './helpers/petWindow.mjs';
import { HostRenderFrame, petFocusTarget, studioFocusTarget } from '../src/hooks/renderLoopCore.ts';
import { AgentDriverEngine } from '../src/engine/agentDriver.ts';

const view = {
  currentViewRevision: 7,
  viewportWidth: 400, viewportHeight: 600,
  faceOriginCss: { x: 100, y: 100 },
  gazeRadiusCss: { x: 100, y: 100 },
};
const point = { viewRevision: 7, space: 'client-css', x: 200, y: 0 };

test('only explicit Studio observations cross view revisions, direct Agent targets stay strict', () => {
  const frame = new HostRenderFrame();
  frame.updateGeometry({ boundsDip: { x: -550, y: 80, width: 400, height: 600 }, scaleFactor: 2, viewRevision: 17 });
  const driver = new AgentDriverEngine({ role: 'pet', onFocusTarget: target => frame.setFocusPoint(target, 0) });
  const focus = () => frame.resolveFocus(0, null, 400, 600);
  const screen = { ...point, space: 'screen-dip', x: -250, y: 120 };
  driver.setFocusTarget(screen);
  assert.equal(focus(), false);
  const rebased = petFocusTarget(screen, frame.getViewRevision(), 400, 600);
  assert.deepEqual(rebased, { ...screen, viewRevision: 17 });
  driver.setFocusTarget(rebased);
  assert.equal(focus(), true);
  assert.equal(petFocusTarget(point, 17, 400, 600), null);
  assert.equal(studioFocusTarget(point, 8, 800, 900), null);
  const bridge = JSON.parse(JSON.stringify(studioFocusTarget({ ...point, y: 300, ttlMs: 80 }, 7, 800, 900)));
  const client = petFocusTarget(bridge, 17, 400, 600);
  assert.deepEqual([client.x, client.y, client.viewRevision, client.ttlMs], [100, 200, 17, 80]);
  driver.setFocusTarget(client);
  assert.equal(focus(), true);
  driver.setFocusTarget(petFocusTarget(null, 17, 400, 600));
  assert.equal(focus(), false);
  driver.dispose();
});

test('busy edges clear focus without revising the view, including after local rig resets', () => {
  const frame = new HostRenderFrame();
  const geometry = { boundsDip: { x: 0, y: 0, width: 400, height: 600 }, scaleFactor: 1,
    viewRevision: 7, activeWindowId: 'main', userBusy: false };
  frame.updateGeometry(geometry);
  frame.resetCharacter();
  const revision = frame.getViewRevision();
  const fresh = () => frame.setFocusPoint({ ...point, viewRevision: revision }, 0);
  const focus = () => frame.resolveFocus(0, null, 400, 600);
  fresh();
  frame.updateGeometry({ ...geometry, boundsDip: { ...geometry.boundsDip } });
  assert.equal(focus(), true);
  frame.updateGeometry({ ...geometry, userBusy: true });
  assert.equal(frame.isYieldingToUser(), true);
  assert.equal(focus(), false);
  fresh();
  assert.equal(frame.needsAnchor, false);
  frame.updateGeometry(geometry);
  assert.equal(frame.getViewRevision(), revision);
  assert.equal(frame.isYieldingToUser(), false);
  assert.equal(focus(), false);
  fresh();
  assert.equal(focus(), true);
  for (const patch of [{ activeWindowId: 'external' }, { scaleFactor: 2 },
    { boundsDip: { ...geometry.boundsDip, x: 1 } }, { viewRevision: 40 }]) {
    const before = frame.getViewRevision();
    frame.setFocusPoint({ ...point, viewRevision: before });
    assert.equal(focus(), true);
    Object.assign(geometry, patch);
    frame.updateGeometry(geometry);
    assert.equal(focus(), false);
    assert.ok(frame.getViewRevision() > before);
  }
  assert.equal(frame.getViewRevision(), 40);
});

test('negative desktop DIP maps to the same Studio eye anchor at 1x and 2x', () => {
  const expected = computeCursorGazeTargets({
    cursorTarget: { x: 0, y: 0 }, pointerClient: point,
    eyeAnchor: { x: 100, y: 100, radiusX: 100, radiusY: 100 }, eyesOnly: false,
  });
  assert.deepEqual(resolveSpatialFocus(point, view), { ...expected, eyesOnly: false });
  for (const scaleFactor of [1, 2]) {
    const desktop = {
      ...view, scaleFactor,
      windowBoundsDip: { x: -1300, y: -300, width: 400, height: 600 },
    };
    const screenPoint = { ...point, space: 'screen-dip', x: -1100, y: -300 };
    assert.deepEqual(resolveSpatialFocus(screenPoint, desktop), { ...expected, eyesOnly: false });
    const offset = { ...desktop, contentOriginDip: { x: -1290, y: -270 } };
    assert.deepEqual(resolveSpatialFocus({ ...screenPoint, x: -1090, y: -270 }, offset),
      resolveSpatialFocus(point, view));
  }
});

test('inverse content rotation maps asymmetric offsets without rotating Electron DIP twice', () => {
  const client = { ...point, x: 230, y: 70 };
  for (const [rotation, dx, dy] of [[0, 230, 70], [90, 530, 230], [180, 170, 530], [270, 70, 170]]) {
    const swap = rotation % 180 !== 0;
    const windowBoundsDip = { x: -900, y: 40, width: swap ? 600 : 400, height: swap ? 400 : 600 };
    const focus = { ...point, space: 'screen-dip', x: -900 + dx, y: 40 + dy };
    assert.deepEqual(resolveSpatialFocus(focus, { ...view, windowBoundsDip, contentRotationDeg: rotation }),
      resolveSpatialFocus(client, view));
  }
});

test('only a fresh, explicit direction can replace a missing screen transform', () => {
  const focus = { ...point, space: 'screen-dip', x: -999 };
  assert.equal(resolveSpatialFocus(focus, view), null);
  const hint = { ...view, directionHint: { x: 2, y: -0.25 } };
  assert.deepEqual(resolveSpatialFocus(focus, hint), {
    eyeTargetX: 1, eyeTargetY: -0.25, headTargetX: 1, headTargetY: -0.25, eyesOnly: false,
  });
  for (const viewRevision of [6, 8, NaN]) {
    assert.equal(resolveSpatialFocus({ ...focus, viewRevision }, hint), null);
  }
  assert.equal(resolveSpatialFocus({ ...focus, x: Infinity }, hint), null);
  assert.equal(resolveSpatialFocus({ ...focus, space: 'capture-pixels' }, hint), null);
  assert.equal(resolveSpatialFocus(point, { ...view, gazeRadiusCss: undefined }), null);
  assert.equal(resolveSpatialFocus(null, hint), null);
});

test('eyes lead the head, eyesOnly releases head axes, and a stale or expired target eases home', () => {
  const timed = { ...point, ttlMs: 250 };
  const target = resolveSpatialFocus(timed, { ...view, ageMs: 249 });
  const initial = createCoGazeState();
  const following = stepCoGaze({ ...initial, target }, 1 / 60);
  assert.deepEqual(initial, createCoGazeState());
  assert.ok(following.head.x > 0);
  assert.ok(following.eye.x / target.eyeTargetX > following.head.x / target.headTargetX);
  const only = resolveSpatialFocus({ ...point, eyesOnly: true }, view);
  assert.equal(only.headTargetX, 0);
  assert.equal(only.headTargetY, 0);
  const eyes = stepCoGaze({ ...following, target: only }, 1 / 60);
  assert.deepEqual(eyes.head, { x: 0, y: 0 });
  assert.ok(eyes.eye.y > following.eye.y);

  for (const expired of [
    resolveSpatialFocus(timed, { ...view, ageMs: 250 }),
    resolveSpatialFocus(timed, { ...view, ageMs: 251 }),
    resolveSpatialFocus(timed, view),
    resolveSpatialFocus(point, { ...view, currentViewRevision: 8 }),
  ]) {
    assert.equal(expired, null);
    const releasing = stepCoGaze({ ...following, target: expired }, 1 / 60);
    assert.ok(releasing.eye.x > 0 && releasing.eye.x < following.eye.x);
    assert.ok(releasing.head.y > 0 && releasing.head.y < following.head.y);
    const neutral = stepCoGaze(releasing, 2);
    assert.ok(neutral.eye.x < 1e-5 && neutral.head.y < 1e-5);
  }
});

test('Pet geometry observations invalidate on move, resize and display change without changing input', async t => {
  const { api, win, screen, cursor, ignored } = await launchPet(t);
  const input = { ...cursor };
  const passthrough = [...ignored];
  const initial = await api.getWindowGeometry();
  assert.deepEqual(initial.boundsDip, win.getBounds());
  assert.equal((await api.getWindowGeometry()).viewRevision, initial.viewRevision);
  const changes = [];
  const stop = api.onWindowGeometryChanged(next => changes.push(next));
  win.setBounds({ ...win.getBounds(), x: -400 });
  win.emit('move');
  win.setBounds({ ...win.getBounds(), width: 321 });
  win.emit('resize');
  screen.emit('display-metrics-changed', {}, {}, ['rotation']);
  assert.equal(changes[0].boundsDip.x, -400);
  assert.equal(changes[1].boundsDip.width, 321);
  assert.equal(changes.length, 3);
  let prior = initial;
  for (const current of changes) {
    assert.ok(current.viewRevision > prior.viewRevision);
    assert.equal(resolveSpatialFocus({ ...point, viewRevision: prior.viewRevision },
      { ...view, currentViewRevision: current.viewRevision }), null);
    prior = current;
  }
  assert.deepEqual(await api.getWindowGeometry(), prior);
  stop();
  screen.emit('display-added');
  assert.equal(changes.length, 3);
  assert.ok((await api.getWindowGeometry()).viewRevision > prior.viewRevision);
  assert.deepEqual(cursor, input);
  assert.deepEqual(ignored, passthrough);
});
