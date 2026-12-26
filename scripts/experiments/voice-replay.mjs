import { createVoiceProviderHost } from './voice-provider-registry.mjs';

// One local WAV playback per host. These are inbound protocol fixtures, with
// no transport, model or playback acknowledgements. Only the renderer can
// report whether the queued audio actually drained.
export function createVoiceReplay(ctx, owns, { sampleRate, onTask }) {
  if (sampleRate !== 24000 && sampleRate !== 48000) throw new RangeError('Unsupported replay rate');
  const moss = sampleRate === 48000;
  const host = createVoiceProviderHost(ctx, owns);
  const approval = new AbortController();
  const { adapter } = host.select(moss ? 'moss' : 'openai-live', {
    onTask: event => onTask?.(event, {
      signal: approval.signal,
      // A click can follow actual drain before the UI polls the audio graph.
      canApprove: () => owns() && ctx.state === 'running' && !adapter.observe().terminal,
    }),
  });
  const { event } = adapter;
  const run = { run_id: 'replay', turn_id: 'turn' };
  let generation = null, next = 0, closed = false;

  function begin(id) {
    if (closed || generation !== null || !Number.isSafeInteger(id) || id < 1 ||
        ctx.state !== 'running' || !owns()) return false;
    generation = id;
    const sessionId = 'offline-' + crypto.randomUUID();
    const delegation = { type: 'delegation', target: 'client', id: 'inspect-assets' };
    if (moss) {
      return event({ action: 'session_attached', data: { session_id: sessionId, memory_scope: 'session', delegation: 'client' } }) &&
        event({ action: 'session.updated' }) &&
        event({ action: 'response.created', data: run }) &&
        event({ action: 'response.audio.started', data: run }) &&
        event({ action: 'session.delegation.created', data: { event_id: 'proposal', delegation,
          owner_turn_id: run.turn_id, objective: 'Check bundled character textures' } });
    }
    return event({ type: 'session.started', session: { id: sessionId } }) &&
      event({ type: 'session.delegation.created', event_id: 'proposal', delegation, offset_ms: 0 });
  }

  function append(id, sequence, samples) {
    if (closed || generation === null || id !== generation || sequence !== next ||
        !(samples instanceof Int16Array) || !samples.length || samples.length > sampleRate / 4) return false;
    const bytes = new Uint8Array(samples.byteLength);
    const view = new DataView(bytes.buffer);
    for (let i = 0; i < samples.length; i++) view.setInt16(i * 2, samples[i], true);
    const accepted = moss
      ? event({ action: 'response.audio.context', data: { ...run, chunk_id: String(sequence) } }) && event(bytes)
      : event({ type: 'session.output_audio.delta', delta: btoa(String.fromCharCode(...bytes)) });
    if (!accepted) return false;
    next++;
    const out = adapter.observe();
    return { end: out.nextStart, underflow: out.gaps > 0 };
  }

  function end(id) {
    if (closed || id !== generation || !next) return false;
    closed = true;
    const accepted = moss ? event({ action: 'response.audio.done', data: run }) : event({ type: 'session.closed' });
    return accepted && adapter.observe().terminal?.kind !== 'cut';
  }

  return {
    begin, append, end,
    observe() {
      // Each adapter starts numbering at one. Preserve Studio's playback ID
      // across replays so a late terminal cannot match a later file.
      const out = adapter.observe();
      return { ...out, activeGeneration: out.activeGeneration === null ? null : generation,
        terminal: out.terminal && { ...out.terminal, generation } };
    },
    sample() {
      const frame = host.sample();
      return frame && { generation, rms: frame.rms };
    },
    dispose() {
      closed = true;
      approval.abort();
      host.dispose();
    },
  };
}
