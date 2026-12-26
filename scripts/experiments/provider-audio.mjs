/**
 * Shared experimental boundary: normalized media only, not provider turns or
 * transport lifecycle. The renderer consumes generated local generations.
 * Provider identifiers must retain their original semantics.
 */
export const PCM_OUTPUT = Object.freeze({ mime: 'audio/pcm;rate=24000', rate: 24000, channels: 1, encoding: 'pcm16le' });

export const PROVIDER_AUDIO_CAPABILITIES = Object.freeze({
  gcp: Object.freeze({
    transport: 'gateway-websocket', output: PCM_OUTPUT, audioIdentity: 'response',
    interruption: 'explicit-clear', taskCancel: 'client-owned',
  }),
  geminiDuplex1: Object.freeze({
    transport: 'live-interactions-websocket', output: PCM_OUTPUT, audioIdentity: 'stream',
    interruption: 'natural-yield', taskCancel: 'client-owned',
  }),
});

// Shared encoding validation. Caller checks documented provider format first.
// Renderer still owns chunk size, scheduling bounds, ownership and generation.
export function decodePcm16Le(data) {
  if (typeof data !== 'string' || !data.length || data.length > 16000) return null;
  try {
    const bytes = atob(data);
    if (!bytes.length || bytes.length % 2) return null;
    const out = new Int16Array(bytes.length / 2);
    for (let i = 0; i < out.length; i++) {
      out[i] = bytes.charCodeAt(i * 2) | bytes.charCodeAt(i * 2 + 1) << 8;
    }
    return out;
  } catch { return null; }
}
