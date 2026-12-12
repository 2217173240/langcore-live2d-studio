import {
  MAX_OBS_ACCESSORY_DATA_URL_BYTES,
  OBS_FRAME_BACKLOG_BYTES,
  OBS_FRAME_HEARTBEAT_MS,
  OBS_STATUS_PATH,
  OBS_WS_PATH,
  encodeParamValues,
  isObsView,
  paramsArrayChanged,
  type ObsBridgeMessage,
  type ObsBridgeRole,
  type ObsBridgeStatus,
  type ObsLiveFrame,
  type ObsStageSnapshot,
  type ObsFramingView,
  type ObsViewUpdate,
} from '../types/obsBridge.ts';
import type { ParamValues } from '../types/live2d.ts';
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

export class ObsBridgeSocket {
  private readonly role: ObsBridgeRole;
  private readonly onMessage: (msg: ObsBridgeMessage) => void;
  private readonly onConnectionChange?: (connected: boolean) => void;
  private ws: WebSocket | null = null;
  private disposed = false;
  private reconnectTimer: number | null = null;
  private retryDelayMs = 600;
  private latestPendingState: ObsStageSnapshot | null = null;
  private viewPatch = false;
  private owner: string | null = null;
  private viewTimer?: number;
  private latestView?: ObsViewUpdate;
  private readonly frames = Array.from({ length: 2 }, () => ({ params: [] as number[], control: [] as number[] }));
  private pending = 0;
  private lastPoseAt = -Infinity;
  private lastFlags = 0;

  constructor(
    role: ObsBridgeRole,
    onMessage: (msg: ObsBridgeMessage) => void,
    onConnectionChange?: (connected: boolean) => void
  ) {
    this.role = role;
    this.onMessage = onMessage;
    this.onConnectionChange = onConnectionChange;
    this.connect();
  }

  private getWsUrl(): string {
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    return `${proto}//${window.location.host}${OBS_WS_PATH}?role=${this.role}&view=1`;
  }

  private connect(): void {
    if (this.disposed) return;
    try {
      const ws = new WebSocket(this.getWsUrl());
      this.ws = ws;

      ws.addEventListener('open', () => {
        if (this.disposed || this.ws !== ws) return;
        this.retryDelayMs = 600;
        this.lastPoseAt = -Infinity;
        this.onConnectionChange?.(true);
        if (this.latestPendingState) {
          const pending = this.latestPendingState;
          this.latestPendingState = null;
          this.sendState(pending);
        }
      });

      ws.addEventListener('message', (event) => {
        if (this.disposed || this.ws !== ws) return;
        let parsed: ObsBridgeMessage;
        try {
          parsed = JSON.parse(event.data);
        } catch {
          return;
        }
        if (!parsed || typeof parsed.type !== 'string') return;
        // A newly attached source or promoted Studio needs a full frame immediately.
        if (parsed.type === 'obs:status') {
          if (!parsed.status || typeof parsed.status !== 'object') return;
          this.lastPoseAt = -Infinity;
          this.viewPatch = parsed.status.viewPatch === true && parsed.status.isPrimary === true;
          if (!this.viewPatch) this.resetView();
        }
        if (parsed.type === 'view:sync' && (typeof parsed.characterId !== 'string' || !isObsView(parsed.view))) return;
        this.onMessage(parsed);
      });

      ws.addEventListener('close', () => {
        if (this.ws !== ws) return;
        this.ws = null;
        this.viewPatch = false;
        this.resetView();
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
      this.scheduleReconnect();
    }
  }

  private scheduleReconnect(): void {
    if (this.disposed || this.reconnectTimer !== null) return;
    const delay = this.retryDelayMs;
    this.retryDelayMs = Math.min(5000, Math.round(this.retryDelayMs * 1.6));
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, delay);
  }

  public isOpen(): boolean {
    return this.ws !== null && this.ws.readyState === WebSocket.OPEN;
  }

  public sendState(state: ObsStageSnapshot): void {
    if (this.disposed) return;
    this.resetView();
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      try {
        this.ws.send(JSON.stringify({ type: 'state:sync', state }));
        this.latestPendingState = null;
        this.owner = state.characterId;
      } catch {
        this.latestPendingState = state;
      }
      return;
    }
    this.latestPendingState = state;
  }

  private resetView(): void {
    window.clearTimeout(this.viewTimer);
    this.viewTimer = undefined;
    this.latestView = undefined;
    this.owner = null;
  }

  /** False means the caller must publish a full snapshot (old bridge or new owner). */
  public sendView(characterId: string, { zoom, panX, panY }: ObsFramingView): boolean {
    if (!this.viewPatch || !this.isOpen() || this.owner !== characterId) return false;
    this.latestView = { type: 'view:sync', characterId, view: { zoom, panX, panY } };
    if (this.viewTimer === undefined) this.flushView();
    return true;
  }

  private flushView(): void {
    this.viewTimer = undefined;
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN || !this.latestView) return;
    if (ws.bufferedAmount > OBS_FRAME_BACKLOG_BYTES) {
      this.viewTimer = window.setTimeout(() => this.flushView(), 33);
      return;
    }
    try {
      ws.send(JSON.stringify(this.latestView));
      this.latestView = undefined;
    } catch {
      // A reconnected Studio publishes a fresh snapshot.
      ws.close();
    }
  }

  /** Keep the previous delivered pose intact while preparing the next one. */
  public sendPose(
    now: number,
    params: ParamValues,
    control?: ParamValues,
    allowAutoBlink?: boolean,
    lookAtCursor?: boolean
  ): void {
    if (!this.ws || this.ws.bufferedAmount > OBS_FRAME_BACKLOG_BYTES) return;
    const next = this.frames[this.pending];
    const prev = this.frames[1 - this.pending];
    encodeParamValues(params, next.params);
    if (control) encodeParamValues(control, next.control);
    else next.control.length = 0;
    const flags = control ? (allowAutoBlink !== false ? 1 : 0) | (lookAtCursor ? 2 : 0) : 0;
    if (now >= this.lastPoseAt && now - this.lastPoseAt < OBS_FRAME_HEARTBEAT_MS &&
        flags === this.lastFlags && !paramsArrayChanged(prev.params, next.params) &&
        !paramsArrayChanged(prev.control, next.control)) return;
    if (this.sendFrame({
      params: next.params,
      control: control ? next.control : undefined,
      allowAutoBlink: control ? allowAutoBlink : undefined,
      lookAtCursor: control ? lookAtCursor : undefined,
      ts: Date.now(),
    })) {
      this.pending = 1 - this.pending;
      this.lastPoseAt = now;
      this.lastFlags = flags;
    }
  }

  public sendFrame(frame: ObsLiveFrame): boolean {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN || this.ws.bufferedAmount > OBS_FRAME_BACKLOG_BYTES) return false;
    try {
      this.ws.send(JSON.stringify({ type: 'frame:params', frame }));
      return true;
    } catch {
      return false;
    }
  }

  public dispose(): void {
    this.disposed = true;
    this.resetView();
    this.latestPendingState = null;
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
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

// A separate CEF process cannot read the Studio's blob URLs. Share each
// conversion, including in-flight requests from overlapping placement updates.
function accessoryCache(pattern: RegExp, receiving: boolean) {
  const entries = new Map<string, Promise<string | null>>();

  async function convert(src: string): Promise<string | null> {
    try {
      const res = await fetch(src);
      if (!res.ok) return null;
      const blob = await res.blob();
      if (receiving) return URL.createObjectURL(blob);
      if (blob.size > MAX_OBS_ACCESSORY_DATA_URL_BYTES) return null;
      return new Promise((resolve) => {
        const reader = new FileReader();
        reader.onloadend = () => resolve(typeof reader.result === 'string' ? reader.result : null);
        reader.readAsDataURL(blob);
      });
    } catch (error) {
      // Local drafts can disappear while the publisher is changing accessories.
      if (error instanceof TypeError || error instanceof DOMException) return null;
      throw error;
    }
  }

  function prune(active?: Set<string>) {
    for (const [src, pending] of entries) {
      if (active?.has(src)) continue;
      entries.delete(src);
      if (receiving) void pending.then((url) => { if (url) URL.revokeObjectURL(url); });
    }
  }

  async function sync(items: readonly WornAccessory[]): Promise<WornAccessory[]> {
    // Prune before awaiting. An older snapshot must never revoke a newer one's URLs.
    if (entries.size) prune(new Set(items.map((item) => item.src)));
    const resolved = await Promise.all(items.map(async (item) => {
      if (!pattern.test(item.src)) return item;
      let pending = entries.get(item.src);
      if (!pending) {
        pending = convert(item.src);
        entries.set(item.src, pending);
      }
      const src = await pending;
      return src ? { ...item, src } : null;
    }));
    return resolved.filter((item) => item !== null);
  }

  return { sync, clear: () => prune() };
}

export const { sync: prepareAccessoriesForObsSync, clear: clearObsSentAccessoryCache } =
  accessoryCache(/^blob:/, false);
export const { sync: restoreAccessoriesFromObsSync, clear: clearObsReceivedAccessoryCache } =
  accessoryCache(/^data:image\/(png|webp|jpeg|gif);base64,/i, true);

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
  // A 60 Hz producer and a 60 Hz compositor can fall on the same side of a tick.
  // Generate 90 control updates only while a hidden primary has a viewer. No canvas draws.
  intervalMs = 1000 / 90
): BackgroundTicker {
  let worker: Worker | null = null;
  let fallbackTimer: number | null = null;
  const isRunning = () => worker !== null || fallbackTimer !== null;

  const stop = () => {
    worker?.terminate();
    worker = null;
    if (fallbackTimer !== null) window.clearInterval(fallbackTimer);
    fallbackTimer = null;
  };

  const fallback = () => {
    stop();
    fallbackTimer = window.setInterval(() => onTick(performance.now()), intervalMs);
  };

  const start = () => {
    if (isRunning() || typeof window === 'undefined') return;
    // Schedule from a fixed deadline. A busy Studio can only have one tick in flight.
    const script = `
      let next = 0;
      self.onmessage = ({ data: period }) => {
        const now = performance.now();
        next += period;
        if (next <= now) next = now + period;
        setTimeout(() => self.postMessage(0), Math.max(period / 2, Math.round(next - now)));
      };
    `;
    let url: string | undefined;
    try {
      url = URL.createObjectURL(new Blob([script], { type: 'application/javascript' }));
      const w = new Worker(url);
      worker = w;
      w.onmessage = () => {
        if (worker !== w) return;
        w.postMessage(intervalMs);
        onTick(performance.now());
      };
      w.onerror = () => {
        if (worker === w) fallback();
      };
      w.postMessage(intervalMs);
    } catch {
      fallback();
    } finally {
      if (url) URL.revokeObjectURL(url);
    }
  };

  return { start, stop, isRunning, dispose: stop };
}
