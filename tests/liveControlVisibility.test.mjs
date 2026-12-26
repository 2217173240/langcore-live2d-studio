import test from 'node:test';
import assert from 'node:assert/strict';
import { observeLiveControl } from '../src/components/liveControlVisibility.ts';

test('controls stay live without IntersectionObserver', () => {
  const events = [];
  observeLiveControl(new EventTarget(), live => events.push(live));
  assert.deepEqual(events, [true]);
});
