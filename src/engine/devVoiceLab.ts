import type { AgentDriverEngine } from './agentDriver';
import type { FocusPoint } from './spatialFocus';
import { getAllCharacterPacks } from '../characters/registry';

export interface VoiceLabHostHooks {
  setFocusPoint?: (focus: FocusPoint | null) => void;
  getViewRevision?: () => number;
  selectCharacter?: (id: string) => void;
  getPreferredDemoCharacter?: () => string;
  isDesktopPet?: boolean;
}

type VoiceInspection = Readonly<VoiceLabHostHooks & {
  getTelemetry: () => Readonly<ReturnType<AgentDriverEngine['getPlaybackTelemetry']>>;
  getCharacter: () => string;
}>;

declare global {
  interface Window {
    __live2dVoiceHooks?: VoiceInspection;
  }
}

function preferredDemoCharacter() {
  return getAllCharacterPacks().some(pack => pack.id === 'ai-claude-work') ? 'ai-claude-work' : 'default';
}

/** Explicit loopback opt-in for Studio, browser previews and Electron development windows. */
export function attachDevVoiceLab(
  engine: AgentDriverEngine, selectedBuiltin?: () => string, hostHooks: VoiceLabHostHooks = {}
) {
  if (!import.meta.env.DEV || location.protocol !== 'http:' ||
      !['127.0.0.1', '[::1]', 'localhost'].includes(location.hostname)) return;
  const params = new URLSearchParams(location.search);
  if (params.get('voiceLab') !== '1' || ['1', 'true'].includes(params.get('obs') ?? '')) return;

  const hooks: VoiceInspection = Object.freeze({
    ...hostHooks,
    getPreferredDemoCharacter: hostHooks.getPreferredDemoCharacter ?? preferredDemoCharacter,
    getCharacter: selectedBuiltin ?? (() => 'default'),
    getTelemetry: () => Object.freeze(engine.getPlaybackTelemetry()),
    setFocusPoint: hostHooks.setFocusPoint ?? ((point: FocusPoint | null) => engine.setFocusTarget(point)),
  });
  window.__live2dVoiceHooks = hooks;
  // A fresh URL keeps private packs, share parameters and fragments in Studio.
  const previewUrl = selectedBuiltin && !hostHooks.isDesktopPet ? (() => {
    const url = new URL(location.pathname, location.origin);
    url.search = new URLSearchParams({ mode: 'pet', voiceLab: '1', character: selectedBuiltin() }).toString();
    return url.href;
  }) : undefined;
  let disposed = false;
  let close: (() => void) | undefined;
  void import('../../scripts/experiments/voice-lab.mjs').then(({ mountVoiceLab }) => {
    const mount: (driver: AgentDriverEngine, preview: typeof previewUrl, host: VoiceLabHostHooks) => () => void = mountVoiceLab;
    if (!disposed) close = mount(engine, previewUrl, hooks);
  }).catch(error => console.error('Unable to load the offline voice lab', error));
  return () => {
    disposed = true;
    if (window.__live2dVoiceHooks === hooks) delete window.__live2dVoiceHooks;
    close?.();
  };
}
