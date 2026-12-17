/**
 * Generic 3-link human-like arm kinematics (shoulder -> elbow -> wrist) for `PartRole.ARM_LIMB`.
 *
 * Replaces rigid single-stick shoulder rotation with smooth C1-continuous articulation:
 * 1. Upper arm stabilizes under gravity when the torso rolls (`shRoll`) instead of sticking out rigidly.
 * 2. Elbow bends softly inward on outward raises and lags behind arm/torso motion via 2-stage arm inertia.
 * 3. Wrist relaxes downward and trails smoothly so hands float naturally rather than swinging like boards.
 * Preserves exact 0.00px identity at rest (`armParam=0, shRoll=0, sway=0, breath=0.5`).
 */

function smoothstep01(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / Math.max(1e-5, edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

/**
 * Computes the effective upper-arm world-space rotation angle (relative to rest pose)
 * including torso roll gravity stabilization, breathing, inertial swing, and manual arm gesture.
 * Shared with `evalHangingSleeveInto` so back-sleeves stay 100% locked to the upper arm cuff.
 */
export function resolveUpperArmWorldAngle(
  shRoll: number,
  armParam: number,
  sideSign: number,
  breath: number,
  armSway1: number,
  pScale: number
): number {
  const breathC = breath - 0.5;
  // Relaxed human arms resist tilting sideways with the ribcage; gravity pulls them back toward vertical.
  const gravityCounter = -shRoll * 0.58 * pScale;
  const pendulumUpper = -armSway1 * 0.055 * pScale;
  const breathSwing = breathC * 0.036 * -sideSign * pScale;
  const manualUpper = armParam * 0.19 * -sideSign * pScale;
  return shRoll + gravityCounter + pendulumUpper + breathSwing + manualUpper;
}

export interface ArticulatedArmFrame {
  armShX: number;
  armShY: number;
  armTopY: number;
  safeH: number;
  liveShX: number;
  liveShY: number;
  elbow0X: number;
  elbow0Y: number;
  wrist0X: number;
  wrist0Y: number;
  elbowAngle: number;
  wristAngle: number;
  cu: number;
  su: number;
}

export function createArticulatedArmFrame(): ArticulatedArmFrame {
  return {
    armShX: 0,
    armShY: 0,
    armTopY: 0,
    safeH: 1,
    liveShX: 0,
    liveShY: 0,
    elbow0X: 0,
    elbow0Y: 0,
    wrist0X: 0,
    wrist0Y: 0,
    elbowAngle: 0,
    wristAngle: 0,
    cu: 1,
    su: 0,
  };
}

/**
 * Precomputes all per-part invariant arm joint coordinates, joint angles, and shoulder trig
 * once per part draw so `evalArticulatedArmFromFrameInto` avoids redundant per-vertex work.
 */
export function prepareArticulatedArmFrameInto(
  armShX: number,
  armShY: number,
  armTopY: number,
  armH: number,
  armCenterX: number,
  liveShX: number,
  liveShY: number,
  shRoll: number,
  armParam: number,
  sideSign: number,
  breath: number,
  armSway1: number,
  armSway2: number,
  pScale: number,
  frame: ArticulatedArmFrame
): void {
  const safeH = Math.max(1, armH);
  // Derive the arm's medial rest-pose axis from shoulder pivot to bounding-box mid-center.
  const midY = armTopY + safeH * 0.5;
  const slopeX = Math.max(-1.2, Math.min(1.2, (armCenterX - armShX) / Math.max(24, midY - armShY)));

  const elbow0Y = armTopY + safeH * 0.46;
  const elbow0X = armShX + (elbow0Y - armShY) * slopeX;
  const wrist0Y = armTopY + safeH * 0.78;
  const wrist0X = armShX + (wrist0Y - armShY) * slopeX;

  const breathC = breath - 0.5;
  const upperTotal = resolveUpperArmWorldAngle(shRoll, armParam, sideSign, breath, armSway1, pScale);

  // 2nd link (elbow -> forearm): graceful inward flexion when arm lifts + 2-stage inertial phase lag + gravity
  const outLift = Math.max(0, armParam);
  const inDrop = Math.min(0, armParam);
  const lagDiff = armSway2 - armSway1;
  const elbowFlex = (outLift * 0.11 + inDrop * 0.06) * sideSign * pScale;
  const elbowLag = (-lagDiff * 0.14 - armSway2 * 0.045) * pScale;
  const elbowGravity = -shRoll * 0.24 * pScale;
  const elbowAngle = elbowFlex + elbowLag + elbowGravity;

  // 3rd link (wrist -> hand): relaxed downward wrist drop on raise + soft inward & finger follow-through
  const wristRelax = (outLift * 0.17 + inDrop * 0.08) * sideSign * pScale;
  const wristTrail = -armSway2 * 0.105 * pScale;
  const wristBreath = -breathC * 0.028 * -sideSign * pScale;
  const wristAngle = wristRelax + wristTrail + wristBreath;

  frame.armShX = armShX;
  frame.armShY = armShY;
  frame.armTopY = armTopY;
  frame.safeH = safeH;
  frame.liveShX = liveShX;
  frame.liveShY = liveShY;
  frame.elbow0X = elbow0X;
  frame.elbow0Y = elbow0Y;
  frame.wrist0X = wrist0X;
  frame.wrist0Y = wrist0Y;
  frame.elbowAngle = elbowAngle;
  frame.wristAngle = wristAngle;
  frame.cu = Math.cos(upperTotal);
  frame.su = Math.sin(upperTotal);
}

export function evalArticulatedArmFromFrameInto(
  bx0: number,
  by0: number,
  frame: Readonly<ArticulatedArmFrame>,
  out: Float32Array
): void {
  const armV = Math.max(0, Math.min(1, (by0 - frame.armTopY) / frame.safeH));
  // C1 smooth wrist band 0.68..0.86 and elbow band 0.32..0.58
  applyArmFrameInto(bx0, by0, smoothstep01(0.68, 0.86, armV), smoothstep01(0.32, 0.58, armV), frame, out);
}

/**
 * Moves a point rigidly with the hand, exactly as the arm's own pixels below the wrist band move,
 * so a held prop stays on the hand wherever it extends.
 */
export function evalHandFromFrameInto(
  bx0: number,
  by0: number,
  frame: Readonly<ArticulatedArmFrame>,
  out: Float32Array
): void {
  applyArmFrameInto(bx0, by0, 1, 1, frame, out);
}

function applyArmFrameInto(
  bx0: number,
  by0: number,
  wWrist: number,
  wElbow: number,
  frame: Readonly<ArticulatedArmFrame>,
  out: Float32Array
): void {
  let px = bx0;
  let py = by0;

  // Step 1: wrist articulation
  if (wWrist > 0.0001 && Math.abs(frame.wristAngle) > 1e-5) {
    const a = frame.wristAngle * wWrist;
    const c = Math.cos(a);
    const s = Math.sin(a);
    const dx = px - frame.wrist0X;
    const dy = py - frame.wrist0Y;
    px = frame.wrist0X + dx * c - dy * s;
    py = frame.wrist0Y + dx * s + dy * c;
  }

  // Step 2: elbow articulation
  if (wElbow > 0.0001 && Math.abs(frame.elbowAngle) > 1e-5) {
    const a = frame.elbowAngle * wElbow;
    const c = Math.cos(a);
    const s = Math.sin(a);
    const dx = px - frame.elbow0X;
    const dy = py - frame.elbow0Y;
    px = frame.elbow0X + dx * c - dy * s;
    py = frame.elbow0Y + dx * s + dy * c;
  }

  // Step 3: Upper-arm shoulder rotation + live body shoulder translation
  const sdx = px - frame.armShX;
  const sdy = py - frame.armShY;
  out[0] = frame.liveShX + sdx * frame.cu - sdy * frame.su;
  out[1] = frame.liveShY + sdx * frame.su + sdy * frame.cu;
}

const scratchArmFrame = createArticulatedArmFrame();

export function evalArticulatedArmInto(
  bx0: number,
  by0: number,
  armShX: number,
  armShY: number,
  armTopY: number,
  armH: number,
  armCenterX: number,
  liveShX: number,
  liveShY: number,
  shRoll: number,
  armParam: number,
  sideSign: number,
  breath: number,
  armSway1: number,
  armSway2: number,
  pScale: number,
  out: Float32Array
): void {
  prepareArticulatedArmFrameInto(
    armShX,
    armShY,
    armTopY,
    armH,
    armCenterX,
    liveShX,
    liveShY,
    shRoll,
    armParam,
    sideSign,
    breath,
    armSway1,
    armSway2,
    pScale,
    scratchArmFrame
  );
  evalArticulatedArmFromFrameInto(bx0, by0, scratchArmFrame, out);
}
