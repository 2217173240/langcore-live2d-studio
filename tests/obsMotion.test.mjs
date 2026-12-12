import test from 'node:test';
import assert from 'node:assert/strict';
import { ObsMotion } from '../src/engine/obsMotion.ts';
import { OBS_PARAM_ORDER } from '../src/types/obsBridge.ts';

const frame = (ts, x, control = true) => ({
  ts, params: [x], ...(control && { control: [-x], allowAutoBlink: false, lookAtCursor: true }),
});

test('between two 60 Hz poses the viewer samples a bounded interval, then holds the exact endpoint', () => {
  const motion = new ObsMotion();
  const pose = motion.pose;
  assert.equal(motion.age(10), Infinity);
  assert.equal(motion.sample(10), undefined);
  motion.push(frame(1000, -8), 200);
  motion.sample(203);
  assert.equal(pose.ParamAngleX, -8);
  motion.push(frame(1016, 8), 216);
  for (const t of [216, 220, 224, 228, 232, 280]) {
    const info = motion.sample(t);
    assert.equal(motion.pose, pose);
    assert.equal(pose.ParamAngleX, Math.min(8, t - 220));
    assert.equal(motion.control.ParamAngleX + pose.ParamAngleX, 0);
    assert.equal(info.allowAutoBlink, false);
    assert.equal(info.lookAtCursor, true);
  }
  assert.equal(motion.age(316), 100);
  motion.clear();
  assert.equal(motion.age(316), Infinity);
  assert.equal(motion.sample(316), undefined);
  motion.push(frame(1032, 22), 233);
  motion.sample(233);
  assert.equal(pose.ParamAngleX, 22);
});

test('no tween across a stale source, heartbeat, clock reversal, guest change, or legacy frame boundary', () => {
  for (const [next, receipt] of [
    [frame(1017, 10), 100], [frame(1300, 10), 35], [frame(999, 10), 35], [frame(1000, 10), 35],
    [frame(1017, 10, false), 35], [{ ...frame(1017, 10), params: [10, 15] }, 35],
  ]) {
    const m = new ObsMotion();
    m.push(frame(1000, -20), 18);
    m.sample(18);
    m.push(next, receipt);
    m.sample(receipt);
    assert.equal(m.pose.ParamAngleX, 10);
  }
  const m = new ObsMotion();
  m.push({ params: OBS_PARAM_ORDER.map(() => 1), ts: 10 }, 10);
  m.sample(10);
  m.push({ params: Array(45).fill(0), ts: 27 }, 27);
  m.sample(27);
  assert.equal(m.pose.ParamLipPress, 0);
  assert.equal(m.pose.ParamMouthSmileL, 0);
  assert.equal(m.pose.ParamAngleX, 0);
});

test('sampling stays on the input trajectory at every refresh rate and catches up within 12 ms', () => {
  for (const fps of [30, 60, 75, 90, 100, 120, 144, 240]) {
    const m = new ObsMotion();
    let prev = 0;
    for (let i = 0; i < 1000; i++) {
      const stamp = Math.round(1000 * (i + 1) / fps);
      const value = 25 * Math.sin(stamp / 250);
      m.push(frame(stamp, value), stamp);
      for (let age = 0; age <= 12; age++) {
        m.sample(stamp + age);
        assert.ok(m.pose.ParamAngleX >= Math.min(prev, value) - 1e-8);
        assert.ok(m.pose.ParamAngleX <= Math.max(prev, value) + 1e-8);
      }
      assert.equal(m.pose.ParamAngleX, value);
      prev = value;
    }
  }
});
