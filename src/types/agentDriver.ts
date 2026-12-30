import type { ParamId } from './live2d.ts';

export const AGENT_QUEUE_CAPACITY = 64;
export const UPLOAD_EXPORT_TIMEOUT_MS = 30_000;

export type AgentClientRole = 'studio' | 'pet';

export type AgentTarget = 'primary' | 'studio' | 'pet' | 'all';

export type AgentPerformMode = 'queue' | 'interrupt';

export type PosePatch = Partial<Record<ParamId, number>>;
export type MotionProducer = (timeSec: number, out: PosePatch) => void;
export type DeliveryRole = { reportingOwner: boolean; audibleOwner: boolean };
export type MediaPosition = { generation: number; sourceFrame: number; rateHz: number };
export type ActorRef = { stageRevision: number; actorKey: string };
export type FocusPoint = { viewRevision: number; space: 'screen-dip' | 'client-css'; x: number; y: number };
export type FrameEvidence = {
  actor: ActorRef;
  frameSeq: number;
  rigRevision: string;
  stage: 'sampled' | 'drawSubmitted' | 'pixelsObserved';
};

export type OutputLease = {
  clientId: string;
  epoch: number;
  expiresAt: number;
  kind: 'finite' | 'stream';
};

export type ArbitrationPolicy = {
  /** Channels currently held by local controls or tracking. */
  protectedParams?: ReadonlySet<ParamId>;
};

export interface AgentCommandOptions {
  version?: 1;
  idempotencyKey?: string;
  track?: 'performance' | 'gesture';
  scope?: 'performance' | 'gesture' | 'speech' | 'all';
  operationId?: string;
  ttlMs?: number;
  producerId?: string;
  seq?: number;
}

export type AgentOperationReceipt = {
  operationId: string;
  requestId: string;
  recipients: Array<{
    clientId: string;
    status: 'sent' | 'queued' | 'started' | 'applied' | 'done' | 'interrupted' | 'rejected' | 'failed' | 'unknown';
    reason?: string;
    audio?: 'none' | 'pending' | 'playing' | 'ended' | 'cut' | 'failed';
    recording?: 'pending' | 'uploading' | 'exported' | 'interrupted' | 'failed';
    outputPath?: string;
  }>;
};

export type AgentSemanticState =
  | 'idle'
  | 'listening'
  | 'thinking'
  | 'speaking'
  | 'working'
  | 'error';

export type AgentEase = 'linear' | 'easeIn' | 'easeOut' | 'easeInOut';

export interface AgentKeyframe {
  /** Time offset in seconds from clip start (>= 0). */
  t: number;
  /** Easing function applied when interpolating into this keyframe. */
  ease?: AgentEase;
  /** Partial Live2D parameter overrides at this timestamp. */
  params: Partial<Record<ParamId, number>>;
}

export interface AgentSpeechSpec {
  /** Transcript text used to synthesize AIUEO viseme mouth shapes. */
  text?: string;
  /** HTTP/relative audio URL (e.g. `/api/agent/audio/line1.wav`). */
  audioUrl?: string;
  /** Base64-encoded audio clip (WAV/MP3/OGG/WebM) for zero-temp-file TTS injection. */
  audioBase64?: string;
  /** MIME type for `audioBase64` (defaults to `audio/wav`). */
  audioMime?: string;
  /** Speech rate multiplier for text-derived visemes (0.5 - 2.5, default 1). */
  rate?: number;
  /** Optional explicit speech duration in seconds (useful for silent text-only visemes). */
  durationSec?: number;
}

export interface AgentRecordSpec {
  /** Relative output path confined inside `exports/` and ending with `.webm`. */
  outputPath: string;
  /** Target capture frame rate (15 - 60, default 30). */
  fps?: number;
  /** Optional MediaRecorder video bitrate in bits/sec (default 6_000_000). */
  videoBitsPerSecond?: number;
  /** Optional preferred MediaRecorder MIME type. */
  mimeType?: string;
}

export interface AgentPerformRequest extends AgentCommandOptions {
  requestId?: string;
  /** Which connected client(s) should execute this clip (default `'primary'`). */
  target?: AgentTarget;
  /** `'queue'` appends to FIFO queue (default); `'interrupt'` cancels active clip and plays immediately. */
  mode?: AgentPerformMode;
  /** `'add'` applies keyframe deltas on top of the current baseline pose instead of overwriting absolute values. */
  blendMode?: 'set' | 'add';
  /** Optional character pack ID to switch to before playing. */
  characterId?: string;
  /** Optional expression preset ID to apply for this clip. */
  expression?: string;
  /** Optional declarative prop / part visibility toggles. */
  props?: Record<string, boolean>;
  /** Optional TTS audio + viseme lip-sync specification. */
  speech?: AgentSpeechSpec;
  /** Optional parameter keyframe timeline. */
  keyframes?: AgentKeyframe[];
  /** Optional explicit clip duration in seconds. */
  durationSec?: number;
  /** Optional transparent WebM canvas recording specification. */
  record?: AgentRecordSpec;
}

export interface AgentStateRequest extends AgentCommandOptions {
  requestId?: string;
  target?: AgentTarget;
  state?: AgentSemanticState;
  characterId?: string;
  expression?: string;
  props?: Record<string, boolean>;
  /** Optional persistent parameter overrides while this semantic state is active. Pass `null` to clear overrides explicitly. */
  params?: Partial<Record<ParamId, number>> | null;
}

export interface AgentInterruptRequest extends AgentCommandOptions {
  requestId?: string;
  target?: AgentTarget;
  /** When true, also resets semantic state back to `'idle'`. */
  resetState?: boolean;
}

export interface AgentPropCapability {
  id: string;
  label: string;
  labelZh?: string;
  visible: boolean;
}

export interface AgentClientCapabilities {
  role: AgentClientRole;
  characterId: string;
  availableCharacters: string[];
  expressions: string[];
  props: AgentPropCapability[];
  canRecord: boolean;
  /** This renderer echoes playbackId on clip events and recording uploads. */
  supportsPlaybackId?: boolean;
  /** Can address individual tracks and operations without a global stop. */
  supportsScopedInterrupt?: boolean;
  supportsParallelGesture?: boolean;
  /** Monotonic local rig installation revision reported by AgentHostAdapter. */
  rigRevision?: number;
  /** True when this client has paused local playback (e.g. Studio while Desktop Pet owns rendering). */
  paused?: boolean;
}

export interface AgentClientInfo extends AgentClientCapabilities {
  clientId: string;
  primary: boolean;
  connectedAt: number;
}

export type AgentEventKind =
  | 'queued'
  | 'started'
  | 'done'
  | 'interrupted'
  | 'exported'
  | 'state'
  | 'error';

export interface AgentRuntimeEvent {
  clientId?: string;
  role?: AgentClientRole;
  event: AgentEventKind;
  component?: 'audio' | 'recording';
  requestId?: string;
  queueLength?: number;
  state?: AgentSemanticState;
  outputPath?: string;
  detail?: string;
  ts: number;
}

export type AgentDriverClientMessage =
  | {
      type: 'hello';
      capabilities: AgentClientCapabilities;
    }
  | {
      type: 'capabilities';
      capabilities: AgentClientCapabilities;
    }
  | {
      /** The sound ended or failed to start. Pose and recording may continue. */
      type: 'audio-ended';
      playbackId: string;
      requestId: string;
    }
  | {
      type: 'event';
      event: AgentEventKind;
      requestId?: string;
      playbackId?: string;
      /** Audio and recording can fail independently while the clip keeps playing. */
      component?: 'audio' | 'recording';
      queueLength?: number;
      state?: AgentSemanticState;
      outputPath?: string;
      detail?: string;
      ts: number;
    };

export type AgentDriverServerMessage =
  | {
      type: 'welcome';
      clientId: string;
      primary: boolean;
    }
  | {
      type: 'role:primary';
      primary: boolean;
    }
  | {
      /** Another renderer received finite speech. Only the local preview should yield. */
      type: 'audio:claimed';
    }
  | {
      type: 'perform';
      requestId: string;
      /** Bridge-assigned identity for this delivery, independent of a caller's reusable requestId. */
      playbackId: string;
      mode: AgentPerformMode;
      payload: AgentPerformRequest;
      operationId?: string;
      deliveryRole?: DeliveryRole;
      outputLease?: OutputLease;
      allowAudio: boolean;
      allowRecord: boolean;
    }
  | {
      type: 'state';
      requestId: string;
      payload: AgentStateRequest;
    }
  | {
      type: 'interrupt';
      requestId: string;
      resetState: boolean;
      scope?: AgentInterruptRequest['scope'];
      operationId?: string;
      /** A previous primary keeps any work explicitly addressed to its own role. */
      primaryOnly?: boolean;
    };

export type AgentRecordingResult =
  | { state: 'exported'; outputPath: string }
  | { state: 'interrupted' }
  | { state: 'error'; detail?: string };

export interface AgentStatusResponse {
  ok: true;
  connectedClients: number;
  primaryClientId: string | null;
  clients: AgentClientInfo[];
  state: AgentSemanticState;
  activeRequestId: string | null;
  /** An unfinished finite clip requested audio, including work held by a former primary. */
  hasPendingAudio?: boolean;
  queueLength: number;
  lastEvent: AgentRuntimeEvent | null;
  /** Current shared audio output lease across finite clips and MOSS streaming. */
  voiceLease?: OutputLease | null;
  /** Most recently accepted recording, independent of speech and motion completion. */
  latestRecording?: { requestId: string } & ({ state: 'pending' } | AgentRecordingResult);
}
