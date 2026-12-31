// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import { semanticHint, textureUrl } from '../src/cpmo/stage.ts';
import { createMask, trackContacts } from '../src/cpmo/stageInput.ts';

test('only active playout takes the speaking floor; cuts preserve work, mute and permission state', () => {
  const ready = { active: true, playing: false, muted: false, running: 0 };
  assert.equal(semanticHint(ready, 'speaking'), 'listening');
  assert.equal(semanticHint({ ...ready, muted: true }, 'listening'), 'idle');
  assert.equal(semanticHint({ ...ready, active: false, playing: true }, 'speaking'), 'idle');
  const concurrent = { ...ready, playing: true, running: 2 };
  assert.equal(semanticHint(concurrent, 'tool'), 'speaking');
  assert.equal(semanticHint({ ...concurrent, interrupt: true }, 'speaking'), 'working');
  assert.equal(semanticHint({ ...concurrent, active: false }, 'idle'), 'working');
  assert.equal(semanticHint({ ...ready, running: 1, pendingPermission: true }, 'tool'), 'listening');
  assert.equal(semanticHint(ready, 'thinking'), 'thinking');
  assert.equal(semanticHint(ready, 'error'), 'error');
});

test('rig parts are local PNG/WebP data inside the selected pack', () => {
  const base = new URL('http://localhost/pet/role-packages/fixture/');
  for (const root of ['./model', './characters/fixture']) {
    for (const image of ['hair_01.png', 'eye-L.webp']) {
      assert.equal(textureUrl(base, root, root + '/parts/' + image), base.href + 'parts/' + image);
    }
    for (const src of ['https://example.com/part.png', 'data:text/javascript,x', './other/parts/eye.png',
      root + '/parts/../secret.png', root + '/parts/%2e%2e.png', root + '/parts/rig.js']) {
      assert.throws(() => textureUrl(base, root, src));
    }
  }
});

function replaceGlobal(t, name, value) {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, name);
  Object.defineProperty(globalThis, name, { value, configurable: true });
  t.after(() => {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor);
    else delete globalThis[name];
  });
}

test('alpha mask maps logical canvas pixels and is invalidated on resize and teardown', t => {
  const data = new Uint8ClampedArray(80 * 80 * 4);
  data[(20 * 80 + 40) * 4 + 3] = 255;
  const ctx = { clearRect() {}, drawImage() {}, getImageData: () => ({ data }) };
  replaceGlobal(t, 'document', { createElement: () => ({ getContext: () => ctx }) });
  const mask = createMask();
  assert.equal(mask.maskExtent(), null);
  mask.measure({}, 320, 400);
  assert.deepEqual(mask.maskExtent(), { left: 160, right: 164 });
  assert.equal(mask.hitTest(160, 100), true);
  assert.equal(mask.hitTest(164, 100), false);
  assert.equal(mask.hitTest(-1, 100), false);
  mask.clear();
  assert.equal(mask.hitTest(160, 100), false);
  assert.equal(mask.bounds(), null);
});

test('only the host-confirmed click becomes a contact, never a drag, voice wake or blur', t => {
  replaceGlobal(t, 'window', new EventTarget());
  const canvas = Object.assign(new EventTarget(), {
    getBoundingClientRect: () => ({ left: 10, top: 20, width: 200, height: 400 }),
  });
  const mask = { hitTest: x => x >= 40, bounds: () => ({ y: 20, height: 300 }) };
  const lifetime = new AbortController();
  let inputs = 0;
  const contacts = trackContacts(canvas, mask, () => inputs++, lifetime.signal);
  const mouse = (type, x = 110, y = 220) => Object.assign(new Event(type), { button: 0, clientX: x, clientY: y });
  assert.equal(contacts.consume(), null);
  canvas.dispatchEvent(mouse('mousedown', 15));
  assert.equal(inputs, 0);
  canvas.dispatchEvent(mouse('mousedown'));
  assert.equal(contacts.held(), true);
  window.dispatchEvent(mouse('mouseup')); // drag rejected by host
  assert.equal(contacts.consume(), null);
  const taps = [];
  window.addEventListener('mouseup', event => {
    // Node's EventTarget resets eventPhase between listeners. In Chromium the
    // host handler runs in the bubbling phase of the same captured mouseup.
    Object.defineProperty(event, 'eventPhase', { value: Event.BUBBLING_PHASE });
    taps.push(contacts.consume());
  });
  canvas.dispatchEvent(mouse('mousedown'));
  window.dispatchEvent(mouse('mouseup'));
  assert.deepEqual(taps[0], { kind: 'contact', phase: 'up', dtMs: taps[0].dtMs, region: 'middle', uv: [.5, .5] });
  assert.ok(Number.isInteger(taps[0].dtMs) && taps[0].dtMs >= 0);
  assert.equal(contacts.consume(), null);
  canvas.dispatchEvent(mouse('mousedown'));
  window.dispatchEvent(new Event('blur'));
  window.dispatchEvent(mouse('mouseup'));
  assert.equal(taps[1], null);
  lifetime.abort();
  canvas.dispatchEvent(mouse('mousedown'));
  assert.equal(contacts.held(), false);
  assert.equal(inputs, 3);
});
