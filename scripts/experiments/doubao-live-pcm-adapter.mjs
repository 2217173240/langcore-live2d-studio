// Doubao-Seed-Realtime-1.0 native audio/video model, direct JSON WS protocol.
// https://docs.volcengine.com/docs/doubao-voice/seedrealtime?lang=zh
// This codec is offline-only. Its provider output burst state is not a claim
// that the microphone stops or that backend tasks are independently delegated.
import { pcmFormat, decodePcm16Le } from './provider-audio.mjs';

export const DOUBAO_LIVE_CAPABILITIES = Object.freeze({
  transport: 'doubao-seed-realtime-websocket', mode: 'native-duplex',
  input: pcmFormat(16000), output: pcmFormat(24000), audioIdentity: 'none',
  interruption: 'explicit-clear', taskCancel: 'client-owned', receipts: 'none',
});

// 'pcm' is input PCM16 but OUTPUT PCM32. The explicit pcm_s16le enum matters.
export function doubaoLiveStart({ voice, instructions } = {}) {
  if (typeof voice !== 'string' || !voice) throw new TypeError('Explicit supported voice required');
  return { type: 'session.create', session: { model: '1.3.0.0',
    ...(instructions === undefined ? {} : { instructions }),
    audio: { input: { format: { type: 'pcm', rate: 16000 } },
      output: { format: { type: 'pcm_s16le', rate: 24000 }, voice } } } };
}
export function doubaoLiveCancel() { return { type: 'response.cancel' }; }
export function doubaoLiveToolResults(results) {
  if (!Array.isArray(results) || !results.length ||
      results.some(x => !x || typeof x.callId !== 'string' || !x.callId || typeof x.output !== 'string') ||
      new Set(results.map(x=>x.callId)).size !== results.length) throw new TypeError('Unique completed results required');
  return { type: 'conversation.item.create', items: results.map(x => ({
    call_id: x.callId, role: 'tool', content: [{ type: 'input_text', text: x.output }],
  })) };
}

export function createDoubaoLivePcmAdapter({ player, onTask = () => {}, onEvidence = () => {} }) {
  if (player.sampleRate !== 24000) throw new RangeError('Expected 24kHz PCM16 player');
  const id = v => typeof v === 'string' && v.length > 0 && v.length <= 512;
  let state = 'initial', sessionId = null, generation = 0, burst = null, blocked = false;
  const seen = new Set(), calls = new Set();
  const emit = (kind, details = {}) => onEvidence({ kind, provider: 'doubao-seed-realtime', sessionId, ...details });

  // The WS contract documents ordered response.created/canceled/done state,
  // not a provider audio response_id. A local stop stays blocked until an
  // explicit provider boundary. No inferred epoch from ASR or arrival time.
  function hardCut(reason = 'user-hard-stop') {
    blocked = state === 'speaking' || blocked;
    const terminal = player.cancel();
    burst = null;
    emit('local-cut', { reason, terminal });
    return terminal;
  }
  function stop(reason) {
    state = 'closed'; blocked = true; hardCut(reason); return false;
  }
  function observe() {
    const out = player.observe();
    if (!burst) return out;
    if (out.terminal?.generation === burst.gen && out.terminal.kind === 'cut') hardCut('renderer-cut');
    else if (burst.gen && !burst.started && out.activeGeneration === burst.gen && out.rms > 0.05) {
      burst.started = true; emit('digital-start', { generation: burst.gen, output: out });
    }
    if (burst && burst.sealed && out.activeGeneration === null && out.terminal?.generation === burst.gen &&
        out.terminal.kind === 'drained') {
      emit('digital-drain', { generation: burst.gen, output: out }); burst = null;
    }
    return out;
  }
  function event(v, metadata = {}) {
    if (!v || typeof v.type !== 'string' || state === 'closed' || metadata.replayed) return false;
    if (v.event_id !== undefined) {
      if (!id(v.event_id) || seen.has(v.event_id)) return false;
      if (seen.size >= 4096) return stop('event-limit');
      seen.add(v.event_id);
    }
    if (v.type === 'session.created') {
      if (state !== 'initial' || !id(v.session?.id)) return false;
      sessionId = v.session.id; state = 'listening'; emit('ready'); return true;
    }
    if (v.type === 'error') { emit('provider-error', { error: v.error }); return true; }
    if (state === 'initial') return false;
    if (v.type === 'session.closed') {
      state = 'closed'; hardCut('session-closed'); emit('server-terminal'); return true;
    }
    // Model can keep receiving microphone samples even during speaking. The
    // official guide explicitly forbids ASR events from driving the player.
    if (v.type.startsWith('conversation.item.input_audio_transcription.')) {
      emit('transcript-event', { type: v.type, delta: v.delta, transcript: v.transcript }); return true;
    }
    if (v.type === 'response.function_call_arguments.done') {
      // Provider docs require the entire returned batch before final speech
      // can continue. Project it, but never execute tools in a media codec.
      if (!Array.isArray(v.items) || !v.items.length || v.items.length > 64 ||
          v.items.some(x => !x || !id(x.call_id) || !id(x.name) || typeof x.arguments !== 'string' || calls.has(x.call_id)) ||
          new Set(v.items.map(x=>x.call_id)).size !== v.items.length || calls.size + v.items.length > 512) return false;
      for (const item of v.items) calls.add(item.call_id);
      onTask({ kind: 'function-call-batch', provider: 'doubao-seed-realtime', sessionId, eventId: v.event_id,
        calls: v.items.map(x=>({ callId: x.call_id, name: x.name, arguments: x.arguments })) });
      return true;
    }
    if (v.type === 'response.canceled') {
      // Server-detected genuine interruption / cancel acknowledged: clear NOW.
      hardCut('provider-canceled'); state = 'listening'; blocked = false;
      emit('provider-boundary', { type: v.type }); return true;
    }
    if (v.type === 'response.created') {
      observe();
      // No assumed remote response identity; reject overlap and missing cancel
      // boundary rather than letting a newly arrived anonymous block resurrect old audio.
      if (state !== 'listening' || blocked) return false;
      if (burst) return stop('overlapping-undrained-burst');
      state = 'speaking';
      burst = { gen: null, seq: 0, sealed: false, started: false };
      return true;
    }
    if (v.type === 'response.done') {
      if (state !== 'speaking') return false;
      state = 'listening'; blocked = false;
      if (burst) {
        if (!burst.gen) burst = null;
        else if (!burst.sealed) { hardCut('missing-audio-done'); return false; }
      }
      emit('provider-boundary', { type: v.type }); observe(); return true;
    }
    if (state !== 'speaking' || blocked || !burst || burst.sealed) return false;
    if (v.type === 'response.output_audio.started') return true;
    if (v.type === 'response.output_audio.delta') {
      const samples = decodePcm16Le(v.delta);
      if (!samples) { hardCut('malformed-pcm'); return false; }
      if (!burst.gen) {
        burst.gen = ++generation;
        if (!player.begin(generation)) { hardCut('no-playback-owner'); return false; }
      }
      if (!player.append(burst.gen, burst.seq, samples)) { hardCut('pcm-rejected'); return false; }
      burst.seq++; return true;
    }
    if (v.type === 'response.output_audio.done') {
      burst.sealed = true;
      if (burst.gen && !player.end(burst.gen)) { hardCut('pcm-rejected'); return false; }
      return true;
    }
    return false;
  }
  return { event, hardCut, observe, get state() { return state; },
    get ready() { return state === 'listening' || state === 'speaking'; },
    get sessionId() { return sessionId; }, get outputGated() { return blocked; } };
}
