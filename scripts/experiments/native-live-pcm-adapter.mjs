// One physical native-duplex connection per adapter. No network or credentials.
// Anonymous continuous PCM cannot prove that a late frame is from a new utterance:
// hardCut permanently gates this connection, while task projections remain independent.
import { decodePcm16Le } from './provider-audio.mjs';

export function createNativeLivePcmAdapter({ player, onEvidence = () => {}, onTask = () => {} },
  { provider, readyEvents, initialEvent, timedAudio, getTask, validateReady = () => true }) {
  if (player.sampleRate !== 24000) throw new RangeError('Expected 24 kHz player');
  let phase = 'initial', sessionId = null, generation = 0, sequence = 0, gate = false, started = false;
  const seen = new Set();
  const emit = (kind, extra = {}) => onEvidence({ kind, provider, sessionId, ...extra });
  const id = value => typeof value === 'string' && value.length > 0 && value.length <= 512;
  const range = v => Number.isFinite(v.start_ms) && Number.isFinite(v.end_ms) &&
    v.start_ms >= 0 && v.end_ms >= v.start_ms;
  function hardCut(reason = 'user-hard-stop') {
    gate = true;
    const terminal = player.cancel();
    emit('local-cut', { reason, terminal });
    return terminal;
  }
  function stop(reason) {
    phase = 'closed';
    hardCut(reason);
    return false;
  }
  function observe() {
    const output = player.observe();
    if (!gate && generation && output.terminal?.generation === generation &&
        output.terminal.kind === 'cut') hardCut('renderer-cut');
    if (!gate && generation && !started && output.activeGeneration === generation && output.rms > 0.05) {
      started = true;
      emit('digital-start', { generation, output });
    }
    return output;
  }
  function event(v, metadata = {}) {
    if (phase === 'closed' || !v || typeof v.type !== 'string' || metadata.replayed) return false;
    if (v.event_id !== undefined && !id(v.event_id)) return false;
    if (v.event_id !== undefined) {
      if (seen.has(v.event_id)) return false;
      if (seen.size >= 4096) return stop('event-limit');
      seen.add(v.event_id);
    }
    if (v.type === initialEvent) {
      if (phase !== 'initial' || !id(v.session?.id)) return false;
      sessionId = v.session.id;
      phase = readyEvents.includes(v.type) ? 'ready' : 'configuring';
      if (phase === 'ready') { if (!validateReady(v.session)) return stop('unsupported-config'); emit('ready'); }
      return true;
    }
    if (readyEvents.includes(v.type)) {
      if (phase !== 'configuring' || v.session?.id !== sessionId) return false;
      if (!validateReady(v.session)) return stop('unsupported-config');
      phase = 'ready'; emit('ready'); return true;
    }
    if (v.type === 'session.closed') {
      phase = 'closed';
      if (!gate && generation) player.end(generation); // transport terminal, NOT a response/turn.
      emit('server-terminal', { type: v.type, usage: v.usage });
      return true;
    }
    if (v.type === 'error') {
      emit('provider-error', { error: v.error });
      return true; // documented command errors may be recoverable
    }
    if (phase !== 'ready') return false;
    const task = getTask(v);
    if (task) {
      onTask({ ...task, provider, sessionId, eventId: v.event_id });
      return true;
    }
    if (v.type === 'session.input_transcript.delta' || v.type === 'session.output_transcript.delta') {
      if (!id(v.event_id) || typeof v.delta !== 'string' || !range(v)) return false;
      emit('transcript', { speaker: v.type === 'session.input_transcript.delta' ? 'user' : 'assistant',
        text: v.delta, startMs: v.start_ms, endMs: v.end_ms });
      return true;
    }
    if (['session.thinking.appended', 'session.commentary.appended', 'session.instructions.appended'].includes(v.type)) {
      if (!id(v.event_id) || !range(v)) return false;
      emit('context-ack', { type: v.type, clientEventId: v.client_event_id, startMs: v.start_ms, endMs: v.end_ms });
      return true;
    }
    if (v.type !== 'session.output_audio.delta' || gate) return false;
    if (timedAudio && !range(v)) { hardCut('invalid-media-time'); return false; }
    const samples = decodePcm16Le(v.delta);
    if (!samples) { hardCut('malformed-pcm'); return false; }
    if (!generation) {
      generation = 1;
      if (!player.begin(generation)) { hardCut('no-playback-owner'); return false; }
    }
    if (!player.append(generation, sequence, samples)) { hardCut('pcm-rejected'); return false; }
    sequence++;
    return true;
  }
  return { event, hardCut, observe, get ready() { return phase === 'ready'; }, get sessionId() { return sessionId; },
    get outputGated() { return gate; } };
}
