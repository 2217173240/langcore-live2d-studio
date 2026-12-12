import { createPoseBuffer } from '../types/live2d.ts';
import { decodeParamValues, type ObsLiveFrame } from '../types/obsBridge.ts';

/** Bridge and compositor clocks are independent. Interpolate between consecutive poses
 * for at most 12 ms; a paused stream never extrapolates past the last known pose. */
export class ObsMotion {
  readonly pose = createPoseBuffer();
  readonly control = createPoseBuffer();
  frame?: ObsLiveFrame;
  private prior?: ObsLiveFrame;
  private received = -Infinity;
  private resolved = false;

  age(now: number) { return now - this.received; }

  clear() {
    this.frame = this.prior = undefined;
    this.received = -Infinity;
  }

  push(next: ObsLiveFrame, now: number) {
    const prev = this.frame;
    const gap = prev && next.ts - prev.ts;
    // First frame, stale heartbeat, role or wire-format change: apply directly.
    this.prior = prev && gap && gap > 0 && gap <= 45 && this.age(now) <= 45 &&
      prev.params.length === next.params.length && prev.control?.length === next.control?.length ? prev : undefined;
    this.frame = next;
    this.received = now;
    this.resolved = false;
  }

  sample(now: number) {
    const frame = this.frame;
    if (!frame || this.resolved) return frame;
    const prev = this.prior;
    const dt = prev ? frame.ts - prev.ts : 0;
    const remaining = Math.min(12, dt) - Math.max(0, this.age(now));
    this.resolved = remaining <= 0;
    const mix = this.resolved ? 1 : 1 - remaining / dt;
    decodeParamValues(frame.params, this.pose, prev?.params, mix);
    if (frame.control) decodeParamValues(frame.control, this.control, prev?.control, mix);
    return frame;
  }
}
