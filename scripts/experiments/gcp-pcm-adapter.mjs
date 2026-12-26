/** Narrow GCP SDK event consumer for the local PCM trial. No sockets, credentials,
 * task execution or semantic VAD policy here. Only 24 kHz mono PCM16LE.
 * Evidence is DIGITAL. Never claim audible playback from this adapter.
 */
function decode24k(event) {
  if (event.sampleRate !== 24000 || typeof event.audio !== 'string'
      || !event.audio.length || event.audio.length > 16000) return null;
  try {
    const raw = atob(event.audio);
    if (!raw.length || raw.length % 2) return null;
    const samples = new Int16Array(raw.length / 2);
    for (let i = 0; i < samples.length; i++) {
      samples[i] = raw.charCodeAt(i * 2) | raw.charCodeAt(i * 2 + 1) << 8;
    }
    return samples;
  } catch { return null; }
}

export function createGcpPcmAdapter({ player, onTask = () => {}, onEvidence = () => {} }) {
  let ready = false;
  let lease = 0;
  let generation = 0;
  let current = null;
  const seen = new Set(); // bounded per lease, never evict IDs and accidentally replay
  const MAX_RESPONSES = 128;

  function observe() {
    const output = player.observe();
    if (!current) return output;
    const turn = current;
    if (!turn.started && !turn.cutReason && output.activeGeneration === turn.generation
        && output.rms > 0.05) {
      turn.started = true;
      onEvidence({ kind: 'digital-start', lease, responseId: turn.id, output });
    }
    // Check the graph and the terminal identity, not model response.done.
    const terminal = output.terminal;
    if (!turn.cutReason && terminal?.generation === turn.generation && terminal.kind === 'cut') {
      turn.cutReason = 'renderer-cut';
    }
    const settled = output.activeGeneration === null && output.queuedNodes === 0 && output.rms < 0.001;
    if (settled && (turn.cutReason || terminal?.generation === turn.generation && terminal.kind === 'drained')) {
      current = null;
      onEvidence({ kind: turn.cutReason ? 'digital-cut' : 'digital-drain',
        lease, responseId: turn.id, reason: turn.cutReason, output });
    }
    return output;
  }

  function hardCut(reason = 'user-hard-stop') {
    if (current) current.cutReason = reason;
    // Synchronous local cut; do not wait for a model/server ack.
    return player.cancel();
  }

  function status(value) {
    if (value.state === 'ready') {
      const nextLease = value.event?.connection?.lease_generation;
      if (!Number.isSafeInteger(nextLease) || nextLease <= lease) {
        ready = false;
        hardCut('invalid-lease');
        return false;
      }
      hardCut('lease-changed');
      // A new lease is not a receipt for old audio; callers must ensure old
      // renderer silence before a new owner plays.
      current = null;
      seen.clear();
      lease = nextLease;
      ready = true;
      return true;
    }
    if (['disconnected', 'unavailable', 'replaced', 'revoked', 'occupied'].includes(value.state)) {
      ready = false;
      hardCut('lease-' + value.state);
    }
    return false;
  }

  function event(value, metadata = {}) {
    if (!ready) return false;
    if (value.type.startsWith('task.') && value.task?.id) {
      onTask(value); // projection only; no implicit task commands or speech
      return true;
    }
    // Never replay historical audio or interpret VAD/listening/backchannel as
    // an unconditional hard stop. Gateway's explicit clear is separate.
    if (metadata.replayed) return false;
    if (value.type === 'playback.clear') {
      hardCut('gateway-clear');
      return true;
    }
    if (value.type === 'response.started') {
      observe();
      const id = value.responseId;
      if (typeof id !== 'string' || !id || id.length > 128 || seen.has(id)) return false;
      if (seen.size >= MAX_RESPONSES) {
        ready = false;
        hardCut('response-limit');
        return false;
      }
      seen.add(id);
      // This one-lane experiment does not mix overlapping responses. A second
      // response while a previous output is active is rejected, not silently cut.
      if (current) return false;
      current = { id, generation: ++generation, sequence: 0, started: false, inputDone: false };
      return true;
    }
    if (!current || value.responseId !== current.id || current.cutReason || current.inputDone) return false;
    if (value.type === 'audio.delta') {
      const samples = decode24k(value);
      if (!samples) {
        hardCut('unsupported-pcm');
        return false;
      }
      if (current.sequence === 0 && !player.begin(current.generation)) {
        hardCut('no-playback-owner');
        return false;
      }
      if (!player.append(current.generation, current.sequence, samples)) {
        // The trial has no retry/backpressure queue. Explicitly abort instead of
        // skipping a chunk and presenting incomplete content as successful.
        hardCut('pcm-rejected');
        return false;
      }
      current.sequence++;
      return true;
    }
    if (value.type === 'audio.done') {
      if (current.sequence === 0) {
        current = null; // silent response: never synthesize a playback receipt
        return true;
      }
      current.inputDone = true;
      return player.end(current.generation);
    }
    return false;
  }

  return { status, event, hardCut, observe, get lease() { return lease; }, get ready() { return ready; } };
}
