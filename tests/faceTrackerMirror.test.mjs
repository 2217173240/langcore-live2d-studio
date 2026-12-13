import test from 'node:test';
import assert from 'node:assert/strict';
import {
  WebcamFaceTracker,
  mapWebcamBodyPosition,
  mapWebcamHeadAngles,
  matrixToEulerDeg,
  matrixToTranslation,
} from '../src/engine/faceTracker.ts';
import {
  IPhoneVtsTracker,
  mapIphoneBodyPosition,
  mapIphoneHeadAngles,
  wrapAngleDeltaDeg,
} from '../src/engine/iphoneTracker.ts';
import { createDefaultTrackingConfig } from '../src/types/live2d.ts';

/**
 * Build a 4x4 column-major rotation + translation matrix R = Rz(roll) * Ry(yaw) * Rx(pitch),
 * matching MediaPipe FaceLandmarker's OpenGL right-handed column-major layout
 * (+X image-right, +Y image-up, +Z toward camera).
 */
function buildColumnMajorTransform(yawDeg, pitchDeg, rollDeg, tx = 0, ty = 0, tz = -40) {
  const rad = Math.PI / 180;
  const x = pitchDeg * rad;
  const y = yawDeg * rad;
  const z = rollDeg * rad;
  const cx = Math.cos(x);
  const sx = Math.sin(x);
  const cy = Math.cos(y);
  const sy = Math.sin(y);
  const cz = Math.cos(z);
  const sz = Math.sin(z);

  const r00 = cz * cy;
  const r01 = cz * sy * sx - sz * cx;
  const r02 = cz * sy * cx + sz * sx;
  const r10 = sz * cy;
  const r11 = sz * sy * sx + cz * cx;
  const r12 = sz * sy * cx - cz * sx;
  const r20 = -sy;
  const r21 = cy * sx;
  const r22 = cy * cx;

  // Column-major: col 0, col 1, col 2, col 3
  return new Float32Array([
    r00, r10, r20, 0,
    r01, r11, r21, 0,
    r02, r12, r22, 0,
    tx, ty, tz, 1,
  ]);
}

test('matrixToEulerDeg extracts ZYX Euler angles from MediaPipe column-major 4x4 matrices', () => {
  const m = buildColumnMajorTransform(-22, -15, 18, -1.5, 2.0, -45.0);
  const euler = matrixToEulerDeg(m);
  assert.ok(Math.abs(euler.yaw - -22) < 1e-4, `expected yaw -22, got ${euler.yaw}`);
  assert.ok(Math.abs(euler.pitch - -15) < 1e-4, `expected pitch -15, got ${euler.pitch}`);
  assert.ok(Math.abs(euler.roll - 18) < 1e-4, `expected roll 18, got ${euler.roll}`);

  // Singular gimbal-lock branches (yaw = +90 deg and -90 deg)
  for (const gimbalYaw of [90, -90]) {
    const singular = buildColumnMajorTransform(gimbalYaw, -25, 0);
    const sEuler = matrixToEulerDeg(singular);
    assert.ok(
      Math.abs(sEuler.yaw - gimbalYaw) < 1e-4,
      `expected singular yaw ${gimbalYaw}, got ${sEuler.yaw}`
    );
    assert.ok(
      Math.abs(sEuler.pitch - -25) < 1e-4,
      `expected singular pitch -25 at yaw=${gimbalYaw}, got ${sEuler.pitch}`
    );
    assert.equal(sEuler.roll, 0);
  }
});

test('mapWebcamHeadAngles keeps pitch up->up and aligns yaw/roll mirror parity', () => {
  const zeroCal = { yaw: 0, pitch: 0, roll: 0 };

  // In an unflipped webcam (+X image-right, +Y image-up, +Z toward camera):
  // - User looking UP (chin raised): nose tilts toward +Y => Rx(-15) => rawPitch = -15
  const lookUp = matrixToEulerDeg(buildColumnMajorTransform(0, -15, 0));
  // - User turning head toward SCREEN RIGHT: nose turns toward image-left (-X) => Ry(-20) => rawYaw = -20
  const turnRight = matrixToEulerDeg(buildColumnMajorTransform(-20, 0, 0));
  // - User tilting head toward SCREEN RIGHT (right shoulder): top tilts image-left (CCW) => Rz(+20) => rawRoll = +20
  const tiltRight = matrixToEulerDeg(buildColumnMajorTransform(0, 0, 20));

  // Mirror ON (mirror view: screen-right user motion -> screen-right avatar motion)
  const upMirror = mapWebcamHeadAngles(lookUp, zeroCal, 1, true);
  assert.ok(upMirror.pitchDeg > 15, `expected ParamAngleY > 0 when looking up (mirror=true), got ${upMirror.pitchDeg}`);

  const rightMirror = mapWebcamHeadAngles(turnRight, zeroCal, 1, true);
  assert.ok(rightMirror.yawDeg > 20, `expected ParamAngleX > 0 when turning screen-right (mirror=true), got ${rightMirror.yawDeg}`);

  const tiltMirror = mapWebcamHeadAngles(tiltRight, zeroCal, 1, true);
  assert.ok(tiltMirror.rollDeg > 18, `expected ParamAngleZ > 0 when tilting screen-right (mirror=true), got ${tiltMirror.rollDeg}`);

  // Mirror OFF (anatomical/stage view: looking up stays up; yaw & roll flip to avatar's own right = screen left)
  const upDirect = mapWebcamHeadAngles(lookUp, zeroCal, 1, false);
  assert.ok(upDirect.pitchDeg > 15, `expected ParamAngleY > 0 when looking up (mirror=false), got ${upDirect.pitchDeg}`);

  const rightDirect = mapWebcamHeadAngles(turnRight, zeroCal, 1, false);
  assert.ok(rightDirect.yawDeg < -20, `expected ParamAngleX < 0 when turning screen-right (mirror=false), got ${rightDirect.yawDeg}`);

  const tiltDirect = mapWebcamHeadAngles(tiltRight, zeroCal, 1, false);
  assert.ok(tiltDirect.rollDeg < -18, `expected ParamAngleZ < 0 when tilting screen-right (mirror=false), got ${tiltDirect.rollDeg}`);

  // Non-zero calibration stays centered at 0 across mirror toggles and preserves relative deltas
  const neutralPose = matrixToEulerDeg(buildColumnMajorTransform(-4, 6.7, 3));
  for (const mirror of [true, false]) {
    const atNeutral = mapWebcamHeadAngles(neutralPose, neutralPose, 1.15, mirror);
    assert.ok(Math.abs(atNeutral.yawDeg) < 1e-6);
    assert.ok(Math.abs(atNeutral.pitchDeg) < 1e-6);
    assert.ok(Math.abs(atNeutral.rollDeg) < 1e-6);

    const lookedUpFromNeutral = mapWebcamHeadAngles(
      matrixToEulerDeg(buildColumnMajorTransform(-4, -8.3, 3)),
      neutralPose,
      1,
      mirror
    );
    assert.ok(
      lookedUpFromNeutral.pitchDeg > 18,
      `expected calibrated look-up > 0 (mirror=${mirror}), got ${lookedUpFromNeutral.pitchDeg}`
    );
  }
});

test('WebcamFaceTracker.step aligns head X/Y/Z, eye blink, eye gaze, and mouth X across mirror modes', () => {
  function runFrame(mirror) {
    const tracker = new WebcamFaceTracker();
    // User facing screen: turns head screen-right (Ry -20), looks up (Rx -15),
    // tilts head toward right shoulder (Rz +15), winks right eye, glances right, shifts mouth right.
    const matrixData = buildColumnMajorTransform(-20, -15, 15);
    const categories = [
      { categoryName: 'eyeBlinkRight', score: 0.9 },
      { categoryName: 'eyeBlinkLeft', score: 0.0 },
      { categoryName: 'eyeLookOutRight', score: 0.6 },
      { categoryName: 'eyeLookInLeft', score: 0.6 },
      { categoryName: 'mouthRight', score: 0.7 },
      { categoryName: 'mouthLeft', score: 0.0 },
      { categoryName: 'browOuterUpRight', score: 0.8 },
      { categoryName: 'browOuterUpLeft', score: 0.0 },
    ];
    tracker.running = true;
    tracker.video = { readyState: 4, currentTime: 1.0 };
    tracker.landmarker = {
      detectForVideo: () => ({
        faceLandmarks: [[{ x: 0.5, y: 0.5, z: 0 }]],
        faceBlendshapes: [{ categories }],
        facialTransformationMatrixes: [{ rows: 4, columns: 4, data: matrixData }],
      }),
    };

    const cfg = createDefaultTrackingConfig({
      mode: 'webcam',
      mirror,
      headSensitivity: 1,
      eyeSensitivity: 1,
      mouthSensitivity: 1,
    });
    return tracker.step(cfg);
  }

  const mirrored = runFrame(true);
  assert.ok(mirrored.params, 'expected tracked params');
  assert.ok(mirrored.params.ParamAngleX > 0, `mirror=true yaw should turn screen-right, got ${mirrored.params.ParamAngleX}`);
  assert.ok(mirrored.params.ParamAngleY > 0, `mirror=true pitch should look up, got ${mirrored.params.ParamAngleY}`);
  assert.ok(mirrored.params.ParamAngleZ > 0, `mirror=true roll should tilt screen-right, got ${mirrored.params.ParamAngleZ}`);
  assert.ok(mirrored.params.ParamBodyAngleX > 0);
  assert.ok(mirrored.params.ParamBodyAngleY > 0);
  assert.ok(mirrored.params.ParamBodyAngleZ > 0);
  assert.ok(mirrored.params.ParamEyeLOpen < 0.2 && mirrored.params.ParamEyeROpen > 0.9, 'mirror=true right wink closes screen-right eye (EyeL)');
  assert.ok(mirrored.params.ParamEyeBallX > 0.5, `mirror=true right gaze should look screen-right, got ${mirrored.params.ParamEyeBallX}`);
  assert.ok(mirrored.params.ParamMouthX > 0.5, `mirror=true right mouth should shift screen-right, got ${mirrored.params.ParamMouthX}`);
  assert.ok(mirrored.params.ParamBrowLY > mirrored.params.ParamBrowRY, 'mirror=true right brow raises screen-right brow (BrowL)');

  const direct = runFrame(false);
  assert.ok(direct.params, 'expected tracked params');
  assert.ok(direct.params.ParamAngleX < 0, `mirror=false yaw should turn screen-left, got ${direct.params.ParamAngleX}`);
  assert.ok(direct.params.ParamAngleY > 0, `mirror=false pitch should still look up, got ${direct.params.ParamAngleY}`);
  assert.ok(direct.params.ParamAngleZ < 0, `mirror=false roll should tilt screen-left, got ${direct.params.ParamAngleZ}`);
  assert.ok(direct.params.ParamEyeROpen < 0.2 && direct.params.ParamEyeLOpen > 0.9, 'mirror=false right wink closes avatar right eye (EyeR)');
  assert.ok(direct.params.ParamEyeBallX < -0.5, `mirror=false right gaze should look screen-left, got ${direct.params.ParamEyeBallX}`);
  assert.ok(direct.params.ParamMouthX < -0.5, `mirror=false right mouth should shift screen-left, got ${direct.params.ParamMouthX}`);
  assert.ok(direct.params.ParamBrowRY > direct.params.ParamBrowLY, 'mirror=false right brow raises avatar right brow (BrowR)');
});

test('WebcamFaceTracker.calibrateNeutral keeps neutral centered across mirror toggle', () => {
  const tracker = new WebcamFaceTracker();
  const neutralMatrix = buildColumnMajorTransform(-5, 7, 4);
  let frameTime = 1.0;
  let activeMatrix = neutralMatrix;
  tracker.running = true;
  tracker.video = {
    readyState: 4,
    get currentTime() {
      return frameTime;
    },
  };
  tracker.landmarker = {
    detectForVideo: () => ({
      faceLandmarks: [[{ x: 0.5, y: 0.5, z: 0 }]],
      faceBlendshapes: [{ categories: [] }],
      facialTransformationMatrixes: [{ rows: 4, columns: 4, data: activeMatrix }],
    }),
  };

  const mirrorOn = createDefaultTrackingConfig({ mode: 'webcam', mirror: true, headSensitivity: 1 });
  const mirrorOff = createDefaultTrackingConfig({ mode: 'webcam', mirror: false, headSensitivity: 1 });

  tracker.step(mirrorOn);
  tracker.calibrateNeutral();
  tracker.filters.clear();

  frameTime = 2.0;
  const zeroMirror = tracker.step(mirrorOn);
  assert.ok(Math.abs(zeroMirror.telemetry.headYaw) < 1e-6);
  assert.ok(Math.abs(zeroMirror.telemetry.headPitch) < 1e-6);
  assert.ok(Math.abs(zeroMirror.telemetry.headRoll) < 1e-6);
  assert.ok(Math.abs(zeroMirror.params.ParamAngleX) < 1e-6);
  assert.ok(Math.abs(zeroMirror.params.ParamAngleY) < 1e-6);
  assert.ok(Math.abs(zeroMirror.params.ParamAngleZ) < 1e-6);

  frameTime = 3.0;
  const zeroDirect = tracker.step(mirrorOff);
  assert.ok(Math.abs(zeroDirect.telemetry.headYaw) < 1e-6);
  assert.ok(Math.abs(zeroDirect.telemetry.headPitch) < 1e-6);
  assert.ok(Math.abs(zeroDirect.telemetry.headRoll) < 1e-6);
  assert.ok(Math.abs(zeroDirect.params.ParamAngleX) < 1e-6);
  assert.ok(Math.abs(zeroDirect.params.ParamAngleY) < 1e-6);
  assert.ok(Math.abs(zeroDirect.params.ParamAngleZ) < 1e-6);

  // Looking up relative to calibrated posture stays positive regardless of mirror
  activeMatrix = buildColumnMajorTransform(-5, -8, 4);
  frameTime = 4.0;
  const upMirror = tracker.step(mirrorOn);
  assert.ok(upMirror.telemetry.headPitch > 15, `expected calibrated pitch up > 0, got ${upMirror.telemetry.headPitch}`);
  assert.ok(upMirror.params.ParamAngleY > 0, `expected smoothed calibrated ParamAngleY > 0, got ${upMirror.params.ParamAngleY}`);
});

test('mapIphoneHeadAngles keeps pitch up->up, aligns yaw/roll mirror parity, and wraps 0/360 deltas', () => {
  const zeroCal = { yaw: 0, pitch: 0, roll: 0 };

  // Official VTube Studio iOS UDP convention (DenchiSoft VTubeStudioReceiveDataExample.cs):
  // - Looking UP -> Rotation.y < 0
  // - Turning head toward SCREEN RIGHT -> Rotation.x > 0
  // - Tilting head toward SCREEN RIGHT (right shoulder) -> Rotation.z < 0
  const lookUp = { yaw: 0, pitch: -15, roll: 0 };
  const turnRight = { yaw: 20, pitch: 0, roll: 0 };
  const tiltRight = { yaw: 0, pitch: 0, roll: -15 };

  // Mirror ON (screen-right user motion -> screen-right avatar motion)
  const upMirror = mapIphoneHeadAngles(lookUp, zeroCal, 1, true);
  assert.ok(upMirror.pitchDeg > 15, `expected ParamAngleY > 0 when looking up (mirror=true), got ${upMirror.pitchDeg}`);

  const rightMirror = mapIphoneHeadAngles(turnRight, zeroCal, 1, true);
  assert.ok(rightMirror.yawDeg > 20, `expected ParamAngleX > 0 when turning screen-right (mirror=true), got ${rightMirror.yawDeg}`);

  const tiltMirror = mapIphoneHeadAngles(tiltRight, zeroCal, 1, true);
  assert.ok(tiltMirror.rollDeg > 14, `expected ParamAngleZ > 0 when tilting screen-right (mirror=true), got ${tiltMirror.rollDeg}`);

  // Mirror OFF (stage/anatomical view: looking up stays up; yaw & roll flip to screen-left)
  const upDirect = mapIphoneHeadAngles(lookUp, zeroCal, 1, false);
  assert.ok(upDirect.pitchDeg > 15, `expected ParamAngleY > 0 when looking up (mirror=false), got ${upDirect.pitchDeg}`);

  const rightDirect = mapIphoneHeadAngles(turnRight, zeroCal, 1, false);
  assert.ok(rightDirect.yawDeg < -20, `expected ParamAngleX < 0 when turning screen-right (mirror=false), got ${rightDirect.yawDeg}`);

  const tiltDirect = mapIphoneHeadAngles(tiltRight, zeroCal, 1, false);
  assert.ok(tiltDirect.rollDeg < -14, `expected ParamAngleZ < 0 when tilting screen-right (mirror=false), got ${tiltDirect.rollDeg}`);

  // 0/360 degree seam wrap, signed-zero normalization, & non-finite safety
  assert.equal(wrapAngleDeltaDeg(2 - 358), 4);
  assert.equal(wrapAngleDeltaDeg(358 - 2), -4);
  assert.equal(wrapAngleDeltaDeg(180), -180);
  assert.equal(wrapAngleDeltaDeg(-180), -180);
  assert.equal(wrapAngleDeltaDeg(Number.NaN), 0);

  const zeroNeutral = mapIphoneHeadAngles(zeroCal, zeroCal, 1, true);
  assert.ok(Object.is(zeroNeutral.yawDeg, 0), 'neutral yawDeg should be +0, not -0');
  assert.ok(Object.is(zeroNeutral.pitchDeg, 0), 'neutral pitchDeg should be +0, not -0');
  assert.ok(Object.is(zeroNeutral.rollDeg, 0), 'neutral rollDeg should be +0, not -0');

  const seamCal = { yaw: 358, pitch: 3, roll: 357 };
  const wrappedTurnRight = mapIphoneHeadAngles({ yaw: 6, pitch: 355, roll: 351 }, seamCal, 1, true);
  assert.ok(Math.abs(wrappedTurnRight.yawDeg - 8 * 1.05) < 1e-6);
  assert.ok(Math.abs(wrappedTurnRight.pitchDeg - 8 * 1.05) < 1e-6);
  assert.ok(Math.abs(wrappedTurnRight.rollDeg - 6) < 1e-6);
});

test('IPhoneVtsTracker.step aligns head X/Y/Z, body lean, eyes, brows, gaze, and mouth across mirror modes', () => {
  function runIphoneFrame(mirror) {
    const tracker = new IPhoneVtsTracker();
    tracker.status = { ...tracker.getStatus(), connected: true, receiving: true };
    tracker.lastPacketMs = performance.now();
    // VTube Studio iOS UDP convention:
    // - User turns head screen-right (Rotation.x > 0), looks up (Rotation.y < 0),
    //   tilts toward right shoulder (Rotation.z < 0), shifts right (Position.x < 0).
    // - Sided ARKit blendshapes arrive in front-camera image perspective (swapped relative to user anatomy):
    //   winking/smiling/raising brow on user's right side (screen-right) drives *Left,
    //   glancing screen-right drives EyeLookOutLeft + EyeLookInRight, shifting mouth right drives MouthLeft.
    tracker.latestPacket = {
      timestamp: Date.now(),
      hotkey: -1,
      faceFound: true,
      rotation: { x: 20, y: -15, z: -15 },
      position: { x: -2, y: 0, z: 0 },
      eyeLeft: { x: 0, y: 0, z: 0 },
      eyeRight: { x: 0, y: 0, z: 0 },
      blendShapes: {
        eyeBlinkLeft: 0.9,
        eyeBlinkRight: 0.0,
        eyeWideLeft: 0.0,
        eyeWideRight: 0.5,
        eyeSquintLeft: 0.8,
        eyeSquintRight: 0.0,
        mouthSmileLeft: 0.8,
        mouthSmileRight: 0.0,
        eyeLookOutLeft: 0.6,
        eyeLookInRight: 0.6,
        mouthLeft: 0.7,
        mouthRight: 0.0,
        browOuterUpLeft: 0.8,
        browOuterUpRight: 0.0,
        browDownLeft: 0.0,
        browDownRight: 0.7,
      },
      pps: 60,
    };
    const cfg = createDefaultTrackingConfig({
      mode: 'webcam',
      mirror,
      headSensitivity: 1,
      eyeSensitivity: 1,
      mouthSensitivity: 1,
    });
    return tracker.step(cfg);
  }

  const mirrored = runIphoneFrame(true);
  assert.ok(mirrored.params);
  assert.ok(mirrored.params.ParamAngleX > 20, `mirror=true iPhone yaw should turn screen-right, got ${mirrored.params.ParamAngleX}`);
  assert.ok(mirrored.params.ParamAngleY > 15, `mirror=true iPhone pitch should look up, got ${mirrored.params.ParamAngleY}`);
  assert.ok(mirrored.params.ParamAngleZ > 14, `mirror=true iPhone roll should tilt screen-right, got ${mirrored.params.ParamAngleZ}`);
  // Yaw and Position.x both reinforce rightward body lean instead of opposing each other
  assert.ok(mirrored.params.ParamBodyAngleX > 8, `mirror=true iPhone body X should combine yaw + posLeanX rightward, got ${mirrored.params.ParamBodyAngleX}`);
  assert.ok(mirrored.params.ParamBodyAngleY > 3);
  assert.ok(mirrored.params.ParamBodyAngleZ > 6);
  assert.ok(mirrored.params.ParamEyeLOpen < 0.2 && mirrored.params.ParamEyeROpen > 1.05, 'mirror=true right wink closes screen-right eye (EyeL) while left wide opens screen-left eye (EyeR)');
  assert.ok(mirrored.params.ParamEyeLSmile > mirrored.params.ParamEyeRSmile, 'mirror=true right smile raises screen-right eye smile (EyeLSmile)');
  assert.ok(mirrored.params.ParamEyeBallX > 0.5, `mirror=true iPhone gaze should look screen-right, got ${mirrored.params.ParamEyeBallX}`);
  assert.ok(mirrored.params.ParamMouthX > 0.5, `mirror=true iPhone mouth should shift screen-right, got ${mirrored.params.ParamMouthX}`);
  assert.ok(mirrored.params.ParamBrowLY > mirrored.params.ParamBrowRY, 'mirror=true right brow raises screen-right brow (BrowL)');
  assert.ok(mirrored.params.ParamBrowRAngle < -0.5 && Math.abs(mirrored.params.ParamBrowLAngle) < 1e-6, 'mirror=true left brow furrow lowers screen-left brow angle (BrowRAngle)');
  assert.ok(mirrored.params.ParamBrowLForm > mirrored.params.ParamBrowRForm);
  // Telemetry matches anatomical L/R (user winked right eye -> eyeBlinkR = 0.9, eyeBlinkL = 0)
  assert.equal(mirrored.telemetry.eyeBlinkR, 0.9);
  assert.equal(mirrored.telemetry.eyeBlinkL, 0.0);

  const direct = runIphoneFrame(false);
  assert.ok(direct.params);
  assert.ok(direct.params.ParamAngleX < -20, `mirror=false iPhone yaw should turn screen-left, got ${direct.params.ParamAngleX}`);
  assert.ok(direct.params.ParamAngleY > 15, `mirror=false iPhone pitch should still look up, got ${direct.params.ParamAngleY}`);
  assert.ok(direct.params.ParamAngleZ < -14, `mirror=false iPhone roll should tilt screen-left, got ${direct.params.ParamAngleZ}`);
  assert.ok(direct.params.ParamBodyAngleX < -8);
  assert.ok(direct.params.ParamBodyAngleY > 3);
  assert.ok(direct.params.ParamBodyAngleZ < -6);
  assert.ok(direct.params.ParamEyeROpen < 0.2 && direct.params.ParamEyeLOpen > 1.05, 'mirror=false right wink closes avatar right eye (EyeR) while left wide opens avatar left eye (EyeL)');
  assert.ok(direct.params.ParamEyeRSmile > direct.params.ParamEyeLSmile);
  assert.ok(direct.params.ParamEyeBallX < -0.5, `mirror=false iPhone gaze should look screen-left, got ${direct.params.ParamEyeBallX}`);
  assert.ok(direct.params.ParamMouthX < -0.5, `mirror=false iPhone mouth should shift screen-left, got ${direct.params.ParamMouthX}`);
  assert.ok(direct.params.ParamBrowRY > direct.params.ParamBrowLY, 'mirror=false right brow raises avatar right brow (BrowR)');
  assert.ok(direct.params.ParamBrowLAngle < -0.5 && Math.abs(direct.params.ParamBrowRAngle) < 1e-6, 'mirror=false left brow furrow lowers avatar left brow angle (BrowLAngle)');
  assert.ok(direct.params.ParamBrowRForm > direct.params.ParamBrowLForm);
});

test('IPhoneVtsTracker.calibrateNeutral keeps neutral centered across mirror toggle and 0/360 wrap', () => {
  const tracker = new IPhoneVtsTracker();
  tracker.status = { ...tracker.getStatus(), connected: true, receiving: true };
  const makePacket = (rotation, posX = 0) => ({
    timestamp: Date.now(),
    hotkey: -1,
    faceFound: true,
    rotation,
    position: { x: posX, y: 0, z: 0 },
    eyeLeft: { x: 0, y: 0, z: 0 },
    eyeRight: { x: 0, y: 0, z: 0 },
    blendShapes: {},
    pps: 60,
  });

  const mirrorOn = createDefaultTrackingConfig({ mode: 'webcam', mirror: true, headSensitivity: 1 });
  const mirrorOff = createDefaultTrackingConfig({ mode: 'webcam', mirror: false, headSensitivity: 1 });

  tracker.lastPacketMs = performance.now();
  tracker.latestPacket = makePacket({ x: 357, y: 4, z: 356 }, -1.5);
  tracker.step(mirrorOn);
  tracker.calibrateNeutral();
  tracker.filters.clear();

  for (const cfg of [mirrorOn, mirrorOff]) {
    tracker.lastPacketMs = performance.now();
    const zeroed = tracker.step(cfg);
    assert.ok(Object.is(zeroed.telemetry.headYaw, 0));
    assert.ok(Object.is(zeroed.telemetry.headPitch, 0));
    assert.ok(Object.is(zeroed.telemetry.headRoll, 0));
    assert.ok(Math.abs(zeroed.params.ParamAngleX) < 1e-6);
    assert.ok(Math.abs(zeroed.params.ParamAngleY) < 1e-6);
    assert.ok(Math.abs(zeroed.params.ParamAngleZ) < 1e-6);
    assert.ok(Math.abs(zeroed.params.ParamBodyAngleX) < 1e-6);
    assert.ok(Math.abs(zeroed.params.ParamBodyAngleY) < 1e-6);
    assert.ok(Math.abs(zeroed.params.ParamBodyAngleZ) < 1e-6);
  }

  // Turn +8 deg right (357 -> 5 across 0/360) and look 10 deg up (4 -> 354 across 0/360)
  tracker.filters.clear();
  tracker.lastPacketMs = performance.now();
  tracker.latestPacket = makePacket({ x: 5, y: 354, z: 356 }, -1.5);
  const movedMirror = tracker.step(mirrorOn);
  assert.ok(movedMirror.telemetry.headYaw > 8, `expected wrapped right yaw > 8, got ${movedMirror.telemetry.headYaw}`);
  assert.ok(movedMirror.telemetry.headPitch > 10, `expected wrapped look-up pitch > 10, got ${movedMirror.telemetry.headPitch}`);
  assert.ok(movedMirror.params.ParamAngleX > 0);
  assert.ok(movedMirror.params.ParamAngleY > 0);
  assert.ok(movedMirror.params.ParamBodyAngleX > 0);

  // Toggling mirror off flips wrapped yaw/bodyX while preserving upward pitch
  tracker.filters.clear();
  tracker.lastPacketMs = performance.now();
  const movedDirect = tracker.step(mirrorOff);
  assert.ok(movedDirect.telemetry.headYaw < -8, `expected mirror=false wrapped yaw < -8, got ${movedDirect.telemetry.headYaw}`);
  assert.ok(movedDirect.telemetry.headPitch > 10, `expected mirror=false wrapped pitch > 10, got ${movedDirect.telemetry.headPitch}`);
  assert.ok(movedDirect.params.ParamAngleX < 0);
  assert.ok(movedDirect.params.ParamAngleY > 0);
  assert.ok(movedDirect.params.ParamBodyAngleX < 0);
});

test('matrixToTranslation and mapWebcamBodyPosition support 6DoF X/Y/Z, distance-invariant depth, and mirror parity', () => {
  const mat = buildColumnMajorTransform(0, 0, 0, -6.5, 4.2, -32.0);
  const tr = matrixToTranslation(mat);
  assert.ok(Math.abs(tr.x - -6.5) < 1e-5);
  assert.ok(Math.abs(tr.y - 4.2) < 1e-5);
  assert.ok(Math.abs(tr.z - -32.0) < 1e-5);

  const fallback = matrixToTranslation([]);
  assert.deepEqual(fallback, { x: 0, y: 0, z: -40 });
  const truncated = matrixToTranslation(new Array(15).fill(1));
  assert.deepEqual(truncated, { x: 0, y: 0, z: -40 });

  const cal = { posX: 0, posY: 0, posZ: -40 };
  const neutral = mapWebcamBodyPosition({ x: 0, y: 0, z: -40 }, cal, 1, true);
  assert.ok(Object.is(neutral.posX, 0));
  assert.ok(Object.is(neutral.posY, 0));
  assert.ok(Object.is(neutral.posZ, 0));

  // Unflipped camera: screen-right user shift => tx < 0; up => ty > 0; leaning closer => |tz| shrinks (-40 -> -28)
  const movedMirror = mapWebcamBodyPosition({ x: -8, y: 6, z: -28 }, cal, 1, true);
  assert.ok(movedMirror.posX > 0.4, `expected mirror=true posX > 0.4, got ${movedMirror.posX}`);
  assert.ok(movedMirror.posY > 0.4, `expected mirror=true posY > 0.4, got ${movedMirror.posY}`);
  assert.ok(movedMirror.posZ > 0.5, `expected forward lean posZ > 0.5, got ${movedMirror.posZ}`);

  const movedDirect = mapWebcamBodyPosition({ x: -8, y: 6, z: -28 }, cal, 1, false);
  assert.ok(movedDirect.posX < -0.4, `expected mirror=false posX < -0.4, got ${movedDirect.posX}`);
  assert.equal(movedDirect.posY, movedMirror.posY);
  assert.equal(movedDirect.posZ, movedMirror.posZ);

  // Distance invariance & symmetric log-depth ratio: 30% closer from 40cm vs 70cm match, and 1.3x farther is exact opposite
  const closer40 = mapWebcamBodyPosition({ x: 0, y: 0, z: -40 / 1.3 }, { posX: 0, posY: 0, posZ: -40 }, 1, true);
  const closer70 = mapWebcamBodyPosition({ x: 0, y: 0, z: -70 / 1.3 }, { posX: 0, posY: 0, posZ: -70 }, 1, true);
  const farther40 = mapWebcamBodyPosition({ x: 0, y: 0, z: -40 * 1.3 }, { posX: 0, posY: 0, posZ: -40 }, 1, true);
  assert.ok(Math.abs(closer40.posZ - closer70.posZ) < 1e-6, 'relative depth should be seating-distance invariant');
  assert.ok(Math.abs(closer40.posZ + farther40.posZ) < 1e-6, 'forward and backward lean ratios should be symmetric');

  // Side-turn yaw damping attenuates webcam Z drift on large head turns
  const turnedZ = mapWebcamBodyPosition({ x: 0, y: 0, z: -28 }, cal, 1, true, 28);
  assert.ok(turnedZ.posZ > 0 && turnedZ.posZ < movedMirror.posZ, 'large yaw should damp webcam Z gain');

  // Non-finite inputs and zero depth degrade safely without NaN
  const nonFiniteWebcam = mapWebcamBodyPosition(
    { x: Number.NaN, y: Number.POSITIVE_INFINITY, z: 0 },
    { posX: Number.NaN, posY: Number.NEGATIVE_INFINITY, posZ: 0 },
    Number.NaN,
    true,
    Number.NaN
  );
  assert.deepEqual(nonFiniteWebcam, { posX: 0, posY: 0, posZ: 0 });
});

test('WebcamFaceTracker auto-baselines startup Z and calibrates 6DoF X/Y/Z cleanly', () => {
  const tracker = new WebcamFaceTracker();
  let frameTime = 1.0;
  let activeMatrix = buildColumnMajorTransform(0, 0, 0, 0, 0, -55);
  tracker.running = true;
  tracker.video = { readyState: 4, get currentTime() { return frameTime; } };
  tracker.landmarker = {
    detectForVideo: () => ({
      faceLandmarks: [[{ x: 0.5, y: 0.5, z: 0 }]],
      faceBlendshapes: [{ categories: [] }],
      facialTransformationMatrixes: [{ rows: 4, columns: 4, data: activeMatrix }],
    }),
  };

  const cfg = createDefaultTrackingConfig({ mode: 'webcam', mirror: true, headSensitivity: 1 });
  // Calling calibrateNeutral() while idle (before any face frame) must not poison startup auto-baseline
  tracker.calibrateNeutral();
  // Even a landmark-only frame without a 4x4 matrix followed by calibrateNeutral() must not lock posZ to -40
  const savedLandmarker = tracker.landmarker;
  tracker.landmarker = {
    detectForVideo: () => ({
      faceLandmarks: [[{ x: 0.5, y: 0.5, z: 0 }]],
      faceBlendshapes: [{ categories: [] }],
      facialTransformationMatrixes: [],
    }),
  };
  frameTime = 0.5;
  const noMatrix = tracker.step(cfg);
  assert.ok(Math.abs(noMatrix.params.ParamBodyPosZ) < 1e-6);
  tracker.calibrateNeutral();
  // A malformed/zero-Z matrix must also not seed calibration.posZ with the -40 fallback
  tracker.landmarker = {
    detectForVideo: () => ({
      faceLandmarks: [[{ x: 0.5, y: 0.5, z: 0 }]],
      faceBlendshapes: [{ categories: [] }],
      facialTransformationMatrixes: [{ rows: 4, columns: 4, data: new Array(16).fill(0) }],
    }),
  };
  frameTime = 0.75;
  const zeroZMatrix = tracker.step(cfg);
  assert.ok(Math.abs(zeroZMatrix.params.ParamBodyPosZ) < 1e-6);
  tracker.calibrateNeutral();
  tracker.landmarker = savedLandmarker;
  frameTime = 1.0;
  // First real matrix frame sits at -55cm: auto-seeded neutral depth produces ParamBodyPosZ === 0 (no startup jump)
  const first = tracker.step(cfg);
  assert.ok(Math.abs(first.params.ParamBodyPosZ) < 1e-6, `expected auto-baselined Z=0, got ${first.params.ParamBodyPosZ}`);

  // Stopping clears auto-seeded posZ, smoothed cache, and lastVideoTime so restarting at the same timestamp re-baselines cleanly
  tracker.stop();
  tracker.calibrateNeutral(); // must be a safe no-op while stopped
  tracker.running = true;
  tracker.video = { readyState: 4, get currentTime() { return frameTime; } };
  activeMatrix = buildColumnMajorTransform(0, 0, 0, 0, 0, -70);
  // Reuse the same frameTime=1.0 to verify lastVideoTime was reset by stop()
  const restarted = tracker.step(cfg);
  assert.ok(Math.abs(restarted.params.ParamBodyPosZ) < 1e-6, `expected re-baselined Z=0 after stop, got ${restarted.params.ParamBodyPosZ}`);

  // Lean closer (-70 -> -48) and shift screen-right/up
  activeMatrix = buildColumnMajorTransform(0, 0, 0, -14, 10, -48);
  frameTime = 2.0;
  tracker.filters.clear();
  const leaned = tracker.step(cfg);
  assert.ok(leaned.params.ParamBodyPosX > 0.3);
  assert.ok(leaned.params.ParamBodyPosY > 0.3);
  assert.ok(leaned.params.ParamBodyPosZ > 0.4);

  // Calibrating at the leaned pose zeroes all 6DoF positional outputs
  tracker.calibrateNeutral();
  tracker.filters.clear();
  frameTime = 3.0;
  const zeroed = tracker.step(cfg);
  assert.ok(Math.abs(zeroed.params.ParamBodyPosX) < 1e-6);
  assert.ok(Math.abs(zeroed.params.ParamBodyPosY) < 1e-6);
  assert.ok(Math.abs(zeroed.params.ParamBodyPosZ) < 1e-6);

  // Leaning back from calibrated pose (-48 -> -70) drives negative ParamBodyPosZ
  activeMatrix = buildColumnMajorTransform(0, 0, 0, -14, 10, -70);
  frameTime = 4.0;
  tracker.filters.clear();
  const backed = tracker.step(cfg);
  assert.ok(backed.params.ParamBodyPosZ < -0.4, `expected lean back ParamBodyPosZ < -0.4, got ${backed.params.ParamBodyPosZ}`);
});

test('mapIphoneBodyPosition and IPhoneVtsTracker.step align 6DoF X/Y/Z with VTS iOS conventions and calibration', () => {
  const zeroCal = { posX: 0, posY: 0, posZ: 0 };
  const neutral = mapIphoneBodyPosition({ x: 0, y: 0, z: 0 }, zeroCal, 1, true);
  assert.ok(Object.is(neutral.posX, 0));
  assert.ok(Object.is(neutral.posY, 0));
  assert.ok(Object.is(neutral.posZ, 0));

  // VTS iOS UDP: Position.x < 0 screen-right, Position.y > 0 up, Position.z < 0 closer/forward
  const raw = { x: -3.5, y: 2.5, z: -3.2 };
  const mirrorOn = mapIphoneBodyPosition(raw, zeroCal, 1, true);
  assert.ok(mirrorOn.posX > 0.4, `expected mirror=true iPhone posX > 0.4, got ${mirrorOn.posX}`);
  assert.ok(mirrorOn.posY > 0.35, `expected iPhone posY > 0.35, got ${mirrorOn.posY}`);
  assert.ok(mirrorOn.posZ > 0.45, `expected iPhone closer lean posZ > 0.45, got ${mirrorOn.posZ}`);

  const mirrorOff = mapIphoneBodyPosition(raw, zeroCal, 1, false);
  assert.equal(mirrorOff.posX, -mirrorOn.posX);
  assert.equal(mirrorOff.posY, mirrorOn.posY);
  assert.equal(mirrorOff.posZ, mirrorOn.posZ);

  const leanBack = mapIphoneBodyPosition({ x: 0, y: -2.5, z: 3.2 }, zeroCal, 1, true);
  assert.ok(leanBack.posY < -0.35);
  assert.ok(leanBack.posZ < -0.45);

  // Full tracker step + calibrateNeutral across X/Y/Z
  const tracker = new IPhoneVtsTracker();
  // Calibrating before any live packet is received must remain a safe no-op
  tracker.calibrateNeutral();
  tracker.status = { ...tracker.getStatus(), connected: true, receiving: true };
  tracker.lastPacketMs = performance.now();
  tracker.latestPacket = {
    timestamp: Date.now(),
    hotkey: -1,
    faceFound: true,
    rotation: { x: 0, y: 0, z: 0 },
    position: { x: -3.5, y: 2.5, z: -3.2 },
    eyeLeft: { x: 0, y: 0, z: 0 },
    eyeRight: { x: 0, y: 0, z: 0 },
    blendShapes: {},
    pps: 60,
  };
  const cfgOn = createDefaultTrackingConfig({ mode: 'webcam', mirror: true, headSensitivity: 1 });
  const cfgOff = createDefaultTrackingConfig({ mode: 'webcam', mirror: false, headSensitivity: 1 });

  const stepped = tracker.step(cfgOn);
  assert.ok(stepped.params.ParamBodyPosX > 0.4);
  assert.ok(stepped.params.ParamBodyPosY > 0.35);
  assert.ok(stepped.params.ParamBodyPosZ > 0.45);

  tracker.filters.clear();
  tracker.lastPacketMs = performance.now();
  const steppedDirect = tracker.step(cfgOff);
  assert.ok(steppedDirect.params.ParamBodyPosX < -0.4);
  assert.ok(steppedDirect.params.ParamBodyPosY > 0.35);
  assert.ok(steppedDirect.params.ParamBodyPosZ > 0.45);

  // Non-finite inputs in raw or calibration never poison outputs with NaN
  const nonFinite = mapIphoneBodyPosition(
    { x: Number.NaN, y: Number.POSITIVE_INFINITY, z: Number.NaN },
    { posX: Number.NaN, posY: 0, posZ: Number.NEGATIVE_INFINITY },
    Number.NaN,
    true
  );
  assert.deepEqual(nonFinite, { posX: 0, posY: 0, posZ: 0 });

  tracker.calibrateNeutral();
  tracker.filters.clear();
  for (const cfg of [cfgOn, cfgOff]) {
    tracker.lastPacketMs = performance.now();
    const zeroed = tracker.step(cfg);
    assert.ok(Math.abs(zeroed.params.ParamBodyPosX) < 1e-6);
    assert.ok(Math.abs(zeroed.params.ParamBodyPosY) < 1e-6);
    assert.ok(Math.abs(zeroed.params.ParamBodyPosZ) < 1e-6);
  }

  // Malformed UDP packet with non-finite position falls back cleanly without NaN corruption
  tracker.latestPacket = {
    ...tracker.latestPacket,
    position: { x: Number.NaN, y: Number.POSITIVE_INFINITY, z: Number.NaN },
  };
  tracker.lastPacketMs = performance.now();
  const safeStep = tracker.step(cfgOn);
  assert.ok(Number.isFinite(safeStep.params.ParamBodyPosX));
  assert.ok(Number.isFinite(safeStep.params.ParamBodyPosY));
  assert.ok(Number.isFinite(safeStep.params.ParamBodyPosZ));
  assert.ok(Number.isFinite(safeStep.params.ParamBodyAngleX));

  // Unsubscribing clears live packet/filter state so stale frames are not replayed and idle calibrate is a no-op
  tracker.unsubscribe();
  const afterUnsub = tracker.step(cfgOn);
  assert.equal(afterUnsub.params, null);
  assert.equal(afterUnsub.telemetry.faceDetected, false);
  // A malformed first packet in a new session falls back to calibrated neutral rather than a stale prior pose
  tracker.latestPacket = {
    timestamp: Date.now(),
    hotkey: -1,
    faceFound: true,
    rotation: { x: Number.NaN, y: Number.NaN, z: Number.NaN },
    position: { x: Number.NaN, y: Number.NaN, z: Number.NaN },
    eyeLeft: { x: 0, y: 0, z: 0 },
    eyeRight: { x: 0, y: 0, z: 0 },
    blendShapes: {},
    pps: 60,
  };
  tracker.lastPacketMs = performance.now();
  const afterReconnectMalformed = tracker.step(cfgOn);
  assert.ok(Math.abs(afterReconnectMalformed.params.ParamBodyPosX) < 1e-6);
  assert.ok(Math.abs(afterReconnectMalformed.params.ParamBodyPosY) < 1e-6);
  assert.ok(Math.abs(afterReconnectMalformed.params.ParamBodyPosZ) < 1e-6);

  tracker.unsubscribe();
  tracker.lastRawPose = { yaw: 20, pitch: 20, roll: 20, posX: 9, posY: 9, posZ: 9, jawOpen: 1 };
  tracker.calibrateNeutral();
  assert.equal(tracker.calibration.posX, -3.5);
  assert.equal(tracker.calibration.posY, 2.5);
  assert.equal(tracker.calibration.posZ, -3.2);
});
