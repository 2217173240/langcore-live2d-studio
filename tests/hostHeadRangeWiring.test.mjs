import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_PHYSICS_CHAINS, Live2DPhysicsEngine, createDefaultParams, createDefaultPhysicsConfig } from 'banana-live2d-player';
import { configureRigPhysics } from '../src/characters/rigPhysics.ts';
import { parseRenderConfig } from '../src/characters/packSpecParsers.ts';

test('a rig swap replaces head range, custom chains and hair tuning, including a return to defaults', () => {
  const config = { ...createDefaultPhysicsConfig(), autoBlink: false, breathEnabled: false };
  function peakHair(...rigs) {
    // Start comparisons at the same breeze phase. A rig reset preserves simulation time.
    const engine = new Live2DPhysicsEngine();
    for (const { rig = {}, render } of rigs) configureRigPhysics(engine, rig, parseRenderConfig(render, 'pack.json'));
    engine.reset();
    const input = createDefaultParams();
    for (let i = 0; i < 30; i++) engine.update(1 / 60, input, config, false);
    input.ParamAngleX = 30;
    let peak = 0;
    for (let i = 0; i < 90; i++) {
      const output = engine.update(1 / 60, input, config, false);
      peak = Math.max(peak, Math.abs(output.ParamHairSide1));
    }
    return peak;
  }

  const limited = { rig: { headRange: { x: 0.5, y: 0.5, z: 0.5 } } };
  const muted = { render: { hairPhysics: { damping: 1, impulse: 0 } } };
  const noSideHair = { rig: { physics: DEFAULT_PHYSICS_CHAINS.filter(
    chain => !chain.outputs.some(o => o.param === 'ParamHairSide1')
  ) } };
  const full = peakHair({});
  const half = peakHair(limited);
  assert.ok(full > 0.1, 'head motion must move the hair');
  assert.ok(Math.abs(half / full - 0.5) < 0.08, 'half range should halve the impulse');
  assert.ok(peakHair(muted) < full * 0.1, 'zero hair impulse should suppress the head-turn kick');
  assert.equal(peakHair(noSideHair), 0);
  for (const rig of [limited, muted, noSideHair]) {
    assert.ok(Math.abs(peakHair(rig, {}) - full) < 1e-6, 'the next rig should restore default motion');
  }
});
