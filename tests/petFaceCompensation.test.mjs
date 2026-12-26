import assert from 'node:assert/strict';
import test from 'node:test';
import { computeEyeAndGazeParams } from 'banana-live2d-player/tracking';

const lookingDown = {
  blinkL: 0.26, blinkR: 0.27, wideL: 0, wideR: 0,
  lookOutL: 0, lookInL: 0.6, lookOutR: 0.6, lookInR: 0,
  lookUp: 0, lookDown: 0.5, eyeSensitivity: 1.15,
};

test('pet compensation keeps eyes open while looking down and mirrors horizontal gaze', () => {
  for (const mirror of [false, true]) {
    const direct = computeEyeAndGazeParams({ ...lookingDown, mirror, petMode: false });
    const pet = computeEyeAndGazeParams({ ...lookingDown, mirror, petMode: true });
    assert.ok(pet.eyeLOpen > direct.eyeLOpen && pet.eyeROpen > direct.eyeROpen);
    assert.ok(pet.eyeLOpen >= 0.92 && pet.eyeROpen >= 0.92);
    assert.ok(Math.abs(pet.gazeY) < Math.abs(direct.gazeY) && Math.abs(pet.gazeY) <= 0.35);
    assert.ok(mirror ? pet.gazeX > 0.5 : pet.gazeX < -0.5);
  }
});

test('downward gaze compensation preserves an intentional wink and a full blink', () => {
  for (const mirror of [false, true]) {
    const wink = { ...lookingDown, petMode: true, mirror, blinkL: 1 };
    const one = computeEyeAndGazeParams(wink);
    assert.equal(mirror ? one.eyeROpen : one.eyeLOpen, 0);
    assert.ok((mirror ? one.eyeLOpen : one.eyeROpen) > 0.9);
    const both = computeEyeAndGazeParams({ ...wink, blinkR: 1 });
    assert.equal(both.eyeLOpen, 0);
    assert.equal(both.eyeROpen, 0);
  }
});
