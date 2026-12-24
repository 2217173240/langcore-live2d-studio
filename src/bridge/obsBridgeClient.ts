import {
  MAX_OBS_ACCESSORY_DATA_URL_BYTES,
  OBS_STATUS_PATH,
  OBS_WS_PATH,
  type ObsBridgeMessage,
  type ObsBridgeRole,
  type ObsBridgeStatus,
  type ObsLiveFrame,
  type ObsStageSnapshot,
} from '../types/obsBridge.ts';
import type { WornAccessory } from '../accessories/userAccessories.ts';

/**
 * Probes whether the local Vite OBS mirror bridge is active.
 * Returns null silently on static-only hosts (e.g. Cloudflare Workers).
 */
export async function probeObsBridge(): Promise<ObsBridgeStatus | null> {
  if (typeof window === 'undefined' || typeof fetch === 'undefined') return null;
  try {
    const res = await fetch(OBS_STATUS_PATH, { cache: 'no-store' });
    const contentType = res.headers.get('content-type') || '';
    if (!res.ok || !contentType.includes('application/json')) {
      return null;
    }
    const data = (await res.json()) as Partial<ObsBridgeStatus>;
    if (data?.available !== true) {
      return null;
    }
    return {
      available: true,
      studioCount: typeof data.studioCount === 'number' ? data.studioCount : 0,
      obsCount: typeof data.obsCount === 'number' ? data.obsCount : 0,
    };
  } catch {
    return null;
  }
}

export interface ObsBridgeSocketOptions {
  /** Whether to automatically replay cached offline state on reconnect (default: true). */
  replayPendingOnReconnect?: boolean;
}

const MAX_CONSECUTIVE_RECONNECT_FAILURES = 6;

export class ObsBridgeSocket {
  private readonly role: ObsBridgeRole;
  private readonly onMessage: (msg: ObsBridgeMessage) => void;
  private readonly onConnectionChange?: (connected: boolean) => void;
  private readonly replayPendingOnReconnect: boolean;
  private ws: WebSocket | null = null;
  private disposed = false;
  private reconnectTimer: ReturnType<typeof globalThis.setTimeout> | null = null;
  private retryDelayMs = 600;
  private consecutiveFailures = 0;
  private reconnectPaused = false;
  private visibilityListener: (() => void) | null = null;
  private latestPendingState: ObsStageSnapshot | null = null;

  constructor(
    role: ObsBridgeRole,
    onMessage: (msg: ObsBridgeMessage) => void,
    onConnectionChange?: (connected: boolean) => void,
    options?: ObsBridgeSocketOptions
  ) {
    this.role = role;
    this.onMessage = onMessage;
    this.onConnectionChange = onConnectionChange;
    this.replayPendingOnReconnect = options?.replayPendingOnReconnect ?? true;
    if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
      this.visibilityListener = () => {
        if (!document.hidden && this.reconnectPaused && !this.disposed && !this.ws) {
          this.reconnect();
        }
      };
      document.addEventListener('visibilitychange', this.visibilityListener);
    }
    this.connect();
  }

  private getWsUrl(): string {
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    return `${proto}//${window.location.host}${OBS_WS_PATH}?role=${this.role}`;
  }

  private connect(): void {
    if (this.disposed) return;
    try {
      const ws = new WebSocket(this.getWsUrl());
      this.ws = ws;

      ws.addEventListener('open', () => {
        if (this.disposed || this.ws !== ws) return;
        this.retryDelayMs = 600;
        this.consecutiveFailures = 0;
        this.reconnectPaused = false;
        if (!this.replayPendingOnReconnect) {
          this.latestPendingState = null;
        }
        this.onConnectionChange?.(true);
        if (this.latestPendingState) {
          const pending = this.latestPendingState;
          this.latestPendingState = null;
          this.sendState(pending);
        }
      });

      ws.addEventListener('message', (event) => {
        if (this.disposed || this.ws !== ws) return;
        try {
          const parsed = JSON.parse(String(event.data)) as ObsBridgeMessage;
          if (parsed && typeof parsed.type === 'string') {
            this.onMessage(parsed);
          }
        } catch {
          // Ignore malformed JSON frames
        }
      });

      ws.addEventListener('close', () => {
        if (this.ws === ws) {
          this.ws = null;
        }
        if (this.disposed) return;
        this.onConnectionChange?.(false);
        this.scheduleReconnect();
      });

      ws.addEventListener('error', () => {
        try {
          ws.close();
        } catch {
          // ignore
        }
      });
    } catch {
      this.ws = null;
      this.scheduleReconnect();
    }
  }

  private scheduleReconnect(): void {
    if (this.disposed || this.reconnectTimer !== null) return;
    if (this.consecutiveFailures >= MAX_CONSECUTIVE_RECONNECT_FAILURES) {
      this.reconnectPaused = true;
      return;
    }
    this.consecutiveFailures += 1;
    const delay = this.retryDelayMs;
    this.retryDelayMs = Math.min(5000, Math.round(this.retryDelayMs * 1.6));
    this.reconnectTimer = globalThis.setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, delay);
  }

  public reconnect(): void {
    if (this.disposed) return;
    this.reconnectPaused = false;
    this.consecutiveFailures = 0;
    this.retryDelayMs = 600;
    if (this.reconnectTimer !== null) {
      globalThis.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) {
      return;
    }
    this.connect();
  }

  public clearPendingState(): void {
    this.latestPendingState = null;
  }

  public isOpen(): boolean {
    return this.ws !== null && this.ws.readyState === WebSocket.OPEN;
  }

  public sendState(state: ObsStageSnapshot): void {
    if (this.disposed) return;
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      try {
        this.ws.send(JSON.stringify({ type: 'state:sync', state }));
      } catch {
        this.latestPendingState = state;
      }
      return;
    }
    this.latestPendingState = state;
  }

  public sendFrame(frame: ObsLiveFrame): void {
    if (this.disposed) return;
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    // Drop live frames if socket backpressure builds up rather than queueing latency
    if (this.ws.bufferedAmount > 64 * 1024) return;
    try {
      this.ws.send(JSON.stringify({ type: 'frame:params', frame }));
    } catch {
      // Drop transient send error; next animation tick will resend
    }
  }

  public dispose(): void {
    this.disposed = true;
    this.reconnectPaused = false;
    this.latestPendingState = null;
    if (this.visibilityListener && typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
      document.removeEventListener('visibilitychange', this.visibilityListener);
      this.visibilityListener = null;
    }
    if (this.reconnectTimer !== null) {
      globalThis.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // ignore
      }
      this.ws = null;
    }
  }
}

const blobDataUrlCache = new Map<string, string | null>();

function readBlobAsDataUrl(blob: Blob): Promise<string | null> {
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () => {
      resolve(typeof reader.result === 'string' ? reader.result : null);
    };
    reader.onerror = () => resolve(null);
    reader.readAsDataURL(blob);
  });
}

async function resolveBlobToDataUrl(blobUrl: string): Promise<string | null> {
  if (blobDataUrlCache.has(blobUrl)) {
    return blobDataUrlCache.get(blobUrl) ?? null;
  }
  try {
    const res = await fetch(blobUrl);
    if (!res.ok) {
      return null;
    }
    const blob = await res.blob();
    if (blob.size > MAX_OBS_ACCESSORY_DATA_URL_BYTES) {
      blobDataUrlCache.set(blobUrl, null);
      return null;
    }
    const dataUrl = await readBlobAsDataUrl(blob);
    if (dataUrl !== null) {
      blobDataUrlCache.set(blobUrl, dataUrl);
    }
    return dataUrl;
  } catch {
    return null;
  }
}

/**
 * Converts local `blob:` worn accessories into inline data URLs so a separate browser
 * process (OBS Browser Source / CEF) can render them, and prunes stale cache entries.
 */
export async function prepareAccessoriesForObsSync(
  accessories: readonly WornAccessory[]
): Promise<WornAccessory[]> {
  const activeBlobUrls = new Set<string>();
  const resolved: WornAccessory[] = [];

  for (const item of accessories) {
    if (!item.src.startsWith('blob:')) {
      resolved.push(item);
      continue;
    }
    activeBlobUrls.add(item.src);
    const dataUrl = await resolveBlobToDataUrl(item.src);
    if (dataUrl) {
      resolved.push({ ...item, src: dataUrl });
    }
  }

  for (const cachedKey of blobDataUrlCache.keys()) {
    if (!activeBlobUrls.has(cachedKey)) {
      blobDataUrlCache.delete(cachedKey);
    }
  }

  return resolved;
}

const DATA_IMAGE_URL_PREFIX = /^data:image\/(png|webp|jpeg|gif);base64,/i;
const receivedDataUrlToBlobCache = new Map<string, string>();
let receivedCacheEpoch = 0;
let receivedRestoreSeq = 0;

export interface ObsAccessoryRestoreResult {
  readonly stale: boolean;
  readonly accessories: WornAccessory[];
}

export function computeObsAccessorySignature(accessories: readonly WornAccessory[]): string {
  return accessories
    .map(
      (w) =>
        `${w.key}|${w.anchor}|${w.placement?.x ?? 0}|${w.placement?.y ?? 0}|${w.placement?.size ?? 1}|${w.width}|${w.height}|${w.src.length}|${w.src.slice(0, 64)}|${w.src.slice(-32)}`
    )
    .join(';');
}

/**
 * Restores synced `data:image/...` accessories on the OBS side into stable local `blob:` URLs
 * and explicitly reports whether the restore was invalidated mid-flight so callers can
 * distinguish stale cancellation from a legitimate empty accessory list.
 */
export async function restoreAccessoriesFromObsSyncResult(
  accessories: readonly WornAccessory[]
): Promise<ObsAccessoryRestoreResult> {
  const epoch = receivedCacheEpoch;
  const seq = ++receivedRestoreSeq;
  const activeDataUrls = new Set<string>();
  const pendingNew = new Map<string, string>();
  const resolved: WornAccessory[] = [];

  const isStale = () => epoch !== receivedCacheEpoch || seq !== receivedRestoreSeq;
  const revokePendingNew = () => {
    for (const url of pendingNew.values()) {
      URL.revokeObjectURL(url);
    }
    pendingNew.clear();
  };

  for (const item of accessories) {
    if (!DATA_IMAGE_URL_PREFIX.test(item.src)) {
      resolved.push(item);
      continue;
    }
    activeDataUrls.add(item.src);
    let blobUrl = receivedDataUrlToBlobCache.get(item.src) ?? pendingNew.get(item.src);
    if (!blobUrl) {
      try {
        const res = await fetch(item.src);
        const blob = await res.blob();
        if (isStale()) {
          revokePendingNew();
          return { stale: true, accessories: [] };
        }
        blobUrl = URL.createObjectURL(blob);
        if (isStale()) {
          URL.revokeObjectURL(blobUrl);
          revokePendingNew();
          return { stale: true, accessories: [] };
        }
        pendingNew.set(item.src, blobUrl);
      } catch {
        continue;
      }
    }
    resolved.push({ ...item, src: blobUrl });
  }

  if (isStale()) {
    revokePendingNew();
    return { stale: true, accessories: [] };
  }

  for (const [dataUrl, blobUrl] of pendingNew.entries()) {
    const existing = receivedDataUrlToBlobCache.get(dataUrl);
    if (existing && existing !== blobUrl) {
      URL.revokeObjectURL(blobUrl);
      for (let i = 0; i < resolved.length; i++) {
        if (resolved[i].src === blobUrl) {
          resolved[i] = { ...resolved[i], src: existing };
        }
      }
    } else {
      receivedDataUrlToBlobCache.set(dataUrl, blobUrl);
    }
  }
  pendingNew.clear();

  for (const [dataUrl, blobUrl] of receivedDataUrlToBlobCache.entries()) {
    if (!activeDataUrls.has(dataUrl)) {
      URL.revokeObjectURL(blobUrl);
      receivedDataUrlToBlobCache.delete(dataUrl);
    }
  }

  return { stale: false, accessories: resolved };
}

/**
 * Restores synced `data:image/...` accessories on the OBS side into stable local `blob:` URLs
 * so `filterLoadableAccessories` accepts them and `wornStructureKey` stays compact/stable
 * across placement slider adjustments.
 */
export async function restoreAccessoriesFromObsSync(
  accessories: readonly WornAccessory[]
): Promise<WornAccessory[]> {
  return (await restoreAccessoriesFromObsSyncResult(accessories)).accessories;
}

/**
 * Coordinates async OBS snapshot accessory restoration with the enclosing snapshot sequence
 * so stale/cancelled restores never overwrite offline fallbacks or stamp old signatures.
 */
export async function applyObsSnapshotAccessories(input: {
  accessories: readonly WornAccessory[];
  seq: number;
  seqRef: { current: number };
  lastAppliedKeys: { accessories: string | null };
  onApply: (next: WornAccessory[]) => void;
}): Promise<'applied' | 'skipped' | 'stale'> {
  const accSig = computeObsAccessorySignature(input.accessories);
  if (accSig === input.lastAppliedKeys.accessories) {
    return 'skipped';
  }
  const result = await restoreAccessoriesFromObsSyncResult(input.accessories);
  if (result.stale || input.seq !== input.seqRef.current) {
    return 'stale';
  }
  input.lastAppliedKeys.accessories = accSig;
  input.onApply(result.accessories);
  return 'applied';
}

/**
 * Applies an offline `storage` fallback on the OBS side while invalidating any encompassing
 * in-flight snapshot restore and clearing the received blob cache.
 */
export function applyObsOfflineAccessoryFallback(input: {
  seqRef: { current: number };
  lastAppliedKeys: { accessories: string | null };
  fallback: WornAccessory[];
  onApply: (next: WornAccessory[]) => void;
}): void {
  input.seqRef.current += 1;
  input.lastAppliedKeys.accessories = null;
  clearObsReceivedAccessoryCache();
  input.onApply(input.fallback);
}

/** Revokes all OBS-side restored accessory blob URLs (call on OBS unmount). */
export function clearObsReceivedAccessoryCache(): void {
  receivedCacheEpoch += 1;
  receivedRestoreSeq += 1;
  for (const blobUrl of receivedDataUrlToBlobCache.values()) {
    URL.revokeObjectURL(blobUrl);
  }
  receivedDataUrlToBlobCache.clear();
}

/** Clears Studio-side blob->dataURL memoization (does not revoke Studio's active blob URLs). */
export function clearObsSentAccessoryCache(): void {
  blobDataUrlCache.clear();
}

export interface BackgroundTicker {
  start(): void;
  stop(): void;
  isRunning(): boolean;
  dispose(): void;
}

/**
 * Lightweight Web Worker ticker used only when OBS clients are connected AND the main
 * Studio tab is hidden (`document.hidden`), preventing Chromium's hidden-tab rAF pause
 * from freezing PC webcam / microphone lip-sync updates streamed to OBS.
 */
export function createBackgroundTicker(
  onTick: (nowMs: number) => void,
  intervalMs = 20
): BackgroundTicker {
  let worker: Worker | null = null;
  let fallbackTimer: number | null = null;
  let running = false;
  let disposed = false;

  const stop = () => {
    running = false;
    if (worker) {
      try {
        worker.postMessage('stop');
        worker.terminate();
      } catch {
        // ignore
      }
      worker = null;
    }
    if (fallbackTimer !== null) {
      window.clearInterval(fallbackTimer);
      fallbackTimer = null;
    }
  };

  const dispose = () => {
    disposed = true;
    stop();
  };

  const start = () => {
    if (disposed || running || typeof window === 'undefined') return;
    running = true;

    if (typeof Worker !== 'undefined' && typeof Blob !== 'undefined' && typeof URL !== 'undefined') {
      try {
        const script = [
          'let timer = null;',
          'self.onmessage = (e) => {',
          '  if (e.data && e.data.cmd === "start") {',
          '    if (timer !== null) clearInterval(timer);',
          '    timer = setInterval(() => self.postMessage(0), e.data.intervalMs);',
          '  } else if (e.data === "stop") {',
          '    if (timer !== null) { clearInterval(timer); timer = null; }',
          '  }',
          '};',
        ].join('\n');
        const blob = new Blob([script], { type: 'application/javascript' });
        const url = URL.createObjectURL(blob);
        const w = new Worker(url);
        URL.revokeObjectURL(url);
        w.onmessage = () => {
          if (!running || disposed) return;
          onTick(performance.now());
        };
        w.onerror = () => {
          if (!running || disposed) return;
          stop();
          if (disposed) return;
          running = true;
          fallbackTimer = window.setInterval(() => {
            if (running && !disposed) onTick(performance.now());
          }, intervalMs);
        };
        worker = w;
        w.postMessage({ cmd: 'start', intervalMs });
        return;
      } catch {
        // Fall through to window.setInterval
      }
    }

    fallbackTimer = window.setInterval(() => {
      if (running && !disposed) onTick(performance.now());
    }, intervalMs);
  };

  return {
    start,
    stop,
    isRunning: () => running,
    dispose,
  };
}
