import type { IncomingMessage, ServerResponse } from 'node:http';
import { createDefaultParams } from 'banana-live2d-player';
import type {
  PetBridgeMessage,
  PetCommandAction,
  PetRuntimeStatus,
  PetSyncState,
} from '../src/types/petBridge.ts';
import { isAuthorizedObsRequest, sendJson } from './obsBridgeCore.ts';

export { isLocalHostHeader } from './obsBridgeCore.ts';

export const PET_WS_MAX_PAYLOAD_BYTES = 6 * 1024 * 1024;

export interface WsLike {
  readyState: number;
  send(data: string): void;
  on(event: 'message', cb: (data: Buffer | string) => void): void;
  on(event: 'close', cb: () => void): void;
  on(event: 'error', cb: (err: Error) => void): void;
  close?: () => void;
}

export interface PetProcessLauncher {
  isElectronAvailable(): boolean;
  isCaptureProtectionSupported?: () => boolean;
  isRunning(): boolean;
  open(devOrigin: string, characterId?: string): Promise<void>;
  close(): Promise<void>;
  sendCommand(action: PetCommandAction): void;
}

export interface PetBridgeCore {
  getStatus(): PetRuntimeStatus;
  notifyProcessExited(): void;
  handleHttpRequest(
    req: IncomingMessage,
    res: ServerResponse,
    devOrigin: string
  ): Promise<boolean>;
  handleWsConnection(ws: WsLike, role: 'studio' | 'pet'): void;
  dispose(): Promise<void>;
}

const WS_OPEN = 1;

export function isPetWsUpgradePath(url: string | undefined): boolean {
  if (!url) return false;
  try {
    const parsed = new URL(url, 'http://localhost');
    return parsed.pathname === '/pet-ws';
  } catch {
    return false;
  }
}

function isCrossSiteFetchHeader(headers: IncomingMessage['headers'] | undefined): boolean {
  const raw = headers?.['sec-fetch-site'];
  if (raw === undefined) return false;
  const list = Array.isArray(raw) ? raw : [raw];
  return list.some((val) =>
    String(val || '')
      .split(',')
      .some((part) => part.trim().toLowerCase() === 'cross-site')
  );
}

export function isAuthorizedPetRequest(
  req: Pick<IncomingMessage, 'headers' | 'socket'>
): boolean {
  if (isCrossSiteFetchHeader(req.headers)) return false;
  return isAuthorizedObsRequest(req, false);
}

function readJsonBody(
  req: IncomingMessage
): Promise<{ ok: true; data: Record<string, unknown> } | { ok: false; status: number; error: string }> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let tooLarge = false;
    let settled = false;
    let ended = false;
    const MAX_BODY = 1024 * 1024;
    const finish = (
      result: { ok: true; data: Record<string, unknown> } | { ok: false; status: number; error: string }
    ) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    req.on('data', (chunk: Buffer | string) => {
      if (tooLarge || settled) return;
      const buf = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
      size += buf.length;
      if (size > MAX_BODY) {
        tooLarge = true;
        chunks.length = 0;
        return;
      }
      chunks.push(buf);
    });
    req.on('end', () => {
      ended = true;
      if (tooLarge) {
        finish({ ok: false, status: 413, error: 'BODY_TOO_LARGE' });
        return;
      }
      if (!chunks.length) {
        finish({ ok: true, data: {} });
        return;
      }
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          finish({ ok: false, status: 400, error: 'INVALID_JSON' });
          return;
        }
        finish({ ok: true, data: parsed as Record<string, unknown> });
      } catch {
        finish({ ok: false, status: 400, error: 'INVALID_JSON' });
      }
    });
    req.on('aborted', () => finish({ ok: false, status: 400, error: 'REQUEST_ABORTED' }));
    req.on('close', () => {
      if (!ended && !req.complete) {
        finish({ ok: false, status: 400, error: 'REQUEST_ABORTED' });
      }
    });
    req.on('error', () => finish({ ok: false, status: 400, error: 'INVALID_REQUEST_BODY' }));
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasText(value: unknown): boolean {
  return typeof value === 'string' && value.trim().length > 0;
}

function validParams(value: unknown): boolean {
  return isRecord(value) && Object.values(value).every(Number.isFinite);
}

const TRACKING_MODES = new Set<unknown>(['manual', 'cursor', 'gyro', 'demo', 'webcam']);
const BOOLEAN_SETTINGS = new Set([
  'enabled', 'breathEnabled', 'autoBlink', 'ledPulse',
  'mirror', 'privacyMode', 'showLandmarks', 'audioLipSync',
]);

function validSettings(value: unknown): boolean {
  if (value === undefined) return true;
  if (!isRecord(value)) return false;
  return Object.entries(value).every(([key, field]) => {
    if (key === 'mode') return TRACKING_MODES.has(field);
    return BOOLEAN_SETTINGS.has(key) ? typeof field === 'boolean' : Number.isFinite(field);
  });
}

// A WS snapshot replaces the reconnect cache. Older senders may omit the optional controls.
function isValidSyncState(state: unknown): boolean {
  if (!isRecord(state) || !hasText(state.characterId) || !hasText(state.activeExpressionId)) return false;
  if (!isRecord(state.partStates)) return false;
  for (const part of Object.values(state.partStates)) {
    if (!isRecord(part) || typeof part.visible !== 'boolean' || !Number.isFinite(part.opacity)) return false;
  }
  if (state.characters !== undefined) {
    if (!Array.isArray(state.characters)) return false;
    for (const c of state.characters) {
      if (!isRecord(c) || !hasText(c.id) || typeof c.name !== 'string' || typeof c.rigUrl !== 'string') return false;
    }
  }
  if (state.trackingMode !== undefined && !TRACKING_MODES.has(state.trackingMode)) return false;
  for (const key of ['webcamEnabled', 'audioLipSyncEnabled', 'cursorEyesOnly', 'head9AxisEnabled']) {
    if (state[key] !== undefined && typeof state[key] !== 'boolean') return false;
  }
  const { manualParams, exprPartOverrides } = state;
  if (manualParams !== undefined && !validParams(manualParams)) return false;
  if (exprPartOverrides !== undefined) {
    if (!isRecord(exprPartOverrides) || !Object.values(exprPartOverrides).every(v => typeof v === 'boolean')) return false;
  }
  return validSettings(state.physicsConfig) && validSettings(state.trackingConfig);
}

function isValidPetStatus(status: unknown): boolean {
  if (!isRecord(status)) return false;
  return (
    (status.characterId === undefined || hasText(status.characterId)) &&
    typeof status.visible === 'boolean' &&
    typeof status.clickThroughLocked === 'boolean' &&
    typeof status.captureProtected === 'boolean' &&
    typeof status.webcamActive === 'boolean' &&
    typeof status.audioActive === 'boolean'
  );
}

function safeSend(ws: WsLike, msg: PetBridgeMessage): void {
  if (ws.readyState !== WS_OPEN) return;
  try {
    ws.send(JSON.stringify(msg));
  } catch {
    // Ignore transient closed-socket write errors
  }
}

export function createPetBridgeCore(launcher: PetProcessLauncher): PetBridgeCore {
  const studioClients = new Set<WsLike>();
  const petClients = new Set<WsLike>();

  let cachedState: PetSyncState | null = null;
  let visible = true;
  let clickThroughLocked = false;
  let captureProtected = false;
  let characterId = 'langcore';
  let webcamActive = false;
  let audioActive = false;

  function isCaptureProtectionSupported(): boolean {
    return launcher.isCaptureProtectionSupported ? launcher.isCaptureProtectionSupported() : true;
  }

  function getStatus(): PetRuntimeStatus {
    const running = launcher.isRunning();
    const captureProtectionSupported = isCaptureProtectionSupported();
    return {
      available: true,
      open: running,
      visible: running ? visible : false,
      clickThroughLocked: running ? clickThroughLocked : false,
      captureProtected: running && captureProtectionSupported ? captureProtected : false,
      captureProtectionSupported,
      characterId,
      webcamActive: running ? webcamActive : false,
      audioActive: running ? audioActive : false,
      electronAvailable: launcher.isElectronAvailable(),
    };
  }

  function broadcastTo(targets: Set<WsLike>, msg: PetBridgeMessage): void {
    for (const client of targets) {
      safeSend(client, msg);
    }
  }

  function broadcastStatus(): void {
    broadcastTo(studioClients, { type: 'pet:status', status: getStatus() });
  }

  function clearOneShotHandoffFlags(): void {
    if (cachedState) {
      cachedState = {
        ...cachedState,
        webcamEnabled: false,
        audioLipSyncEnabled: false,
      };
    }
  }

  function notifyProcessExited(): void {
    visible = false;
    clickThroughLocked = false;
    captureProtected = false;
    webcamActive = false;
    audioActive = false;
    clearOneShotHandoffFlags();
    broadcastStatus();
  }

  function handleWsConnection(ws: WsLike, role: 'studio' | 'pet'): void {
    if (role === 'studio') {
      studioClients.add(ws);
      safeSend(ws, { type: 'pet:status', status: getStatus() });
      if (studioClients.size === 1) {
        broadcastTo(petClients, { type: 'studio:connection', connected: true });
      }
    } else {
      petClients.add(ws);
      if (cachedState) {
        safeSend(ws, { type: 'state:sync', state: cachedState });
      }
      safeSend(ws, { type: 'studio:connection', connected: studioClients.size > 0 });
    }

    ws.on('message', (raw) => {
      const byteLen = typeof raw === 'string' ? Buffer.byteLength(raw, 'utf8') : raw.length;
      if (byteLen > PET_WS_MAX_PAYLOAD_BYTES) return;
      let msg: PetBridgeMessage;
      try {
        msg = JSON.parse(typeof raw === 'string' ? raw : raw.toString('utf8')) as PetBridgeMessage;
      } catch {
        return;
      }
      if (!msg || typeof msg.type !== 'string') return;

      if (role === 'studio') {
        if (msg.type === 'state:sync') {
          if (!isValidSyncState(msg.state)) return;
          const prevWebcam = cachedState?.webcamEnabled;
          const prevAudio = cachedState?.audioLipSyncEnabled;
          cachedState = {
            ...msg.state,
            webcamEnabled:
              typeof msg.state.webcamEnabled === 'boolean' ? msg.state.webcamEnabled : prevWebcam,
            audioLipSyncEnabled:
              typeof msg.state.audioLipSyncEnabled === 'boolean'
                ? msg.state.audioLipSyncEnabled
                : prevAudio,
          };
          characterId = msg.state.characterId || characterId;
          broadcastTo(petClients, msg);
        } else if (msg.type === 'frame:params') {
          const frame = msg.frame;
          if (!frame || !validParams(frame.params) || !Number.isFinite(frame.ts)) return;
          if (frame.characterId !== undefined && frame.characterId !== cachedState?.characterId) return;
          // Speech is temporary. Only a manual edit for this exact rig survives a renderer reload.
          if (cachedState && frame.characterId === cachedState.characterId &&
              frame.source === 'manual' && frame.mouthOnly === false) {
            cachedState.manualParams = { ...cachedState.manualParams, ...frame.params };
          }
          broadcastTo(petClients, msg);
        } else if (msg.type === 'tracking:command') {
          // A renderer may disconnect before it can acknowledge a stop. Revoke the
          // corresponding handoff now, keeping reported device activity unchanged.
          if (cachedState && msg.action === 'stop-webcam') cachedState.webcamEnabled = false;
          if (cachedState && msg.action === 'stop-audio') cachedState.audioLipSyncEnabled = false;
          broadcastTo(petClients, msg);
        }
      } else {
        if (msg.type === 'pet:status') {
          if (!isValidPetStatus(msg.status)) return;
          visible = msg.status.visible;
          clickThroughLocked = msg.status.clickThroughLocked;
          captureProtected = isCaptureProtectionSupported() && msg.status.captureProtected;
          characterId = msg.status.characterId || characterId;
          webcamActive = msg.status.webcamActive;
          audioActive = msg.status.audioActive;
          if (cachedState) {
            cachedState = {
              ...cachedState,
              webcamEnabled: webcamActive,
              audioLipSyncEnabled: audioActive,
            };
          }
          broadcastStatus();
        } else if (msg.type === 'pet:character-changed') {
          if (!hasText(msg.characterId) || (msg.manualParams !== undefined && !validParams(msg.manualParams))) return;
          characterId = msg.characterId;
          if (cachedState && cachedState.characterId !== characterId) {
            // A tray switch can happen with Studio disconnected. Only preferences
            // and device ownership carry over from the previous character.
            cachedState = {
              ...cachedState,
              characterId,
              activeExpressionId: 'default',
              partStates: {},
              exprPartOverrides: {},
              manualParams: { ...createDefaultParams(), ...msg.manualParams },
            };
          }
          broadcastTo(studioClients, msg);
          broadcastStatus();
        } else if (msg.type === 'pet:telemetry') {
          broadcastTo(studioClients, msg);
        }
      }
    });

    const onDisconnect = () => {
      if (role === 'studio') {
        studioClients.delete(ws);
        if (studioClients.size === 0) {
          broadcastTo(petClients, { type: 'studio:connection', connected: false });
        }
      } else {
        petClients.delete(ws);
      }
    };

    ws.on('close', onDisconnect);
    ws.on('error', () => {
      onDisconnect();
    });
  }

  async function handleHttpRequest(
    req: IncomingMessage,
    res: ServerResponse,
    devOrigin: string
  ): Promise<boolean> {
    const rawUrl = req.url || '';
    let pathname: string;
    try {
      pathname = new URL(rawUrl, 'http://localhost').pathname;
    } catch {
      return false;
    }
    if (!pathname.startsWith('/api/pet/')) {
      return false;
    }

    if (!isAuthorizedPetRequest(req)) {
      sendJson(res, 403, { ok: false, error: 'LOCAL_ONLY' });
      return true;
    }

    if (req.method === 'GET' && pathname === '/api/pet/status') {
      sendJson(res, 200, getStatus());
      return true;
    }

    if (req.method === 'POST' && pathname === '/api/pet/open') {
      const bodyResult = await readJsonBody(req);
      if (!bodyResult.ok) {
        sendJson(res, bodyResult.status, { ok: false, error: bodyResult.error });
        return true;
      }
      const body = bodyResult.data;
      const state = body.state as PetSyncState | undefined;
      if (state && typeof state === 'object') {
        cachedState = state;
        if (typeof state.characterId === 'string') {
          characterId = state.characterId;
        }
      }

      if (launcher.isRunning()) {
        visible = true;
        launcher.sendCommand('show');
        broadcastTo(petClients, { type: 'pet:command', action: 'show' });
        if (cachedState) {
          broadcastTo(petClients, { type: 'state:sync', state: cachedState });
        }
        broadcastStatus();
        sendJson(res, 200, { ok: true, status: getStatus() });
        return true;
      }

      try {
        await launcher.open(devOrigin, characterId);
        visible = true;
        clickThroughLocked = false;
        captureProtected = false;
        broadcastStatus();
        sendJson(res, 200, { ok: true, status: getStatus() });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        const code = message.includes('ELECTRON_NOT_INSTALLED') ? 503 : 500;
        sendJson(res, code, { ok: false, error: message, status: getStatus() });
      }
      return true;
    }

    if (req.method === 'POST' && pathname === '/api/pet/close') {
      broadcastTo(petClients, { type: 'pet:command', action: 'quit' });
      await launcher.close();
      visible = false;
      clickThroughLocked = false;
      captureProtected = false;
      webcamActive = false;
      audioActive = false;
      clearOneShotHandoffFlags();
      broadcastStatus();
      sendJson(res, 200, { ok: true, status: getStatus() });
      return true;
    }

    if (req.method === 'POST' && pathname === '/api/pet/command') {
      const bodyResult = await readJsonBody(req);
      if (!bodyResult.ok) {
        sendJson(res, bodyResult.status, { ok: false, error: bodyResult.error });
        return true;
      }
      const body = bodyResult.data;
      const action = body.action as PetCommandAction | undefined;
      const validActions: PetCommandAction[] = [
        'show',
        'toggle-visible',
        'toggle-lock',
        'toggle-capture-protection',
        'reset-bounds',
        'quit',
      ];
      if (!action || !validActions.includes(action)) {
        sendJson(res, 400, { ok: false, error: 'INVALID_ACTION' });
        return true;
      }
      if (!launcher.isRunning()) {
        sendJson(res, 409, { ok: false, error: 'PET_NOT_RUNNING', status: getStatus() });
        return true;
      }
      if (action === 'toggle-visible') {
        visible = !visible;
      } else if (action === 'toggle-lock') {
        clickThroughLocked = !clickThroughLocked;
      } else if (action === 'toggle-capture-protection') {
        if (!isCaptureProtectionSupported()) {
          sendJson(res, 400, {
            ok: false,
            error: 'CAPTURE_PROTECTION_UNSUPPORTED',
            status: getStatus(),
          });
          return true;
        }
        captureProtected = !captureProtected;
      }
      launcher.sendCommand(action);
      broadcastTo(petClients, { type: 'pet:command', action });
      broadcastStatus();
      sendJson(res, 200, { ok: true, status: getStatus() });
      return true;
    }

    sendJson(res, 404, { ok: false, error: 'NOT_FOUND' });
    return true;
  }

  async function dispose(): Promise<void> {
    if (launcher.isRunning()) {
      await launcher.close();
    }
    for (const c of studioClients) c.close?.();
    for (const c of petClients) c.close?.();
    studioClients.clear();
    petClients.clear();
  }

  return {
    getStatus,
    notifyProcessExited,
    handleHttpRequest,
    handleWsConnection,
    dispose,
  };
}
