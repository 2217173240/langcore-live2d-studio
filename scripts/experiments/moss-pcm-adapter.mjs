import { decodePcm16LeBytes, pcmFormat } from './provider-audio.mjs';
export const MOSS_CAPABILITIES = Object.freeze({ transport: 'websocket-binary', mode: 'native-duplex', output: pcmFormat(48000), audioIdentity: 'run-turn-chunk', interruption: 'explicit-clear', taskCancel: 'client-owned', receipts: 'provider-required' });
const id = v => typeof v === 'string' && v.length > 0 && v.length <= 512;
const pair = v => id(v?.run_id) && id(v?.turn_id);
const key = v => JSON.stringify([v.run_id, v.turn_id]);
// One adapter per physical connection. Caller retains transport and receipt authority.
export function createMossPcmAdapter({ player, onEvidence = () => {
}, onTask = () => {
} }) {
  if (player.sampleRate !== 48000)
    throw new RangeError('Expected MOSS 48 kHz PCM player');
  let sessionId, delegation, phase = 'initial', generation = 0, active = null, pending = null, gated = false;
  const runs = new Map(), tasks = new Map(), seenTaskEvents = new Set();
  const emit = (kind, extra = {}) => onEvidence({ provider: 'moss', sessionId, kind, ...extra });
  function stopped(run) {
    emit('receipt-required', { type: 'playback.stopped', runId: run.run_id, turnId: run.turn_id,
      ...(run.sequence ? { proof: 'external-playback-progress-required' } :
        { proof: 'no-media-queued', played_audio_ms: 0 }) });
  }
  function cut(reason = 'user-hard-stop') {
    const run = active;
    active = null;
    if (run)
      run.state = 'stopped';
    const terminal = player.cancel();
    emit('local-cut', { reason, runId: run?.run_id, turnId: run?.turn_id, terminal });
    if (run) stopped(run);
    return terminal;
  }
  function cutCurrentRun(runId, turnId, reason = 'local-stop') {
    const run = runs.get(key({ run_id: runId, turn_id: turnId }));
    if (!run || gated || phase === 'closed') return false;
    if (run.state === 'created') {
      run.state = 'stopped';
      stopped(run);
    } else if (run === active) {
      cut(reason);
    } else return false;
    return true;
  }
  function retireConnection(reason) {
    if (gated) return null;
    gated = true;
    return cut(reason);
  }
  function fail(reason) {
    gated = true;
    pending = null;
    cut(reason);
    return false;
  }
  function observe() {
    const output = player.observe();
    if (active && output.terminal?.generation === active.generation) {
      const run = active;
      active = null;
      if (output.terminal.kind === 'drained' && run.state === 'sealed') {
        run.state = 'drained';
        // Empty input ends normally but has no media to acknowledge.
        if (!run.sequence) return output;
        emit('digital-drained', { runId: run.run_id, turnId: run.turn_id, generation: run.generation });
        emit('receipt-required', { type: 'playback.completed', runId: run.run_id, turnId: run.turn_id, proof: 'external-playback-proof-required' });
      }
      else {
        run.state = 'stopped';
        stopped(run);
      }
    }
    return output;
  }
  function event(v, metadata = {}) {
    if (metadata.replayed || phase === 'closed')
      return false;
    if (v instanceof ArrayBuffer)
      v = new Uint8Array(v);
    if (v instanceof Uint8Array) {
      if (!pending)
        return fail('orphan-binary');
      const c = pending;
      pending = null;
      const run = runs.get(key(c));
      if (c.stale || gated || !run || run !== active || run.state !== 'playing')
        return false;
      if (!v.length || v.length % 2 || v.length > 96000)
        return fail('pcm-rejected');
      // 每个原始块只产生一次证据，播放器按 250 ms 上限切片。
      for (let offset = 0; offset < v.length; offset += 24000) {
        const samples = decodePcm16LeBytes(v.subarray(offset, offset + 24000));
        if (!samples || !player.append(run.generation, run.sequence++, samples))
          return fail('pcm-rejected');
      }
      emit('chunk-queued', { runId: c.run_id, turnId: c.turn_id, chunkId: c.chunk_id, generation: run.generation, frames: v.length / 2 });
      return true;
    }
    if (pending)
      return fail('binary-not-immediate');
    if (!v || typeof v.action !== 'string')
      return false;
    const d = v.data ?? {};
    if (v.action === 'session_attached') {
      if (phase !== 'initial' || !id(d.session_id) || !['none', 'client', 'server'].includes(d.delegation) || d.memory_scope !== 'session')
        return false;
      sessionId = d.session_id;
      delegation = d.delegation;
      phase = 'configuring';
      return true;
    }
    if (v.action === 'session.updated') {
      if (phase !== 'configuring' || d.error)
        return false;
      phase = 'ready';
      emit('ready', { delegation });
      return true;
    }
    if (v.action === 'session.closed') {
      phase = 'closed';
      cut('session-closed');
      emit('server-terminal', { usage: d.usage });
      return true;
    }
    if (v.action === 'media.configured') {
      if (d.output_audio?.sample_rate !== 48000 || d.output_audio?.format !== 'pcm16' || d.output_audio?.channels !== 1 || d.output_audio?.framing !== 's16le')
        return fail('unsupported-output-format');
      return true;
    }
    if (phase !== 'ready')
      return false;
    if (v.action === 'response.created') {
      if (!pair(d) || runs.has(key(d)) || runs.size >= 4096)
        return false;
      runs.set(key(d), { run_id: d.run_id, turn_id: d.turn_id, state: 'created', chunks: new Set(), sequence: 0 });
      return true;
    }
    if (v.action === 'response.audio.started') {
      const run = pair(d) && runs.get(key(d));
      if (!run || run.state !== 'created' || gated)
        return false;
      observe();
      if (active)
        return fail('overlapping-run'); // independent simultaneous runs need multiple playout buses
      run.generation = ++generation;
      if (!player.begin(generation))
        return fail('no-playback-owner');
      run.state = 'playing';
      active = run;
      return true;
    }
    if (v.action === 'response.audio.context') {
      if (!pair(d) || !id(d.chunk_id))
        return fail('invalid-chunk-context');
      // Consume the corresponding binary even when the chunk is stale/duplicate.
      const run = runs.get(key(d));
      pending = { ...d };
      if (!run || run !== active || run.state !== 'playing' || run.chunks.has(d.chunk_id)) {
        pending.stale = true;
        return false;
      }
      if (run.chunks.size >= 4096)
        return fail('chunk-limit');
      run.chunks.add(d.chunk_id);
      return true;
    }
    if (v.action === 'response.audio.done') {
      const run = pair(d) && runs.get(key(d));
      if (!run || run !== active || run.state !== 'playing')
        return false;
      if (!player.end(run.generation))
        return fail('end-rejected');
      run.state = 'sealed';
      emit('server-audio-done', { runId: d.run_id, turnId: d.turn_id });
      return true;
    }
    if (v.action === 'response.audio.stop') {
      return pair(d) && cutCurrentRun(d.run_id, d.turn_id, 'provider-stop');
    }
    if (['response.ended', 'response.interrupted'].includes(v.action) && pair(d)) {
      emit('response-terminal', { runId: d.run_id, turnId: d.turn_id, status: d.status });
      return true;
    }
    if (/^(input|output)\.transcript\.(updated|done|revised)$/.test(v.action) && typeof d.text === 'string') {
      emit('transcript', { mode: 'snapshot', speaker: v.action.startsWith('input') ? 'user' : 'assistant', text: d.text, turn: d.turn, runId: d.run_id, turnId: d.turn_id, terminal: v.action.endsWith('.done') });
      return true;
    }
    if (v.action === 'session.delegation.created' && delegation === 'client') {
      const t = d.delegation;
      if (!t || t.type !== 'delegation' || t.target !== 'client' || !id(t.id) || !id(d.event_id) || !id(d.owner_turn_id) || typeof d.objective !== 'string' || seenTaskEvents.has(d.event_id) || tasks.has(t.id) || tasks.size >= 4096)
        return false;
      seenTaskEvents.add(d.event_id);
      tasks.set(t.id, { state: 'active', ownerTurnId: d.owner_turn_id });
      onTask({ provider: 'moss', kind: 'created', sessionId, taskId: t.id, ownerTurnId: d.owner_turn_id, eventId: d.event_id, objective: d.objective, context: d.context, purpose: d.purpose });
      return true;
    }
    if (v.action === 'session.delegation.cancelled') {
      const task = tasks.get(d.delegation_id);
      if (!id(d.event_id) || seenTaskEvents.has(d.event_id) || !task || task.state !== 'active')
        return false;
      seenTaskEvents.add(d.event_id);
      task.state = 'cancelled';
      onTask({ provider: 'moss', kind: 'cancelled', sessionId, taskId: d.delegation_id, ownerTurnId: task.ownerTurnId });
      return true;
    }
    return false;
  }
  return {
    event, observe, cutCurrentRun, retireConnection, hardCut: retireConnection,
    get ready() {
      return phase === 'ready';
    }, get sessionId() {
      return sessionId;
    }, get outputGated() {
      return gated;
    }
  };
}
