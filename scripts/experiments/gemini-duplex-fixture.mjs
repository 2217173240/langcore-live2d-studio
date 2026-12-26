/**
 * One-session, loopback-only Gemini Live Interactions v1beta experiment.
 * No keys, tools, microphone, retries, remote service, or assumed turn identity.
 * A hard stop ends this interaction; the continuous stream cannot be made
 * generation-safe merely by relabelling its next received chunk.
 */
import { decodePcm16Le, PCM_OUTPUT } from './provider-audio.mjs';

const FORMAT = PCM_OUTPUT.mime;
const INPUT = 'audio/pcm;rate=16000';
const SILENCE = btoa(String.fromCharCode(...new Uint8Array(3200)));

export function startGeminiDuplexFixture({ url, player, durationMs = 5000, onEvidence = () => {} }) {
  if (player.sampleRate !== PCM_OUTPUT.rate) throw new RangeError('Gemini PCM format mismatch');
  const target = new URL(url);
  if (target.protocol !== 'ws:' || target.hostname !== '127.0.0.1' ||
      target.pathname !== '/__gemini-fixture' || target.username || target.password ||
      target.search || target.hash || durationMs < 500 || durationMs > 10000 ||
      !Number.isFinite(durationMs)) throw new Error('Loopback-only bounded experiment');
  const ws = new WebSocket(target);
  let state = 'connecting', stream = null, generation = 0, ack = null, reason = null;
  let timer, started = false, lastInputAt = 0;
  const seen = new Set();
  const emit = (kind, details = {}) => onEvidence({ kind, ...details });
  const send = value => {
    if (ws.readyState !== WebSocket.OPEN || ws.bufferedAmount > 16000) return false;
    ws.send(JSON.stringify(value));
    return true;
  };
  const cleanup = () => { clearInterval(timer); clearTimeout(deadline); clearTimeout(grace); };
  let grace;
  function localCut(why) {
    emit('local-cut', { reason: why, terminal: player.cancel() });
    stream = null;
  }
  function finish(why, cancel = true) {
    if (state === 'closing' || state === 'closed') return;
    reason = why; state = 'closing'; clearInterval(timer);
    if (cancel) localCut(why);
    else if (stream && !stream.sealed) {
      if (!player.end(stream.generation)) { reason = 'pcm-rejected'; cancel = true; localCut(reason); }
      else stream.sealed = true;
    }
    if (!send({ event_type: cancel ? 'interaction.cancel' : 'interaction.complete' })) {
      closeSocket(); return;
    }
    grace = setTimeout(closeSocket, 400);
  }
  function closeSocket() {
    clearInterval(timer);
    if (ws.readyState < WebSocket.CLOSING) ws.close();
  }
  const deadline = setTimeout(() => {
    finish('deadline');
    localCut('deadline'); // even when a graceful completion was already pending
    closeSocket();
  }, durationMs);
  ws.addEventListener('open', () => {
    if (state !== 'connecting') return closeSocket();
    if (!send({ event_type: 'interaction.create', model: 'gemini-live-duplex-1', store: false,
      system_instruction: 'Synthetic silence-only probe. Say a short greeting.',
      generation_config: { thinking_level: 'low', audio_config: { input_stream: INPUT } } })) finish('send-error');
  });
  function keepalive() {
    if (state !== 'ready') return;
    const now = performance.now();
    if (lastInputAt && now - lastInputAt > 500) return finish('keepalive-late');
    lastInputAt = now;
    if (!send({ event_type: 'input.audio.append', data: SILENCE })) finish('send-error');
  }
  ws.addEventListener('message', e => {
    if (typeof e.data !== 'string' || e.data.length > 20000) return finish('malformed-frame');
    let event;
    try { event = JSON.parse(e.data); } catch { return finish('malformed-frame'); }
    if (!event || typeof event.event_type !== 'string') return finish('malformed-frame');
    const type = event.event_type;
    if (type === 'interaction.completed' || type === 'interaction.cancelled') {
      ack = type;
      // Cancellation wins even when the client has already asked to drain.
      if (state !== 'closing' || (type === 'interaction.cancelled' && reason === 'complete')) {
        reason = 'remote-terminal'; state = 'closing'; localCut(reason);
      }
      emit('server-terminal', { type });
      // Completion ack does not imply digital drain. Keep checking locally
      // until the sealed samples finish, bounded by the same run deadline.
      closeSocket();
      return;
    }
    if (state === 'closing' || state === 'closed') { emit('late-ignored', { type }); return; }
    if (type === 'interaction.created') {
      if (state !== 'connecting' || typeof event.interaction_id !== 'string' || !event.interaction_id)
        return finish('bad-handshake');
      state = 'ready'; emit('ready');
      keepalive(); timer = setInterval(keepalive, 100);
      return;
    }
    if (type === 'error' || type === 'interaction.requires_reconnection' ||
        type === 'interaction.status_update' && ['failed', 'cancelled'].includes(event.status)) {
      return finish('remote-error-or-reconnect');
    }
    if (state !== 'ready') return finish('before-created');
    if (type === 'output.audio.start') {
      // stream_id is a media-stream identifier, NOT a response/barged-in turn.
      // Reject overlap and replay explicitly; no synthetic interruption marker.
      if (typeof event.stream_id !== 'string' || !event.stream_id || event.stream_id.length > 128 ||
          event.mime_type !== FORMAT || seen.size >= 32 || seen.has(event.stream_id) ||
          stream && (!stream.sealed || player.observe().activeGeneration !== null))
        return finish('unsupported-stream');
      seen.add(event.stream_id);
      stream = { id: event.stream_id, generation: ++generation, sequence: 0, sealed: false };
      if (!player.begin(generation)) return finish('no-playback-owner');
      started = false;
      return;
    }
    if (type === 'output.audio.append') {
      if (!stream || stream.sealed || (event.stream_id != null && event.stream_id !== stream.id) ||
          (event.mime_type != null && event.mime_type !== FORMAT)) return finish('unsupported-stream');
      const samples = decodePcm16Le(event.data);
      if (!samples || !player.append(stream.generation, stream.sequence, samples)) return finish('pcm-rejected');
      stream.sequence++;
      return;
    }
    if (type === 'output.audio.stop') {
      if (!stream || stream.sealed || (event.stream_id != null && event.stream_id !== stream.id))
        return finish('unsupported-stream');
      stream.sealed = true;
      if (!player.end(stream.generation)) return finish('pcm-rejected');
      return;
    }
    // Transcripts (including user acknowledgments) are observations, not a
    // hard-stop policy. Duplex does not promise output.interrupted.
    if (type === 'output.interrupted') emit('unexpected-interrupted');
    if (type === 'function_call') finish('unexpected-tool'); // no tool grants
  });
  ws.addEventListener('error', () => { finish('socket-error'); });
  ws.addEventListener('close', () => {
    cleanup();
    if (stream && (!ack || reason !== 'complete')) localCut('socket-closed');
    state = 'closed'; emit('socket-closed', { ack, reason });
  });
  return {
    get state() { return state; },
    get reason() { return reason; },
    get ack() { return ack; },
    hardStop: () => finish('user-hard-stop'),
    complete: () => finish('complete', false),
    observe() {
      const out = player.observe();
      if (stream && !started && out.activeGeneration === stream.generation && out.rms > 0.05) {
        started = true; emit('digital-start');
      }
      return out;
    },
  };
}
