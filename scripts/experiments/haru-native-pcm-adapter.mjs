import { pcmFormat } from './provider-audio.mjs';

// Source contract: Haru haru_mlx/haru_mlx/native.py at 91b2450779f1afdf1a877d7e3ff08c519ab50995
// (public source, unversioned app protocol).
// Unix stream, not WebSocket. PCM is float32 on the wire, mono 48 kHz;
// Haru internally runs at 24 kHz and upsamples for the native app.
export const HARU_NATIVE_CAPABILITIES = Object.freeze({
  transport: 'unix-socket-framed', mode: 'native-duplex', output: pcmFormat(48000),
  audioIdentity: 'stream', interruption: 'natural-yield', taskCancel: 'client-owned', receipts: 'none',
});
const HEADER = 5;
const SAMPLES = 6400;
const FRAME_BYTES = 8 + SAMPLES * 4;
const MAX_JSON = 512 * 1024;
const MAX_TEXT = 16 * 1024;
const LIMITS = new Map([[0x10, MAX_JSON], [0x11, FRAME_BYTES], [0x12, MAX_TEXT],
  [0x13, MAX_JSON], [0x14, MAX_JSON], [0x15, MAX_JSON]]);
const decoder = new TextDecoder('utf-8', { fatal: true });

export function createHaruNativePcmAdapter({ player, onEvidence = () => {} }) {
  if (player.sampleRate !== 48000) throw new RangeError('Expected Haru native 48 kHz player');
  let phase = 'initial';
  let gated = false;
  let expectedIndex = 0;
  let started = false;
  // Only one incomplete message is retained. A socket read may contain several
  // complete messages, or a fraction of the next header/payload.
  let header = new Uint8Array(HEADER), headerUsed = 0;
  let kind = null, body = null, bodyUsed = 0;
  const emit = (type, x = {}) => onEvidence({ provider: 'haru-native', kind: type, ...x });

  function hardCut(reason = 'user-hard-stop') {
    if (gated) return null;
    gated = true;
    body = null;
    bodyUsed = headerUsed = 0;
    const terminal = player.cancel();
    emit('local-cut', { reason, terminal });
    return terminal;
  }
  function fail(reason) {
    hardCut(reason);
    return false;
  }
  function observe() {
    const output = player.observe();
    if (!gated && started && output.terminal?.generation === 1 && output.terminal.kind === 'cut') {
      hardCut('renderer-cut');
    }
    return output;
  }
  function process(type, payload) {
    if (type === 0x11) {
      if (phase !== 'ready' || payload.byteLength !== FRAME_BYTES) return fail('unexpected-frame');
      const view = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
      const index = view.getUint32(0, true), stepMs = view.getFloat32(4, true);
      if (index !== expectedIndex || !Number.isFinite(stepMs) || stepMs < 0) return fail('invalid-frame-index-or-time');
      const samples = new Int16Array(SAMPLES);
      for (let i = 0; i < SAMPLES; i++) {
        const x = view.getFloat32(8 + i * 4, true);
        if (!Number.isFinite(x)) return fail('nonfinite-pcm');
        // Explicitly normalize float PCM to the existing signed PCM16 renderer.
        const bounded = Math.max(-1, Math.min(1, x));
        samples[i] = bounded < 0 ? Math.round(bounded * 32768) : Math.round(bounded * 32767);
      }
      if (!started) {
        if (!player.begin(1)) return fail('no-output-owner');
        started = true;
      }
      if (!player.append(1, expectedIndex, samples)) return fail('queue-rejected');
      expectedIndex++;
      emit('frame-queued', { frameIndex: index, stepMs, frames: SAMPLES });
      return true;
    }
    let value;
    try {
      value = decoder.decode(payload);
      if (type !== 0x12) value = JSON.parse(value);
    } catch { return fail('malformed-utf8-or-json'); }
    if (type === 0x12) {
      if (phase !== 'ready' || expectedIndex === 0) return fail('unexpected-text');
      emit('transcript', { speaker: 'assistant', mode: 'delta', text: value });
      return true;
    }
    if (!value || typeof value !== 'object' || Array.isArray(value)) return fail('invalid-json');
    if (type === 0x13) {
      if (phase !== 'initial') return fail('unexpected-assets');
      phase = 'configuring';
      emit('assets', { precision: value.precision, defaultLanguage: value.default_language });
      return true;
    }
    if (type === 0x15) {
      if (phase !== 'configuring' || !Number.isSafeInteger(value.seq) || value.seq < 1 || typeof value.ok !== 'boolean') return fail('unexpected-prepare-ack');
      emit('prepare-ack', { sequence: value.seq, ok: value.ok });
      return true;
    }
    if (type === 0x10) {
      if (phase !== 'configuring' || value.sample_rate !== 48000 || value.frame_samples !== SAMPLES || !Number.isFinite(value.step_ms) || value.step_ms < 0) return fail('unsupported-hello-format');
      phase = 'ready';
      emit('ready', { sampleRate: value.sample_rate, frameSamples: value.frame_samples, estimatedStepMs: value.step_ms });
      return true;
    }
    if (type === 0x14) {
      emit('provider-error', { message: typeof value.message === 'string' ? value.message : undefined });
      return fail('provider-error');
    }
    return fail('unexpected-message');
  }
  function event(bytes, metadata = {}) {
    if (gated || metadata.replayed) return false;
    if (bytes instanceof ArrayBuffer) bytes = new Uint8Array(bytes);
    if (!(bytes instanceof Uint8Array) || !bytes.byteLength) return fail('invalid-stream-read');
    let offset = 0;
    while (offset < bytes.length) {
      if (!body) {
        const n = Math.min(HEADER - headerUsed, bytes.length - offset);
        header.set(bytes.subarray(offset, offset + n), headerUsed);
        headerUsed += n;
        offset += n;
        if (headerUsed < HEADER) continue;
        kind = header[0];
        const len = new DataView(header.buffer).getUint32(1, true);
        if (!LIMITS.has(kind) || len === 0 || len > LIMITS.get(kind) || (kind === 0x11 && len !== FRAME_BYTES)) return fail('invalid-message-length-or-kind');
        body = new Uint8Array(len);
        bodyUsed = 0;
      }
      const n = Math.min(body.length - bodyUsed, bytes.length - offset);
      body.set(bytes.subarray(offset, offset + n), bodyUsed);
      bodyUsed += n;
      offset += n;
      if (bodyUsed === body.length) {
        const payload = body;
        body = null;
        bodyUsed = headerUsed = 0;
        if (!process(kind, payload)) return false;
      }
    }
    return true;
  }
  // Transport EOF has no response terminal in this protocol. Never claim a
  // server-side cancel or playout completion, even for a clean disconnect.
  function close() {
    return hardCut(headerUsed || body ? 'truncated-stream' : 'socket-closed');
  }
  return { event, hardCut, close, observe,
    get ready() { return phase === 'ready' && !gated; },
    get outputGated() { return gated; },
  };
}
