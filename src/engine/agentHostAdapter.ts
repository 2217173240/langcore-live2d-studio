import type { AgentClientCapabilities } from '../types/agentDriver.ts';

export type RigReady = 'loading' | 'installed' | 'drawn' | 'unavailable';

export interface AppearancePatch {
  expression?: string;
  props?: Record<string, boolean>;
}

export interface AgentAppearance {
  persistent: AppearancePatch;
  clip: AppearancePatch | null;
}

export interface AgentHostOptions<Canvas> {
  /** Start a host load. Report the actual installation or failure with the supplied revision. */
  requestCharacter: (id: string, revision: number, signal: AbortSignal) => void;
  /** Check renderer/context availability and read the current recording frame. */
  readCanvas: () => Canvas | null;
  readCapabilities: () => AgentClientCapabilities;
  /** Explicit allowlist at the window boundary. Unclassified packs stay local. */
  canExposeCharacter?: (id: string) => boolean;
  onCapabilitiesChanged?: (capabilities: AgentClientCapabilities) => void;
  onAppearanceChanged?: (appearance: AgentAppearance) => void;
}

interface Rig {
  id: string;
  persistent: AppearancePatch;
  drawn: boolean;
}

interface Selection {
  rig: Rig;
  load: AbortController;
  persistent: boolean;
  waiter?: { ready: Promise<boolean>; finish: (installed: boolean) => void };
}

interface Clip {
  signal: AbortSignal;
  look: AppearancePatch;
  detach: () => void;
}

function mergeAppearance(base: AppearancePatch, patch: AppearancePatch): AppearancePatch {
  const next = { ...base };
  if (patch.expression !== undefined) next.expression = patch.expression;
  if (patch.props) next.props = { ...base.props, ...patch.props };
  return next;
}

/**
 * Host-local selection coordinator. React owns loading, rendering and canvas checks.
 * The driver submits appearance synchronously after prepareCharacter, before awaiting
 * installation. State can claim an in-flight clip selection and survive interruption.
 */
export class AgentHostAdapter<Canvas = HTMLCanvasElement> {
  private readonly host: AgentHostOptions<Canvas>;
  private revision = 0;
  private installed: Rig | null = null;
  private pending: Selection | null = null;
  private clip: Clip | null = null;
  private lastCapabilities?: string;

  constructor(host: AgentHostOptions<Canvas>) {
    this.host = host;
  }

  get rigRevision(): number { return this.revision; }

  get ready(): RigReady {
    if (this.pending) return 'loading';
    if (!this.installed) return 'unavailable';
    return this.installed.drawn ? 'drawn' : 'installed';
  }

  get appearance(): AgentAppearance {
    const rig = this.pending?.rig ?? this.installed;
    return {
      persistent: mergeAppearance({}, rig?.persistent ?? {}),
      clip: this.clip ? mergeAppearance({}, this.clip.look) : null,
    };
  }

  private publishAppearance() {
    if (!this.pending) this.host.onAppearanceChanged?.(this.appearance);
  }

  private clearClip() {
    this.clip?.detach();
    this.clip = null;
    if (this.pending) {
      this.pending.waiter?.finish(false);
      this.pending.waiter = undefined;
    }
  }

  private cancelSelection() {
    this.clearClip();
    const pending = this.pending;
    this.pending = null;
    if (pending) {
      // Rollback must invalidate the abandoned selection's patches and draw callbacks.
      this.revision++;
      pending.load.abort();
    }
  }

  /** Also called on normal clip completion, when the driver did not abort its signal. */
  releaseClip(signal: AbortSignal): void {
    if (this.clip?.signal !== signal) return;
    if (this.pending && !this.pending.persistent) {
      this.cancelSelection();
    } else {
      this.clearClip();
    }
    this.publishAppearance();
  }

  prepareCharacter = (id?: string, signal?: AbortSignal): boolean | Promise<boolean> => {
    const target = id ?? this.pending?.rig.id ?? this.installed?.id;
    if (!target || signal?.aborted) return false;
    if ((this.pending?.rig ?? this.installed)?.id !== target) this.cancelSelection();
    if (signal && this.clip?.signal !== signal) {
      this.clearClip();
      const abort = () => this.releaseClip(signal);
      signal.addEventListener('abort', abort, { once: true });
      this.clip = { signal, look: {}, detach: () => signal.removeEventListener('abort', abort) };
    }
    if (this.installed?.id === target) {
      this.publishAppearance();
      return true;
    }

    const start = !this.pending;
    const request: Selection = this.pending ??= {
      rig: { id: target, persistent: {}, drawn: false },
      load: new AbortController(),
      persistent: false,
    };
    // A state command acknowledges selection immediately. A clip waits for installation.
    let ready: boolean | Promise<boolean> = true;
    if (signal) {
      if (!request.waiter) {
        let finish!: (installed: boolean) => void;
        const promise = new Promise<boolean>(resolve => { finish = resolve; });
        request.waiter = { ready: promise, finish };
      }
      ready = request.waiter.ready;
    } else {
      request.persistent = true;
    }
    if (start) {
      this.revision++;
      try {
        this.host.requestCharacter(target, this.revision, request.load.signal);
      } catch (error) {
        if (this.pending === request) this.cancelSelection();
        throw error;
      }
    }
    return ready;
  };

  markInstalled(revision: number): boolean {
    if (revision !== this.revision || !this.pending) return false;
    const request = this.pending;
    this.installed = request.rig;
    this.pending = null;
    request.waiter?.finish(true);
    this.publishAppearance();
    this.notifyCapabilitiesChanged();
    return true;
  }

  markDrawn(revision: number): boolean {
    if (revision !== this.revision || this.pending || !this.installed) return false;
    this.installed.drawn = true;
    return true;
  }

  markUnavailable(revision: number): boolean {
    if (revision !== this.revision) return false;
    this.cancelSelection();
    this.installed = null;
    this.notifyCapabilitiesChanged();
    return true;
  }

  patchAppearance(revision: number, patch: AppearancePatch, signal?: AbortSignal): boolean {
    const rig = this.pending?.rig ?? this.installed;
    if (!rig || revision !== this.revision) return false;
    if (signal) {
      if (signal.aborted || this.clip?.signal !== signal) return false;
      this.clip.look = mergeAppearance(this.clip.look, patch);
    } else {
      rig.persistent = mergeAppearance(rig.persistent, patch);
      if (this.pending) this.pending.persistent = true;
    }
    this.publishAppearance();
    return true;
  }

  onExpression = (expression: string, clip?: AbortSignal) => {
    this.patchAppearance(this.revision, { expression }, clip);
  };

  onProps = (props: Record<string, boolean>, clip?: AbortSignal) => {
    this.patchAppearance(this.revision, { props }, clip);
  };

  getCanvas = (id?: string): Canvas | null | undefined => {
    const rig = this.pending?.rig ?? this.installed;
    if (!rig || (id !== undefined && id !== rig.id)) return null;
    if (this.pending || !rig.drawn) return undefined;
    return this.host.readCanvas();
  };

  getCapabilities = (): AgentClientCapabilities => {
    const caps = this.host.readCapabilities();
    const allowed = (id: string) => this.host.canExposeCharacter?.(id) === true;
    const visible = this.installed?.id === caps.characterId && allowed(caps.characterId);
    return {
      role: caps.role,
      characterId: visible ? caps.characterId : '',
      availableCharacters: caps.availableCharacters.filter(allowed),
      expressions: visible ? [...caps.expressions] : [],
      props: visible ? caps.props.map(({ id, label, labelZh, visible }) => ({ id, label, labelZh, visible })) : [],
      canRecord: visible && caps.canRecord,
      supportsPlaybackId: caps.supportsPlaybackId,
      paused: caps.paused,
    };
  };

  notifyCapabilitiesChanged(): boolean {
    const caps = this.getCapabilities();
    const key = JSON.stringify(caps);
    if (key === this.lastCapabilities) return false;
    this.lastCapabilities = key;
    this.host.onCapabilitiesChanged?.(caps);
    return true;
  }
}
