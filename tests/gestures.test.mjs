import test from 'node:test';
import assert from 'node:assert/strict';
import { GESTURES, GesturePlayer } from '../src/characters/gestures.ts';
import { PARAM_DEFINITIONS, createDefaultParams } from '../src/types/live2d.ts';
import { compileAgentKeyframes } from '../src/engine/agentTimeline.ts';

test('all gestures preserve tracked lips and eyelids, respect authored ranges and release to live control', () => {
  assert.equal(new Set(GESTURES.map(g => g.id)).size, 12);
  const base = { ...createDefaultParams(), ParamMouthOpenY: 0.78, ParamEyeLOpen: 0, ParamEyeROpen: 0.82 };
  for (const g of GESTURES) {
    const start = g.frames[0].params;
    assert.deepEqual(start, g.frames.at(-1).params);
    assert.equal(g.frames.at(-1).t, g.duration);
    assert.ok(Object.values(start).every(v => v === 0));
    const player = new GesturePlayer();
    player.play(g.id);
    const sample = compileAgentKeyframes(g.frames);
    for (let i = 1; i <= Math.ceil(g.duration * 120) + 1; ++i) {
      const p = { ...base };
      player.step(p, 1 / 120, true);
      const expected = sample(i / 120);
      for (const {id, min, max} of PARAM_DEFINITIONS) {
        assert.ok(p[id] >= min && p[id] <= max, g.id + '/' + id);
        assert.ok(Math.abs(p[id] - base[id] - (expected[id] ?? 0)) < 1e-9);
      }
      assert.equal(p.ParamMouthOpenY, base.ParamMouthOpenY);
      assert.equal(p.ParamEyeLOpen, 0);
    }
  }
});

test('interrupt, stop, unsupported rig and rapid retrigger release every offset', () => {
  const player = new GesturePlayer();
  const step = (dt, enabled = true) => {
    const p = createDefaultParams();
    player.step(p, dt, enabled);
    return p;
  };
  player.play('nod');
  const low = step(0.42);
  player.play('shake');
  assert.deepEqual(step(0), low);
  assert.equal(step(0.19).ParamAngleY, 0);
  for (let i = 0; i < 1000; ++i) {
    player.play(GESTURES[i % GESTURES.length].id);
    step(0.04);
  }
  player.play('');
  assert.deepEqual(step(0.19), createDefaultParams());
  player.play('bow');
  assert.deepEqual(step(0.5, false), createDefaultParams());
  assert.deepEqual(step(0.25), createDefaultParams());
});
