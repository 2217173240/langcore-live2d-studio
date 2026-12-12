import type { ParamDefinition, ParamId } from '../types/live2d';

type PoseValues = Partial<Record<ParamId, number>>;

function signed(value: number): string {
  return value < 0 ? `neg${-value}` : `pos${value}`;
}

function validateWith(definitions: readonly ParamDefinition[]) {
  const params = new Map<string, ParamDefinition>(definitions.map((p) => [p.id, p]));
  if (params.size !== definitions.length) throw new Error('Duplicate parameter ID in pose checks');
  const ids = new Set<string>();

  return (id: string, values: PoseValues) => {
    if (ids.has(id)) throw new Error(`Duplicate pose check: ${id}`);
    ids.add(id);
    for (const [key, value] of Object.entries(values)) {
      const param = params.get(key);
      if (!param || param.readOnlyPhysics) throw new Error(`Invalid pose input ${key} in ${id}`);
      if (!Number.isFinite(value) || value < param.min || value > param.max) {
        throw new Error(`Out-of-range pose input ${key}=${value} in ${id}`);
      }
    }
  };
}

/** Stable IDs and defaults for the original 35 Studio checks. */
export function buildPoseChecks(definitions: readonly ParamDefinition[]) {
  const check = validateWith(definitions);
  const cases: Array<{ id: string; values: PoseValues }> = [];
  function add(id: string, values: PoseValues) {
    check(id, values);
    cases.push({ id, values });
  }

  const blink = { ParamEyeLOpen: 0, ParamEyeROpen: 0 };
  const speak = { ParamMouthOpenY: 0.75 };
  function pair(id: string, values: PoseValues) {
    add(id, values);
    add(`${id}.blink.speak`, { ...values, ...blink, ...speak });
  }

  pair('neutral', {});
  add('blink.half', { ParamEyeLOpen: 0.5, ParamEyeROpen: 0.5 });
  add('blink', blink);
  add('speak', speak);
  add('gaze.neg1', { ParamEyeBallX: -1 });
  add('gaze.pos1', { ParamEyeBallX: 1 });

  // The neutral and yaw cases already cover the centre row of the 3x3 grid.
  for (const x of [-30, -15, 15, 30]) {
    pair(`yaw.${signed(x)}`, { ParamAngleX: x });
  }
  for (const y of [-30, 30]) {
    pair(`pitch.${signed(y)}`, { ParamAngleY: y });
    for (const x of [-30, 30]) {
      pair(`yaw.${signed(x)}.pitch.${signed(y)}`, { ParamAngleX: x, ParamAngleY: y });
    }
  }

  // Exercise the head/neck seam with the body tilted both with and against the head.
  for (const x of [-18, 18]) {
    for (const y of [-12, 12]) {
      for (const z of [-10, 10]) {
        add(`yaw.${signed(x)}.pitch.${signed(y)}.bodyZ.${signed(z)}`, {
          ParamAngleX: x, ParamAngleY: y, ParamBodyAngleZ: z,
        });
      }
    }
  }

  return {
    version: 1,
    reset: 'parameters.json:default',
    physics: 'paused',
    framing: 'full-canvas',
    note: 'Disable tracking, auto-blink, breathing, motions and expressions. Reset to defaults before each case, then apply absolute values. Fail on unmapped inputs. Missing runtime evidence is unverified.',
    cases,
  };
}

/** Separate from the legacy poses: the comparison grid uses a flat mouth at rest. */
export function buildPoseGrid(definitions: readonly ParamDefinition[], viewport: [number, number], ledGlow: boolean) {
  const check = validateWith(definitions);
  const reset = Object.fromEntries(definitions.filter(d => !d.readOnlyPhysics).map(d => [d.id, d.defaultValue]));
  reset.ParamMouthForm = 0;
  check('reset', reset);
  const states: Record<string, PoseValues> = {
    neutral: {},
    closed: { ParamEyeLOpen: 0, ParamEyeROpen: 0 },
    half: { ParamEyeLOpen: 0.5, ParamEyeROpen: 0.5 },
    winkL: { ParamEyeLOpen: 0 },
    winkR: { ParamEyeROpen: 0 },
    smile: { ParamEyeLOpen: 0.65, ParamEyeROpen: 0.65, ParamEyeLSmile: 1, ParamEyeRSmile: 1 },
    open: { ParamMouthOpenY: 1 },
    funnel: { ParamMouthFunnel: 1, ParamMouthOpenY: 0.4 },
  };
  const controls: ParamId[] = ['ParamEyeLSmile', 'ParamEyeRSmile', 'ParamCheekPuff', 'ParamCheek'];
  if (ledGlow) controls.push('ParamCatEarGlow');
  controls.push('ParamMouthFunnel', 'ParamMouthPucker');
  const expressiveControls = definitions.filter(d => d.expressiveOnly).map(d => d.id);
  for (const id of [...controls, ...expressiveControls]) check(id, { [id]: 1 });
  const cases: Array<{ id: string; state: string; group: string; parameters: PoseValues }> = [];
  for (let x = -30; x <= 30; x += 10) {
    for (let y = -30; y <= 30; y += 10) {
      for (let z = -30; z <= 30; z += 15) {
        const limit = Math.max(Math.abs(x), Math.abs(y), Math.abs(z));
        for (const [state, patch] of Object.entries(states)) {
          const id = 'P' + String(cases.length + 1).padStart(4, '0');
          const group = limit === 30 ? 'extreme' : limit === 0 && state === 'neutral' ? 'central-neutral' : 'normal';
          const parameters = { ParamAngleX: x, ParamAngleY: y, ParamAngleZ: z, ...patch };
          check(id, parameters);
          cases.push({ id, state, parameters, group });
        }
      }
    }
  }
  return {
    version: 1, viewport, zoom: 1, pan: [0, 0], resetBeforeEach: true,
    tracking: 'off', autoBlink: 'off', autoBreath: 'off', physics: 'off', motion: 'off', overlay: 'off',
    paramMode: 'absolute', requiredMissing: 'FAIL', unavailable: 'UNVERIFIED',
    controls, expressiveControls, reset, states, cases,
  };
}
