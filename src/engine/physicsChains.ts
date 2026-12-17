import type { PendulumNodeConfig } from './bezierWarp.ts';

/** Pendulum chains of `Live2DPhysicsEngine`, in the order the engine steps them. */
export const PHYSICS_CHAIN_NAMES = [
  'hairFront',
  'hairSide',
  'hairBack',
  'ahoge',
  'catEar',
  'eyeJellyX',
  'eyeJellyY',
  'lashWiggle',
  'skirt',
  'ribbon',
  'tail',
  'arm',
] as const;
export type PhysicsChainName = (typeof PHYSICS_CHAIN_NAMES)[number];

/**
 * rig.json `physics.chains.<name>`, in physical units at the default Studio sliders.
 * `frequencyHz` is the undamped natural frequency of the chain's slowest stage (the whole strand's
 * fundamental); `dampingRatio` is that stage's ζ. The other stages of a multi-stage chain keep their
 * frequency and damping ratios relative to it.
 */
export interface RigPhysicsChainTuning {
  readonly frequencyHz?: number;
  readonly dampingRatio?: number;
}
export type RigPhysicsChains = Readonly<Partial<Record<PhysicsChainName, RigPhysicsChainTuning>>>;
export interface RigPhysicsConfig {
  readonly chains: RigPhysicsChains;
}

export const CHAIN_FREQUENCY_RANGE_HZ = [0.2, 5] as const;
export const CHAIN_DAMPING_RATIO_RANGE = [0.02, 2] as const;

/** Slider values that declared chain tunings refer to; the Studio and pet default physics configs use them. */
export const CHAIN_REFERENCE_SLIDERS = { hairStiffness: 1.0, hairDamping: 0.72 } as const;

interface PhysicsChainSpec {
  readonly stages: readonly PendulumNodeConfig[];
  /** Multipliers on the stiffness and damping sliders, or absolute multipliers when `sliders` is false. */
  readonly stiffness: number;
  readonly damping: number;
  readonly sliders: boolean;
}

export const PHYSICS_CHAIN_SPECS: Readonly<Record<PhysicsChainName, PhysicsChainSpec>> = {
  hairFront: {
    stages: [{ length: 0.8, reaction: 0.95, damping: 6.4, stiffness: 52, scale: 1.0 }],
    stiffness: 1, damping: 1, sliders: true,
  },
  hairSide: {
    stages: [
      { length: 0.95, reaction: 1.0, damping: 5.5, stiffness: 46, scale: 0.85 },
      { length: 1.25, reaction: 1.15, damping: 4.4, stiffness: 36, scale: 1.15 },
    ],
    stiffness: 1, damping: 1, sliders: true,
  },
  hairBack: {
    stages: [
      { length: 1.15, reaction: 0.92, damping: 5.0, stiffness: 38, scale: 0.85 },
      { length: 1.45, reaction: 1.1, damping: 4.0, stiffness: 30, scale: 1.15 },
    ],
    stiffness: 1, damping: 1, sliders: true,
  },
  ahoge: {
    stages: [{ length: 0.65, reaction: 1.45, damping: 3.6, stiffness: 68, scale: 1.15 }],
    stiffness: 1, damping: 1, sliders: true,
  },
  catEar: {
    stages: [{ length: 0.6, reaction: 1.25, damping: 5.4, stiffness: 88, scale: 1.0 }],
    stiffness: 1, damping: 1, sliders: true,
  },
  eyeJellyX: {
    stages: [{ length: 0.55, reaction: 1.35, damping: 4.2, stiffness: 95, scale: 1.0 }],
    stiffness: 1.0, damping: 0.85, sliders: false,
  },
  eyeJellyY: {
    stages: [{ length: 0.55, reaction: 1.45, damping: 4.0, stiffness: 98, scale: 1.0 }],
    stiffness: 1.0, damping: 0.85, sliders: false,
  },
  lashWiggle: {
    stages: [{ length: 0.45, reaction: 1.5, damping: 5.8, stiffness: 120, scale: 1.0 }],
    stiffness: 1.0, damping: 1.0, sliders: false,
  },
  skirt: {
    stages: [{ length: 1.45, reaction: 0.95, damping: 4.3, stiffness: 32, scale: 1.05 }],
    stiffness: 0.9, damping: 1, sliders: true,
  },
  ribbon: {
    stages: [
      { length: 1.1, reaction: 1.15, damping: 3.8, stiffness: 34, scale: 0.85 },
      { length: 1.4, reaction: 1.35, damping: 3.1, stiffness: 26, scale: 1.2 },
    ],
    stiffness: 0.85, damping: 0.92, sliders: true,
  },
  tail: {
    stages: [
      { length: 1.05, reaction: 0.9, damping: 3.4, stiffness: 28, scale: 0.85 },
      { length: 1.35, reaction: 1.15, damping: 2.8, stiffness: 22, scale: 1.05 },
      { length: 1.65, reaction: 1.35, damping: 2.3, stiffness: 17, scale: 1.2 },
    ],
    stiffness: 0.78, damping: 0.82, sliders: true,
  },
  // Forearm (~1.42 Hz, zeta ~0.40) and wrist/hand (~2.18 Hz, zeta ~0.35) follow-through;
  // independent of hair stiffness/damping sliders so hair tuning never breaks arm feel.
  arm: {
    stages: [
      { length: 1.0, reaction: 1.0, damping: 7.2, stiffness: 80, scale: 1.0 },
      { length: 0.8, reaction: 1.2, damping: 9.6, stiffness: 150, scale: 1.0 },
    ],
    stiffness: 1, damping: 1, sliders: false,
  },
};

export interface ChainStageMode {
  readonly frequencyHz: number;
  readonly dampingRatio: number;
}

/**
 * Natural frequency and damping ratio of each stage at the reference sliders, from the integrator's
 * restoring term k = stiffness * kMult / max(0.35, length) and damping c = damping * dMult
 * (`MultiPendulumChain.stepInto`): ω = √k, ζ = c / (2ω).
 */
export function chainStageModes(
  name: PhysicsChainName,
  stages: readonly PendulumNodeConfig[] = PHYSICS_CHAIN_SPECS[name].stages
): ChainStageMode[] {
  const spec = PHYSICS_CHAIN_SPECS[name];
  const kMult = spec.stiffness * (spec.sliders ? CHAIN_REFERENCE_SLIDERS.hairStiffness : 1);
  const dMult = spec.damping * (spec.sliders ? CHAIN_REFERENCE_SLIDERS.hairDamping : 1);
  return stages.map((s) => {
    const omega = Math.sqrt((s.stiffness * kMult) / Math.max(0.35, s.length));
    return { frequencyHz: omega / (2 * Math.PI), dampingRatio: (s.damping * dMult) / (2 * omega) };
  });
}

/**
 * Stage constants for one chain. Without a tuning this returns the engine's own constants untouched.
 * With one, every stage's stiffness and damping are scaled by the same two factors, chosen so the
 * slowest stage lands on the declared frequency and damping ratio.
 */
export function resolveChainStages(
  name: PhysicsChainName,
  tuning: RigPhysicsChainTuning | undefined
): readonly PendulumNodeConfig[] {
  const stages = PHYSICS_CHAIN_SPECS[name].stages;
  if (!tuning || (tuning.frequencyHz === undefined && tuning.dampingRatio === undefined)) return stages;
  const modes = chainStageModes(name);
  let slow = modes[0];
  for (const m of modes) if (m.frequencyHz < slow.frequencyHz) slow = m;
  const frequency = tuning.frequencyHz ?? slow.frequencyHz;
  const zeta = tuning.dampingRatio ?? slow.dampingRatio;
  const freqScale = frequency / slow.frequencyHz;
  const stiffnessScale = freqScale * freqScale;
  const dampingScale = freqScale * (zeta / slow.dampingRatio);
  return stages.map((s) => ({ ...s, stiffness: s.stiffness * stiffnessScale, damping: s.damping * dampingScale }));
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function isChainName(key: string): key is PhysicsChainName {
  return (PHYSICS_CHAIN_NAMES as readonly string[]).includes(key);
}

function parseRanged(v: unknown, field: string, [lo, hi]: readonly [number, number]): number {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < lo || v > hi) {
    throw new Error(`Invalid ${field} in rig.json: expected a number in [${lo}, ${hi}]`);
  }
  return v;
}

/**
 * Parses rig.json `physics`. Returns undefined when nothing is declared, so packs without the block
 * keep today's constants and content hash.
 */
export function parseRigPhysics(raw: unknown): RigPhysicsConfig | undefined {
  if (raw === undefined) return undefined;
  if (!isRecord(raw)) throw new Error('Invalid physics in rig.json: expected an object');
  for (const key of Object.keys(raw)) {
    if (key !== 'chains') throw new Error(`Unknown physics.${key} in rig.json (expected: chains)`);
  }
  if (raw.chains === undefined) return undefined;
  if (!isRecord(raw.chains)) throw new Error('Invalid physics.chains in rig.json: expected an object');
  for (const key of Object.keys(raw.chains)) {
    if (!isChainName(key)) {
      throw new Error(`Unknown physics.chains.${key} in rig.json (expected one of: ${PHYSICS_CHAIN_NAMES.join(', ')})`);
    }
  }
  const chains: Partial<Record<PhysicsChainName, RigPhysicsChainTuning>> = {};
  let declared = false;
  for (const name of PHYSICS_CHAIN_NAMES) {
    const entry = raw.chains[name];
    if (entry === undefined) continue;
    const field = `physics.chains.${name}`;
    if (!isRecord(entry)) throw new Error(`Invalid ${field} in rig.json: expected an object`);
    for (const key of Object.keys(entry)) {
      if (key !== 'frequencyHz' && key !== 'dampingRatio') {
        throw new Error(`Unknown ${field}.${key} in rig.json (expected: frequencyHz, dampingRatio)`);
      }
    }
    const tuning: { frequencyHz?: number; dampingRatio?: number } = {};
    if (entry.frequencyHz !== undefined) {
      tuning.frequencyHz = parseRanged(entry.frequencyHz, `${field}.frequencyHz`, CHAIN_FREQUENCY_RANGE_HZ);
    }
    if (entry.dampingRatio !== undefined) {
      tuning.dampingRatio = parseRanged(entry.dampingRatio, `${field}.dampingRatio`, CHAIN_DAMPING_RATIO_RANGE);
    }
    if (tuning.frequencyHz === undefined && tuning.dampingRatio === undefined) continue;
    chains[name] = tuning;
    declared = true;
  }
  return declared ? { chains } : undefined;
}

/** Stable fingerprint for the rig content hash (chain order fixed by PHYSICS_CHAIN_NAMES). */
export function fingerprintRigPhysics(physics: RigPhysicsConfig): string {
  return PHYSICS_CHAIN_NAMES.filter((n) => physics.chains[n])
    .map((n) => `${n}(${physics.chains[n]!.frequencyHz ?? ''},${physics.chains[n]!.dampingRatio ?? ''})`)
    .join(';');
}
