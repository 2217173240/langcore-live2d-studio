import type { Locale } from '../i18n/translations';
import type { FocusPoint } from '../engine/spatialFocus';
import type {
  FaceTrackingConfig,
  ParamValues,
  PhysicsConfig,
  TrackingMode,
  TrackingTelemetry,
} from './live2d';

export interface PetCharacterOption {
  id: string;
  name: string;
  rigUrl: string;
}

export interface PetPartStateMap {
  [partId: string]: {
    visible: boolean;
    opacity: number;
  };
}

export interface PetSyncState {
  locale: Locale;
  characterId: string;
  characters: PetCharacterOption[];
  trackingMode: TrackingMode;
  cursorEyesOnly?: boolean;
  autoExpression?: boolean;
  /** Omit to keep the current observation, send null to release it. */
  focusTarget?: FocusPoint | null;
  holdLastPose?: boolean;
  activeExpressionId: string;
  trackingConfig: FaceTrackingConfig;
  physicsConfig: PhysicsConfig;
  partStates: PetPartStateMap;
  exprPartOverrides?: Record<string, boolean>;
  manualParams: ParamValues;
  head9AxisEnabled?: boolean;
  /** Initial handoff flags sent on /api/pet/open; omitted on ongoing state:sync updates */
  webcamEnabled?: boolean;
  audioLipSyncEnabled?: boolean;
}

export interface PetLiveFrame {
  source: 'speech' | 'manual';
  /** Bind manual edits to their rig. Older clients send unscoped, live-only frames. */
  characterId?: string;
  params: Partial<ParamValues>;
  mouthOnly: boolean;
  ts: number;
}

export interface PetRuntimeStatus {
  available: boolean;
  open: boolean;
  visible: boolean;
  clickThroughLocked: boolean;
  captureProtected: boolean;
  captureProtectionSupported?: boolean;
  characterId: string;
  webcamActive: boolean;
  audioActive: boolean;
  electronAvailable?: boolean;
}

export type PetCommandAction =
  | 'show'
  | 'toggle-visible'
  | 'toggle-lock'
  | 'toggle-capture-protection'
  | 'reset-bounds'
  | 'quit';

export type PetTrackingCommandAction =
  | 'start-webcam'
  | 'stop-webcam'
  | 'calibrate'
  | 'start-audio'
  | 'stop-audio';

export type PetBridgeMessage =
  | { type: 'state:sync'; state: PetSyncState }
  | { type: 'tracking:command'; action: PetTrackingCommandAction; calibrationId?: string }
  | { type: 'frame:params'; frame: PetLiveFrame }
  | { type: 'pet:status'; status: PetRuntimeStatus }
  | { type: 'pet:telemetry'; telemetry: TrackingTelemetry; calibrationId?: string; cameraEnded?: true }
  | { type: 'pet:character-changed'; characterId: string; manualParams?: ParamValues }
  | { type: 'studio:connection'; connected: boolean };

export interface PetCursorTick {
  normalized: { x: number; y: number };
  local: { x: number; y: number; insideBounds: boolean };
  ctrlPressed: boolean;
  ctrlPollingAvailable?: boolean;
}

export interface PetMenuLabels {
  show: string;
  hide: string;
  webcam: string;
  calibrate: string;
  microphone: string;
  switchCharacter: string;
  clickThrough: string;
  captureProtection: string;
  resetBounds: string;
  reload: string;
  close: string;
}

export interface PetTraySyncPayload {
  characterId: string;
  characters: PetCharacterOption[];
  webcamActive: boolean;
  audioActive: boolean;
  menuLabels: PetMenuLabels;
}

export type PetMainAction =
  | { type: 'select-character'; characterId: string }
  | { type: 'toggle-webcam' }
  | { type: 'calibrate' }
  | { type: 'toggle-audio' }
  | { type: 'lock-changed'; locked: boolean }
  | { type: 'capture-protection-changed'; captureProtected: boolean; captureProtectionSupported: boolean }
  | { type: 'visibility-changed'; visible: boolean }
  | { type: 'before-quit' };

export interface PetMainStateSnapshot {
  visible: boolean;
  clickThroughLocked: boolean;
  captureProtected: boolean;
  captureProtectionSupported: boolean;
}

type DipBounds = Readonly<{ x: number; y: number; width: number; height: number }>;

export interface PetWindowGeometry {
  readonly boundsDip: DipBounds;
  readonly displayBoundsDip: DipBounds;
  readonly scaleFactor: number;
  readonly viewRevision: number;
  readonly activeWindowId?: string | null;
  readonly userBusy?: boolean;
  readonly lastPhysicalInputAt?: number;
}

export interface PetElectronAPI {
  getWindowGeometry?: () => Promise<PetWindowGeometry | null>;
  onWindowGeometryChanged?: (cb: (geometry: PetWindowGeometry) => void) => () => void;
  schedulePlaybackCheck?: (callback: () => void, delay: number) => () => void;
  setMousePassthrough: (passthrough: boolean, ctrlUnlockArmed?: boolean) => void;
  startDrag: () => void;
  dragMove: () => void;
  endDrag: () => void;
  wheelZoom: (deltaY: number) => void;
  startResize: () => void;
  resizeMove: () => void;
  endResize: () => void;
  setClickThroughLocked: (locked: boolean) => void;
  getMainState?: () => Promise<PetMainStateSnapshot>;
  showContextMenu: () => void;
  syncTrayState: (payload: PetTraySyncPayload) => void;
  onCursorTick: (cb: (tick: PetCursorTick) => void) => () => void;
  onMainAction: (cb: (action: PetMainAction) => void) => () => void;
}

declare global {
  interface Window {
    petAPI?: PetElectronAPI;
  }
}

export interface ContextMenuSuppressInput {
  ctrlKey: boolean;
  nowMs: number;
  suppressUntilMs: number;
}

/**
 * Suppresses macOS's synthetic `contextmenu` event triggered by `Control + Left-Click`
 * so toggling click-through lock never pops up the right-click menu alongside it.
 */
export function shouldSuppressPetContextMenu(input: ContextMenuSuppressInput): boolean {
  return input.ctrlKey || input.nowMs < input.suppressUntilMs;
}
