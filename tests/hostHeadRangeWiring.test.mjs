import assert from 'node:assert/strict';
import test from 'node:test';
import { Live2DPhysicsEngine, createDefaultParams, createDefaultPhysicsConfig } from 'banana-live2d-player';
import { configureRigPhysics } from '../src/characters/rigPhysics.ts';

test('a rig swap replaces the previous head range, including a return to the default', () => {
  const config = { ...createDefaultPhysicsConfig(), autoBlink: false, breathEnabled: false };
  function peakHair(...rigs) {
    // Start comparisons at the same breeze phase. A rig reset preserves simulation time.
    const engine = new Live2DPhysicsEngine();
    for (const rig of rigs) configureRigPhysics(engine, rig, {});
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

  const limited = { headRange: { x: 0.5, y: 0.5, z: 0.5 } };
  const full = peakHair({});
  const half = peakHair(limited);
  assert.ok(full > 0.1, 'head motion must move the hair');
  assert.ok(Math.abs(half / full - 0.5) < 0.08, 'half range should halve the impulse');
  assert.ok(Math.abs(peakHair(limited, {}) - full) < 1e-6, 'the next rig should restore full range');
});
