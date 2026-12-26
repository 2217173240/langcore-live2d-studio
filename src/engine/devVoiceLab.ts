import type { AgentDriverEngine } from './agentDriver';

/** Browser preview only. Do not mount in OBS, the desktop shell, or a production build. */
export function attachDevVoiceLab(engine: AgentDriverEngine, selectedBuiltin?: () => string) {
  if (!import.meta.env.DEV || window.petAPI || location.protocol !== 'http:' ||
      !['127.0.0.1', '[::1]', 'localhost'].includes(location.hostname)) return;
  const params = new URLSearchParams(location.search);
  if (params.get('voiceLab') !== '1' || ['1', 'true'].includes(params.get('obs') ?? '')) return;

  // A fresh URL keeps private packs, share parameters and fragments in Studio.
  const previewUrl = selectedBuiltin && (() => {
    const url = new URL(location.pathname, location.origin);
    url.search = new URLSearchParams({ mode: 'pet', voiceLab: '1', character: selectedBuiltin() }).toString();
    return url.href;
  });
  let disposed = false;
  let close: (() => void) | undefined;
  void import('../../scripts/experiments/voice-lab.mjs').then(({ mountVoiceLab }) => {
    if (!disposed) close = mountVoiceLab(engine, previewUrl);
  }).catch(error => console.error('Unable to load the offline voice lab', error));
  return () => {
    disposed = true;
    close?.();
  };
}
