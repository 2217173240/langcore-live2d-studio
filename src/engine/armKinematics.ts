/**
 * Generic 3-link human-like arm kinematics (shoulder -> elbow -> wrist) for `PartRole.ARM_LIMB`.
 *
 * Replaces rigid single-stick shoulder rotation with smooth C1-continuous articulation:
 * 1. Upper arm stabilizes under gravity when the torso rolls (`shRoll`) instead of sticking out rigidly.
 * 2. Elbow bends softly inward on outward raises and lags behind torso sway via 2-stage cloth inertia.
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
  skirtSway: number,
  pScale: number
): number {
  const breathC = breath - 0.5;
  // Relaxed human arms resist tilting sideways with the ribcage; gravity pulls them back toward vertical.
  const gravityCounter = -shRoll * 0.58 * pScale;
  const pendulumUpper = -skirtSway * 0.055 * pScale;
  const breathSwing = breathC * 0.036 * -sideSign * pScale;
  const manualUpper = armParam * 0.19 * -sideSign * pScale;
  return shRoll + gravityCounter + pendulumUpper + breathSwing + manualUpper;
}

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
  skirtSway: number,
  ribbonSway: number,
  pScale: number,
  out: Float32Array
): void {
  const safeH = Math.max(1, armH);
  const armV = Math.max(0, Math.min(1, (by0 - armTopY) / safeH));

  // Derive the arm's medial rest-pose axis from shoulder pivot to bounding-box mid-center.
  const midY = armTopY + safeH * 0.5;
  const slopeX = Math.max(-1.2, Math.min(1.2, (armCenterX - armShX) / Math.max(24, midY - armShY)));

  const elbow0Y = armTopY + safeH * 0.46;
  const elbow0X = armShX + (elbow0Y - armShY) * slopeX;
  const wrist0Y = armTopY + safeH * 0.78;
  const wrist0X = armShX + (wrist0Y - armShY) * slopeX;

  const breathC = breath - 0.5;
  const upperTotal = resolveUpperArmWorldAngle(shRoll, armParam, sideSign, breath, skirtSway, pScale);

  // 2nd link (elbow -> forearm): graceful inward flexion when arm lifts + 2-stage inertial phase lag + gravity
  const outLift = Math.max(0, armParam);
  const inDrop = Math.min(0, armParam);
  const lagDiff = ribbonSway - skirtSway;
  const elbowFlex = (outLift * 0.16 + inDrop * 0.06) * sideSign * pScale;
  const elbowLag = (-lagDiff * 0.14 - ribbonSway * 0.045) * pScale;
  const elbowGravity = -shRoll * 0.24 * pScale;
  const elbowAngle = elbowFlex + elbowLag + elbowGravity;

  // 3rd link (wrist -> hand): relaxed downward wrist drop on raise + soft finger follow-through
  const wristRelax = outLift * 0.17 * sideSign * pScale;
  const wristTrail = -ribbonSway * 0.105 * pScale;
  const wristBreath = -breathC * 0.028 * -sideSign * pScale;
  const wristAngle = wristRelax + wristTrail + wristBreath;

  let px = bx0;
  let py = by0;

  // Step 1: C1 smooth wrist articulation (active across hand/wrist band 0.68..0.86)
  const wWrist = smoothstep01(0.68, 0.86, armV);
  if (wWrist > 0.0001 && Math.abs(wristAngle) > 1e-5) {
    const a = wristAngle * wWrist;
    const c = Math.cos(a);
    const s = Math.sin(a);
    const dx = px - wrist0X;
    const dy = py - wrist0Y;
    px = wrist0X + dx * c - dy * s;
    py = wrist0Y + dx * s + dy * c;
  }

  // Step 2: C1 smooth elbow articulation (active across forearm/hand band 0.32..0.58)
  const wElbow = smoothstep01(0.32, 0.58, armV);
  if (wElbow > 0.0001 && Math.abs(elbowAngle) > 1e-5) {
    const a = elbowAngle * wElbow;
    const c = Math.cos(a);
    const s = Math.sin(a);
    const dx = px - elbow0X;
    const dy = py - elbow0Y;
    px = elbow0X + dx * c - dy * s;
    py = elbow0Y + dx * s + dy * c;
  }

  // Step 3: Upper-arm shoulder rotation + live body shoulder translation
  const cu = Math.cos(upperTotal);
  const su = Math.sin(upperTotal);
  const sdx = px - armShX;
  const sdy = py - armShY;
  out[0] = liveShX + sdx * cu - sdy * su;
  out[1] = liveShY + sdx * su + sdy * cu;
}
