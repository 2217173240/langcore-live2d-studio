/**
 * Shared experimental boundary: normalized media only, not provider turns or
 * transport lifecycle. The renderer consumes generated local generations.
 * Provider identifiers must retain their original semantics.
 */
export function pcmFormat(rate) {
  if (![16000, 24000, 48000].includes(rate)) throw new RangeError('Unsupported experimental PCM rate');
  return Object.freeze({ mime: 'audio/pcm;rate=' + rate, rate, channels: 1, encoding: 'pcm16le' });
}
export const PCM_OUTPUT = pcmFormat(24000);

export const PROVIDER_AUDIO_CAPABILITIES = Object.freeze({
  gcp: Object.freeze({
    transport: 'gateway-websocket', mode: 'gateway-mediates-model', receipts: 'optional', output: PCM_OUTPUT, audioIdentity: 'response',
    interruption: 'explicit-clear', taskCancel: 'client-owned',
  }),
  geminiDuplex1: Object.freeze({
    transport: 'live-interactions-websocket', mode: 'native-duplex', receipts: 'none', output: PCM_OUTPUT, audioIdentity: 'stream',
    interruption: 'natural-yield', taskCancel: 'client-owned',
  }),
});

// Shared encoding validation. Caller checks documented provider format first.
// Renderer still owns chunk size, scheduling bounds, ownership and generation.
// Native providers can deliver raw binary rather than base64. A quarter-second
// at 48 kHz is the largest accepted single decoded block.
export function decodePcm16LeBytes(bytes) {
  if (!(bytes instanceof Uint8Array) || !bytes.length || bytes.length % 2 || bytes.length > 24000)
    return null;
  const out = new Int16Array(bytes.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = bytes[i * 2] | bytes[i * 2 + 1] << 8;
  return out;
}

export function decodePcm16Le(data) {
  if (typeof data !== 'string' || !data.length || data.length > 16000) return null;
  try {
    const bytes = atob(data);
    return decodePcm16LeBytes(Uint8Array.from(bytes, c => c.charCodeAt(0)));
  } catch { return null; }
}

// 新帧接口按调用方的报文预算校验，保留旧解码接口的独立上限。
export function decodeAudioFrame({ encoding, rate, channels, bytes, maxBytes = 96000 }) {
  if (bytes instanceof ArrayBuffer) bytes = new Uint8Array(bytes);
  const width = encoding === 's16le' ? 2 : encoding === 'f32le' ? 4 : 0;
  if (!width || channels !== 1 || ![16000, 24000, 48000].includes(rate)
    || !Number.isSafeInteger(maxBytes) || !(bytes instanceof Uint8Array)
    || !bytes.length || bytes.length > maxBytes || bytes.length % width) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const out = width === 2 ? new Int16Array(bytes.length / 2) : new Float32Array(bytes.length / 4);
  for (let i = 0; i < out.length; i++) {
    out[i] = width === 2 ? view.getInt16(i * width, true) : view.getFloat32(i * width, true);
    if (!Number.isFinite(out[i])) return null;
  }
  return out;
}

// 每个分片独占可转移的缓冲区，所有分片仍属于同一个上游 chunk。
export function slicePcm16Chunk(bytes, maxChunkBytes = 24000) {
  if (bytes instanceof ArrayBuffer) bytes = new Uint8Array(bytes);
  if (!(bytes instanceof Uint8Array) || !bytes.length || bytes.length % 2
    || !Number.isSafeInteger(maxChunkBytes) || maxChunkBytes < 2) return null;
  const size = maxChunkBytes - maxChunkBytes % 2;
  const parts = [];
  for (let i = 0; i < bytes.length; i += size) parts.push(new Uint8Array(bytes.subarray(i, i + size)));
  return parts;
}
