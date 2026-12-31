/**
 * Minimal model-agnostic high-dimensional primitives for full-duplex embodied presence.
 * Pure TypeScript shapes only (zero runtime dependencies, single-pack ZIP safe).
 */

export type ObservationData =
  | {
      readonly kind: 'contact';
      readonly phase: 'down' | 'move' | 'up' | 'cancel';
      /** Normalized avatar-viewport coordinates in [0, 1], character-agnostic. */
      readonly uv: readonly [number, number];
      readonly dtMs: number;
      /** Vertical third of the visible avatar, when an alpha mask is available. */
      readonly region?: 'upper' | 'middle' | 'lower';
    }
  | {
      readonly kind: 'fact';
      readonly key: string;
      readonly value: unknown;
    }
  | {
      readonly kind: 'media';
      readonly track: 'screen' | 'mic' | 'program';
      readonly ref: string;
      readonly ptsMs: number;
    };

export interface Observation {
  readonly id: string;
  readonly parent?: string;
  readonly atMs: number;
  readonly ttlMs: number;
  readonly viewRev?: number;
  readonly source: string;
  /** True updates model awareness without requesting an immediate verbal reply. */
  readonly silent: boolean;
  readonly data: ObservationData;
}

export type FloorReplyPolicy = 'never' | 'maybe' | 'always';

export interface FloorEvent {
  readonly id: string;
  readonly speaker: string;
  readonly source: 'human' | 'media' | 'agent';
  readonly edge: 'start' | 'end' | 'cancel';
  readonly atMs: number;
  readonly deadlineMs?: number;
  readonly reply?: FloorReplyPolicy;
}

export interface FloorState {
  readonly activeId: string | null;
  readonly speaker: string | null;
  readonly source: 'human' | 'media' | 'agent' | null;
  readonly reply: FloorReplyPolicy;
  readonly pendingReply: FloorReplyPolicy | null;
  readonly updatedAtMs: number;
}

export type EmbodimentReceiptStage =
  | 'sampled'
  | 'drawSubmitted'
  | 'expired'
  | 'yielded';
