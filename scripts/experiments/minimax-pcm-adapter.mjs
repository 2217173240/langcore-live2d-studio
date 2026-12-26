import { decodePcm16LeBytes, pcmFormat } from './provider-audio.mjs';
export const MINIMAX_CAPABILITIES = Object.freeze({ transport: 'http-sse+tts-websocket', mode: 'cascade', output: pcmFormat(24000), audioIdentity: 'none', interruption: 'none', taskCancel: 'client-owned', receipts: 'none' });
export function requireMiniMaxMode(mode) {
  if (mode !== 'cascade')
    throw new Error('MiniMax native duplex is not documented');
}
// Only complete WAV files in this experiment; ASR does not accept live/raw PCM.
export function buildMiniMaxAsrForm(wav) {
  if (!(wav instanceof Uint8Array) || wav.length < 44 || wav.length > 50000000 || String.fromCharCode(...wav.subarray(0, 4)) !== 'RIFF' || String.fromCharCode(...wav.subarray(8, 12)) !== 'WAVE')
    throw new Error('Expected WAV container');
  const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
  if (view.getUint32(4, true) !== wav.length - 8)
    throw new Error('Invalid RIFF length');
  let fmt = false, data = false, byteRate;
  let i = 12;
  for (; i + 8 <= wav.length;) {
    const tag = String.fromCharCode(...wav.subarray(i, i + 4));
    const n = view.getUint32(i + 4, true), end = i + 8 + n;
    if (end > wav.length)
      throw new Error('Truncated WAV chunk');
    if (tag === 'fmt ') {
      if (fmt || n < 16 || view.getUint16(i + 8, true) !== 1 || view.getUint16(i + 10, true) !== 1 || view.getUint32(i + 12, true) !== 16000 || view.getUint16(i + 20, true) !== 2 || view.getUint16(i + 22, true) !== 16)
        throw new Error('Expected mono 16 kHz PCM16 WAV');
      byteRate = view.getUint32(i + 16, true);
      if (byteRate !== 32000)
        throw new Error('Invalid PCM byte rate');
      fmt = true;
    }
    if (tag === 'data') {
      if (!fmt || data || !byteRate || n === 0 || n % 2 || n / byteRate > 500)
        throw new Error('Invalid WAV duration');
      data = true;
    }
    i = end + (n % 2);
  }
  if (i !== wav.length || !fmt || !data)
    throw new Error('Missing WAV chunks');
  const f = new FormData();
  f.append('file', new Blob([wav], { type: 'audio/wav' }), 'utterance.wav');
  f.append('model', 'asr-1.0');
  f.append('response_format', 'json');
  f.append('stream', 'true');
  return f;
}
// Complete SSE events, preserving split UTF-8/CRLF; malformed input throws, never executes tools.
export function createMiniMaxSseDecoder(onData) {
  let buf = '', closed = false;
  const decoder = new TextDecoder('utf-8', { fatal: true });
  function drain() {
    let match;
    while ((match = /\r?\n\r?\n/.exec(buf))) {
      if (match.index > 1000000)
        throw new Error('SSE frame limit');
      const lines = buf.slice(0, match.index).split(/\r?\n/);
      buf = buf.slice(match.index + match[0].length);
      const data = lines.filter(l => l.startsWith('data:')).map(l => l.slice(5).replace(/^ /, '')).join('\n');
      if (data) {
        if (data === '[DONE]') {
          closed = true;
          if (buf.trim())
            throw new Error('data after DONE');
          onData(null);
          return;
        }
        onData(JSON.parse(data));
      }
    }
    if (buf.length > 1000000)
      throw new Error('SSE frame limit');
  }
  return {
    push(bytes) {
      if (closed)
        throw new Error('SSE already closed');
      buf += decoder.decode(bytes, { stream: true });
      drain();
    }, end() {
      if (closed)
        return;
      buf += decoder.decode();
      drain();
      if (buf.trim())
        throw new Error('truncated SSE');
      closed = true;
    }
  };
}
export function createMiniMaxAsrProjection() {
  let text = '', done = false, duration, nextIndex = 0;
  return {
    event(v) {
      if (done || typeof v?.delta !== 'string' || typeof v.finish !== 'boolean' || v.index !== nextIndex || text.length + v.delta.length > 100000 || (v.finish && (!Number.isFinite(v.duration) || v.duration < 0 || v.duration > 500)))
        return false;
      nextIndex++;
      text += v.delta;
      if (v.finish) {
        done = true;
        duration = v.duration;
      }
      return true;
    }, observe() {
      return { text, done, duration };
    }
  };
}
// One text HTTP completion, one choice. Tool call arguments only emitted after terminal finish_reason=tool_calls.
export function createMiniMaxTextProjection({ onTask = () => {
} } = {}) {
  let finished = false, id = null, text = '', reasoning = '';
  const tools = new Map();
  function event(v) {
    if (finished || typeof v?.id !== 'string' || !v.id || v.id.length > 512 || !Array.isArray(v.choices) || v.choices.length !== 1)
      return false;
    if (id && id !== v.id)
      return false;
    id = v.id;
    const c = v.choices[0];
    if (c.index !== 0)
      return false;
    const d = c.delta ?? {};
    if (typeof d.content === 'string')
      text += d.content;
    if (typeof d.reasoning_content === 'string')
      reasoning += d.reasoning_content;
    if (text.length > 100000 || reasoning.length > 200000) {
      finished = true;
      return false;
    }
    if (d.tool_calls !== undefined && !Array.isArray(d.tool_calls)) {
      finished = true;
      return false;
    }
    for (const call of d.tool_calls ?? []) {
      if (!Number.isSafeInteger(call.index) || call.index < 0 || call.index >= 32) {
        finished = true;
        return false;
      }
      const t = tools.get(call.index) ?? { arguments: '' };
      if (call.id && (typeof call.id !== 'string' || call.id.length > 512 || (t.id && t.id !== call.id))) {
        finished = true;
        return false;
      }
      if (call.id)
        t.id = call.id;
      if (typeof call.function?.name === 'string')
        t.name = (t.name ?? '') + call.function.name;
      if (typeof call.function?.arguments === 'string')
        t.arguments += call.function.arguments;
      if (t.arguments.length > 100000 || (t.name?.length ?? 0) > 512) {
        finished = true;
        return false;
      }
      tools.set(call.index, t);
    }
    if (c.finish_reason) {
      finished = true;
      if (c.finish_reason === 'tool_calls') {
        const all = [];
        const ids = new Set();
        for (const t of tools.values()) {
          try {
            const args = JSON.parse(t.arguments);
            if (!t.id || !t.name || ids.has(t.id) || !args || Array.isArray(args) || typeof args !== 'object')
              return false;
            ids.add(t.id);
            all.push({ ...t, args });
          }
          catch {
            return false;
          }
        }
        for (const t of all)
          onTask({ provider: 'minimax', kind: 'tool-proposal', completionId: id, taskId: t.id, name: t.name, args: t.args });
      }
    }
    return true;
  }
  return { event, observe: () => ({ id, text, reasoning, finished }) };
}
// One physical TTS socket; PCM signed width/endianness not explicit in vendor schema.
// A trusted transport owner must establish format separately; never infer from the hex alone.
export function createMiniMaxPcmAdapter({ player, onEvidence = () => {
}, pcm16leVerified = false }) {
  if (player.sampleRate !== 24000)
    throw new RangeError('Expected 24 kHz player');
  let phase = 'initial', gen = 0, seq = 0, gated = false, sealed = false;
  const emit = (kind, x = {}) => onEvidence({ provider: 'minimax', kind, ...x });
  function hardCut(reason = 'user-hard-stop') {
    gated = true;
    const terminal = player.cancel();
    emit('local-cut', { reason, terminal });
    return terminal;
  }
  function fail(reason) {
    hardCut(reason);
    return false;
  }
  function event(v, metadata = {}) {
    if (gated || metadata.replayed || typeof v?.event !== 'string')
      return false;
    if (v.event === 'task_failed' || (v.base_resp?.status_code !== undefined && v.base_resp.status_code !== 0))
      return fail('provider-error');
    if (v.event === 'connected_success' && phase === 'initial') {
      phase = 'connected';
      return true;
    }
    if (v.event === 'task_started' && phase === 'connected') {
      if (!pcm16leVerified)
        return fail('pcm-format-unverified');
      phase = 'ready';
      return true;
    }
    if (v.event !== 'task_continued' || phase !== 'ready' || sealed)
      return false;
    const x = v.extra_info;
    if (x && (x.audio_sample_rate !== undefined && x.audio_sample_rate !== 24000 || x.audio_format !== undefined && x.audio_format !== 'pcm' || x.audio_channel !== undefined && x.audio_channel !== 1))
      return fail('format-mismatch');
    const hex = v.data?.audio;
    if (hex !== undefined && hex !== '') {
      if (typeof hex !== 'string' || hex.length > 24000 || hex.length % 4 || !/^[a-f\d]+$/i.test(hex))
        return fail('malformed-hex');
      const bytes = Uint8Array.from(hex.match(/../g), s => parseInt(s, 16));
      const samples = decodePcm16LeBytes(bytes);
      if (!samples)
        return fail('invalid-pcm');
      if (!gen) {
        gen = 1;
        if (!player.begin(gen))
          return fail('no-output-owner');
      }
      if (!player.append(gen, seq++, samples))
        return fail('queue-rejected');
    }
    // is_final means the current synthesis is complete, not playback. One utterance/socket here.
    if (v.is_final === true) {
      if (gen && !player.end(gen))
        return fail('end-rejected');
      sealed = true;
      emit('server-audio-done');
    }
    return true;
  }
  return {
    event, hardCut, observe: () => player.observe(), get ready() {
      return phase === 'ready';
    }, get outputGated() {
      return gated;
    }
  };
}
