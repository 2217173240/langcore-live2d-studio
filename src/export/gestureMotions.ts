import { GESTURES, type Gesture } from '../characters/gestures.ts';
import type { ParamId } from '../types/live2d.ts';

/** Each half of the Studio's cubic easeInOut is a restricted Cubism Bézier. Linear time handles
 * preserve sparse channel timing, including gaze leading a head turn and shoulders settling later. */
export function gestureMotion({ frames, duration }: Gesture) {
  const curves = [];
  let segments = 0;
  for (const id of Object.keys(frames[0].params) as ParamId[]) {
    const values = [0, 0];
    let start = 0, from = 0;
    for (const { t, params } of frames.slice(1)) {
      const to = params[id];
      if (to === undefined) continue;
      const d = (t - start) / 6;
      values.push(1, start + d, from, start + 2 * d, from, start + 3 * d, (from + to) / 2,
                  1, t - 2 * d, to, t - d, to, t, to);
      start = t;
      from = to;
      segments += 2;
    }
    curves.push({ Target: 'Parameter', Id: id, Segments: values });
  }
  return {
    Version: 3,
    Meta: {
      Duration: duration, Fps: 60, Loop: false, AreBeziersRestricted: true, FadeInTime: 0.08, FadeOutTime: 0.1,
      CurveCount: curves.length, TotalSegmentCount: segments, TotalPointCount: curves.length + 3 * segments,
      UserDataCount: 0, TotalUserDataSize: 0,
    },
    Curves: curves,
  };
}

export function gestureFiles() {
  return GESTURES.map(gesture => ({
    ...gesture, file: 'gestures/' + gesture.id + '.motion3.json', motion: gestureMotion(gesture),
  }));
}
