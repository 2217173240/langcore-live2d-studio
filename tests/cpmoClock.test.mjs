import assert from 'node:assert/strict';
import test from 'node:test';
import { createPlayoutClock } from '../scripts/cpmo/playout.ts';

test('playout follows the playing buffer, excluding preroll, gaps, future turns and cancelled time', () => {
  const clock = createPlayoutClock();
  const { generation } = clock.read(0);
  clock.schedule(.2, .8, 1);
  clock.schedule(1, .5, 2);
  assert.deepEqual(clock.read(.1), { playing:false, playedMs:0, turn:1, generation, cut:false });
  assert.deepEqual(clock.read(.6), { playing:true, playedMs:400, turn:1, generation, cut:false });
  assert.deepEqual(clock.read(1.1), { playing:true, playedMs:900, turn:2, generation, cut:false });
  clock.clear(1.2);
  assert.deepEqual(clock.read(4), { playing:false, playedMs:1000, turn:2, generation, cut:true });
  clock.schedule(5, .1, 3);
  clock.schedule(6, .2, 3);
  assert.deepEqual(clock.read(5.5), { playing:false, playedMs:100, turn:3, generation:generation+1, cut:false });
  assert.deepEqual(clock.read(7), { playing:false, playedMs:300, turn:3, generation:generation+1, cut:false });
});
