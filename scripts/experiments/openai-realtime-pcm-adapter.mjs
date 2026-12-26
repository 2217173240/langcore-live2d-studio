// Realtime GA is a turn/response protocol, not GPT-Live continuous duplex.
// https://developers.openai.com/api/docs/guides/realtime-conversations
// https://developers.openai.com/api/reference/resources/realtime/client-events
// https://developers.openai.com/api/reference/resources/realtime/server-events
import { pcmFormat, decodePcm16Le } from './provider-audio.mjs';
export const OPENAI_REALTIME_CAPABILITIES = Object.freeze({
  transport: 'openai-realtime-ga-websocket', mode: 'realtime-turn',
  output: pcmFormat(24000), input: pcmFormat(24000), audioIdentity: 'response',
  interruption: 'explicit-clear', taskCancel: 'client-owned', receipts: 'none',
});
export function openAiRealtimeConfig() {
  return { type: 'session.update', session: { type: 'realtime', output_modalities: ['audio'],
    audio: { input: { format: { type: 'audio/pcm', rate: 24000 }, turn_detection: null },
      output: { format: { type: 'audio/pcm', rate: 24000 } } } } };
}
// Truncate requires the actual played amount supplied by caller. Never infer from
// received/queued bytes. A WS cancellation alone does not remove unplayed transcript.
export function openAiRealtimeInterrupt({ responseId, itemId, contentIndex, audioEndMs }) {
  if (typeof responseId !== 'string' || !responseId) throw new TypeError('responseId required');
  const commands = [{ type: 'response.cancel', response_id: responseId }];
  if (itemId === undefined) return commands;
  if (typeof itemId !== 'string' || !itemId || !Number.isSafeInteger(contentIndex) || contentIndex < 0 ||
      !Number.isSafeInteger(audioEndMs) || audioEndMs < 0) throw new TypeError('Verified playback offset required');
  commands.push({ type: 'conversation.item.truncate', item_id: itemId, content_index: contentIndex, audio_end_ms: audioEndMs });
  return commands;
}

export function createOpenAiRealtimePcmAdapter({ player, onEvidence = () => {}, onTask = () => {} }) {
  if (player.sampleRate !== 24000) throw new RangeError('Expected 24 kHz player');
  let phase = 'initial', sessionId = null, generation = 0, current = null;
  const responses = new Set(), seen = new Set(), calls = new Set();
  const id = x => typeof x === 'string' && x.length > 0 && x.length <= 512;
  const emit = (kind, extra = {}) => onEvidence({ kind, provider: 'openai-realtime', sessionId, ...extra });
  const task = v => onTask({ kind: 'function-call', provider: 'openai-realtime', sessionId,
    eventId: v.event_id, responseId: v.response_id, callId: v.item.call_id, name: v.item.name, arguments: v.item.arguments });
  function hardCut(reason = 'user-hard-stop') {
    const turn = current;
    current = null; // reject stale frames by actual response ID; future responses are independent
    const terminal = player.cancel();
    emit('local-cut', { reason, responseId: turn?.id, terminal });
    return terminal;
  }
  function observe() {
    const out = player.observe();
    if (!current) return out;
    if (out.terminal?.generation === current.generation && out.terminal.kind === 'cut') hardCut('renderer-cut');
    else if (current.generation && !current.started && out.activeGeneration === current.generation && out.rms > 0.05) {
      current.started = true;
      emit('digital-start', { responseId: current.id, generation: current.generation, output: out });
    }
    // A response.done by itself is not playback completion.
    if (current && current.done && (!current.generation || out.activeGeneration === null &&
        out.terminal?.generation === current.generation && out.terminal.kind === 'drained')) {
      if (current.generation) emit('digital-drain', { responseId: current.id, output: out });
      current = null;
    }
    return out;
  }
  function event(v, metadata = {}) {
    if (phase === 'closed' || !v || typeof v.type !== 'string' || metadata.replayed ||
        !id(v.event_id) || seen.has(v.event_id)) return false;
    if (seen.size >= 4096) { phase = 'closed'; hardCut('event-limit'); return false; }
    seen.add(v.event_id);
    if (v.type === 'session.created') {
      if (phase !== 'initial' || !id(v.session?.id)) return false;
      sessionId = v.session.id; phase = 'configuring'; return true;
    }
    if (v.type === 'session.updated') {
      if (phase !== 'configuring' || v.session?.id !== sessionId) return false;
      phase = 'ready'; emit('ready'); return true;
    }
    if (v.type === 'error') { emit('provider-error', { error: v.error }); return true; }
    if (phase !== 'ready') return false;
    if (v.type === 'response.created') {
      observe();
      const responseId = v.response?.id;
      if (!id(responseId) || responses.has(responseId) || responses.size >= 128) return false;
      responses.add(responseId);
      // One lane: overlap must not silently discard current audio.
      if (current) return false;
      current = { id: responseId, generation: null, sequence: 0, done: false, sealed: false, started: false, identity: null };
      return true;
    }
    // Arguments.done also arrives on interruption; only project completed items.
    if (v.type === 'response.output_item.done' && v.item?.type === 'function_call') {
      if (!responses.has(v.response_id) || v.item.status !== 'completed' || !id(v.item.call_id) ||
          calls.has(v.item.call_id) || !id(v.item.name) || typeof v.item.arguments !== 'string') return false;
      calls.add(v.item.call_id); task(v); return true; // no implicit tool execution
    }
    if (v.type === 'input_audio_buffer.speech_started' || v.type === 'input_audio_buffer.speech_stopped') {
      emit('vad', { type: v.type, itemId: v.item_id }); return true; // advisory, not unconditional cut
    }
    if (v.type === 'response.done') {
      if (!current || v.response?.id !== current.id || !['completed','cancelled','failed','incomplete'].includes(v.response.status))
        return false;
      emit('response-terminal', { responseId: current.id, status: v.response.status });
      if (v.response.status !== 'completed') { hardCut('response-' + v.response.status); return true; }
      current.done = true;
      if (current.generation && !current.sealed) {
        // Missing explicit stream-end is not silently labelled success.
        hardCut('missing-audio-done'); return false;
      }
      observe(); return true;
    }
    if (!current || current.done || v.response_id !== current.id || current.sealed) return false;
    if (v.type === 'response.output_audio.delta' || v.type === 'response.output_audio.done') {
      if (!id(v.item_id) || !Number.isSafeInteger(v.output_index) || v.output_index < 0 ||
          !Number.isSafeInteger(v.content_index) || v.content_index < 0) return false;
      const identity = JSON.stringify([v.item_id, v.output_index, v.content_index]);
      if (current.identity !== null && current.identity !== identity) { hardCut('multiple-audio-parts'); return false; }
      if (v.type === 'response.output_audio.done') {
        current.sealed = true;
        if (current.generation && !player.end(current.generation)) { hardCut('pcm-rejected'); return false; }
        return true;
      }
      current.identity = identity;
      const samples = decodePcm16Le(v.delta);
      if (!samples) { hardCut('malformed-pcm'); return false; }
      if (!current.generation) {
        current.generation = ++generation;
        if (!player.begin(generation)) { hardCut('no-playback-owner'); return false; }
      }
      if (!player.append(current.generation, current.sequence, samples)) { hardCut('pcm-rejected'); return false; }
      current.sequence++; return true;
    }
    return false;
  }
  return { event, hardCut, observe, get ready() { return phase === 'ready'; }, get sessionId() { return sessionId; } };
}
