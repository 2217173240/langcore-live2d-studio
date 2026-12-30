import { createWorkletPcmPlayout } from './pcm-playout.mjs';

const LIVE_LIMIT_SEC = 25;
const runningTask = task => ['proposed', 'approved', 'running'].includes(task.status);

// Give the operator time to revise the first inspection in the simulated conversation.
async function inspectDemoRig(inspect, spec, context) {
  const result = await inspect(spec, context);
  if (spec.taskId === 'A') {
    await new Promise(resolve => {
      context.signal.throwIfAborted();
      const timer = setTimeout(resolve, 15000);
      context.signal.addEventListener('abort', () => { clearTimeout(timer); resolve(); }, { once: true });
    });
  }
  return result;
}

export function createLiveSession({
  engine, hostHooks = {}, mode = 'sim', maxDurationSec = mode === 'sim' ? 300 : LIVE_LIMIT_SEC,
  origin = globalThis.location?.origin, WebSocket = globalThis.WebSocket, AudioContext = globalThis.AudioContext,
  fetch = globalThis.fetch, mediaDevices = globalThis.navigator?.mediaDevices,
  executeTask, onChange = () => {},
} = {}) {
  const url = new URL('/ws/voice', origin);
  if (!['http:', 'https:'].includes(url.protocol) || !['sim', 'moss-live'].includes(mode) ||
      !Number.isFinite(maxDurationSec) || maxDurationSec <= 0 ||
      url.origin !== origin || (globalThis.location && origin !== globalThis.location.origin)) {
    throw new TypeError('Invalid voice session');
  }
  const sim = mode === 'sim';
  maxDurationSec = Math.min(maxDurationSec, sim ? 300 : LIVE_LIMIT_SEC);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  url.searchParams.set('mode', mode);
  if (!sim) url.searchParams.set('maxDurationSec', String(maxDurationSec));
  url.searchParams.set('avatarDispatch', 'client');

  const state = { mode, status: 'idle', sessionId: null, generation: 0, ackedChunks: 0,
    playedAudioMs: null, evidenceTier: 'unknown', heardText: '', transcript: '', lastUsage: null,
    lastError: null, gestures: 0, focus: null, lateResults: 0, maxDurationSec };
  const updates = new Map();
  const calls = new Set();
  const lifetime = new AbortController();
  const ready = Promise.withResolvers();
  const disconnected = Promise.withResolvers();
  let socket, source, player, stream, microphone, capture, deadline, handshake;
  let turn, pending, revision, starting, stopping, tasks;
  const active = () => !!state.sessionId && !lifetime.signal.aborted;
  const notify = () => onChange(getTelemetry());
  function getTelemetry() {
    const tasks = [...updates.values()];
    return structuredClone({ ...state, tasks, activeTasks: tasks.filter(runningTask),
      mouthRms: player?.sampleMouth()?.rms ?? 0 });
  }
  function send(message) {
    if (socket?.readyState !== 1) return false;
    socket.send(JSON.stringify(message));
    return true;
  }

  function onTaskEvent({ type, task }) {
    if (type === 'task-late-result-ignored') state.lateResults++;
    if (task.revision >= (updates.get(task.taskId)?.revision ?? 0)) updates.set(task.taskId, task);
    if (active() && type === 'task-running') {
      send({ action: 'session.thinking.append', delegation_id: task.taskId, event_id: crypto.randomUUID(),
        content: 'Inspecting the default character rig.' });
    }
    if (active() && type === 'task-settled') tasks.deliver(task.taskId, task.revision, send);
    notify();
  }
  function approveTask(id) {
    const task = tasks?.getTask(id);
    return active() && task && tasks.approveTask(id, task.revision);
  }
  function cancelTask(id) {
    const task = tasks?.getTask(id);
    if (!active() || !task || !runningTask(task)) return false;
    void tasks.cancelTask(id);
    return send({ type: 'task:cancel', taskId: id });
  }
  function reviseTask(nextSpec = {}) {
    const old = [...updates.values()].find(task => runningTask(task) && (!sim || task.taskId === 'A'));
    if (!active() || !old || revision) return false;
    if (sim) {
      // Freeze local delivery immediately. Only the peer can create delegation B.
      revision = { from: old.taskId, objective: nextSpec.objective };
      void tasks.cancelTask(old.taskId);
      return send({ action: 'sim.control', cue: 'revise' });
    }
    const next = tasks.reviseTask(old.taskId, { taskId: old.taskId,
      objective: nextSpec.objective ?? old.objective, idempotencyKey: nextSpec.idempotencyKey ?? crypto.randomUUID() });
    return !!approveTask(next.taskId);
  }
  function delegation(data) {
    const taskId = data.delegation.id;
    const spec = { taskId, objective: data.objective, idempotencyKey: data.event_id };
    if (sim && taskId === 'B' && revision) {
      tasks.reviseTask(revision.from, { ...spec, objective: revision.objective ?? spec.objective });
      revision = null;
    } else tasks.proposeTask(spec);
    if (sim) approveTask(taskId);
  }

  function focus(x, y) {
    if (!active() || !hostHooks.setFocusPoint || !hostHooks.getViewRevision) return false;
    const viewRevision = hostHooks.getViewRevision();
    if (!Number.isSafeInteger(viewRevision) || viewRevision < 0) return false;
    const point = { space: 'client-css', viewRevision,
      x: Math.round((globalThis.innerWidth ?? 1000) * (1 + x) / 2),
      y: Math.round((globalThis.innerHeight ?? 600) * (1 - y) / 2) };
    hostHooks.setFocusPoint(point);
    state.focus = point;
    notify();
    return true;
  }
  function setCoGazeTarget(index) {
    return [0, 1, 2].includes(index) && focus((index - 1) * 0.8, [0.25, 0, -0.25][index]);
  }
  function invalidateCoGaze() {
    if (!state.focus) return false;
    state.focus = null;
    hostHooks.setFocusPoint(null);
    notify();
    return true;
  }
  async function post(path, payload) {
    const requestId = crypto.randomUUID();
    const response = await fetch('/api/agent/' + path, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, redirect: 'error',
      signal: AbortSignal.any([lifetime.signal, AbortSignal.timeout(3000)]),
      body: JSON.stringify({ version: 1, target: 'primary', requestId, ...payload }),
    });
    const receipt = await response.json();
    return response.ok && receipt.ok === true && receipt.requestId === requestId &&
      receipt.target === 'primary' && receipt.deliveredTo === 1;
  }
  async function triggerSilentGesture(gesture = 'nod') {
    if (!active() || !['nod', 'tilt'].includes(gesture)) return false;
    const axis = gesture === 'nod' ? 'ParamAngleY' : 'ParamAngleZ';
    const peak = gesture === 'nod' ? -14 : 12;
    const ok = await post('perform', { track: 'gesture', mode: 'queue', durationSec: 0.42,
      keyframes: [0, 0.17, 0.42].map((t, i) => ({ t, params: { [axis]: i === 1 ? peak : 0 } })) });
    if (ok) state.gestures++;
    else state.lastError = 'AVATAR_ACTION_UNCONFIRMED';
    notify();
    return ok;
  }
  async function tool({ call_id, name, arguments: encoded }) {
    if (!call_id || calls.has(call_id)) return;
    calls.add(call_id);
    let dispatched = false;
    try {
      const args = JSON.parse(encoded);
      if (name === 'avatar_capabilities') {
        const response = await fetch('/api/agent/capabilities', { redirect: 'error',
          signal: AbortSignal.any([lifetime.signal, AbortSignal.timeout(3000)]) });
        const primary = (await response.json()).clients?.find(client => client.primary);
        if (response.ok && Array.isArray(primary?.expressions) && active()) {
          send({ type: 'tool:result', call_id, output: { expressions: primary.expressions } });
          return;
        }
      } else if (name === 'avatar_gesture' && typeof args.gesture === 'string') {
        dispatched = await triggerSilentGesture(args.gesture);
      } else if (name === 'avatar_express' && typeof args.expression === 'string' &&
          /^[\w-]{1,64}$/.test(args.expression)) {
        dispatched = await post('state', { expression: args.expression });
      } else if (name === 'avatar_look_at' && [args.x, args.y].every(v => Number.isFinite(v) && Math.abs(v) <= 1)) {
        dispatched = focus(args.x, args.y);
      }
    } catch (error) {
      if (active()) console.warn('Avatar action failed', error);
    }
    if (!active()) return;
    send({ type: 'tool:result', call_id, output: dispatched ? { dispatched } : { error: 'AVATAR_ACTION_UNCONFIRMED' } });
    if (!dispatched) {
      state.lastError = 'AVATAR_ACTION_UNCONFIRMED';
      notify();
    }
  }

  function receipt(event) {
    state.evidenceTier = event.evidence;
    if (event.type === 'chunkCompleted') {
      state.ackedChunks++;
      send({ type: 'playout:receipt', receipt: { ...event, action: 'playback.chunk.completed' } });
    } else {
      turn.playing = false;
      if (event.type === 'stopped') {
        state.playedAudioMs = event.playedAudioMs;
        send({ type: 'playout:stopped', run_id: event.runId, turn_id: event.turnId,
          ...(event.playedAudioMs !== null && { played_audio_ms: event.playedAudioMs }) });
      }
    }
    notify();
  }
  function pulse() {
    socket.send(new Int16Array(320).fill(8192));
    socket.send(new Int16Array(320));
  }
  function triggerBargeIn() {
    if (turn?.cut) return turn.cut;
    if (!active() || !turn?.playing) return Promise.resolve(null);
    if (sim) pulse();
    turn.cut = player.hardCut(state.generation);
    return turn.cut;
  }
  const matches = data => turn && data.run_id === turn.run_id && data.turn_id === turn.turn_id;
  function receive(raw) {
    if (raw instanceof ArrayBuffer) {
      const context = pending;
      pending = null;
      if (!active() || !context || !matches(context) || !turn.playing || turn.cut) return;
      if (!player.appendChunk({ generation: state.generation, chunkId: context.chunk_id,
        sourceRate: 48000, bytes: raw, encoding: 's16le' })) throw new Error('PCM_REJECTED');
      return;
    }
    const { type, action, data, code, sessionId } = JSON.parse(raw);
    if (action === 'session.closed') {
      state.lastUsage = data.usage ?? null;
      void stop(false);
      return;
    }
    if (type === 'voice:closing') return void stop(false);
    if (type === 'voice:error') {
      state.lastError = code;
      if (!state.sessionId) return fail(code);
      notify();
      return;
    }
    if (lifetime.signal.aborted) return;
    if (type === 'voice:ready' && !state.sessionId) {
      clearTimeout(handshake);
      state.sessionId = sessionId;
      state.status = 'ready';
      if (sim) pulse();
      else microphone.connect(capture);
      ready.resolve(getTelemetry());
    } else if (action === 'response.audio.started') {
      if (turn?.playing || !player.startTurn({ sessionId: state.sessionId, connectionEpoch: 1, leaseEpoch: 1,
        generation: ++state.generation, runId: data.run_id, turnId: data.turn_id })) throw new Error('PCM_BUSY');
      turn = { run_id: data.run_id, turn_id: data.turn_id, playing: true };
      Object.assign(state, { status: 'speaking', playedAudioMs: null, ackedChunks: 0,
        heardText: '', transcript: '', evidenceTier: 'unknown' });
    } else if (action === 'response.audio.context') pending = data;
    else if (action === 'response.audio.stop' && matches(data)) turn.cut ??= player.hardCut(state.generation);
    else if (action === 'response.audio.done' && matches(data)) player.markAudioDone(state.generation);
    else if (action === 'response.interrupted' && matches(data)) {
      state.status = 'interrupted';
      state.heardText = data.text ?? '';
    } else if (action === 'response.ended' && matches(data)) {
      state.status = 'ready';
      state.heardText = state.transcript;
    } else if (action?.startsWith('output.transcript.') && matches(data)) state.transcript = data.text;
    else if (action === 'response.function_call_arguments.done') void tool(data);
    else if (action === 'session.delegation.created') delegation(data);
    else if (action === 'session.delegation.cancelled') void tasks.cancelTask(data.delegation_id);
    else if (action === 'session.commentary.appended') tasks.acknowledge(data);
    notify();
  }

  function fail(code) {
    if (lifetime.signal.aborted) return;
    state.lastError = code;
    state.status = 'error';
    void stop();
  }
  async function connect() {
    state.status = 'connecting';
    notify();
    const attach = (ctx, owns) => ({ ctx, owns, sample: () => player?.sampleMouth() ?? null,
      cancel: () => { void stop(); } });
    source = engine ? engine.attachDevPcmSource(attach) : attach(new AudioContext(), () => true);
    const { ctx, owns } = source;
    if (!owns()) throw new Error('AUDIO_BUSY');
    const [, { createTaskController, inspectLocalRig }] = await Promise.all([ctx.resume(), import('./task-controller.mjs')]);
    lifetime.signal.throwIfAborted();
    tasks = createTaskController({ onEvent: onTaskEvent,
      execute: executeTask ?? (sim ? inspectDemoRig.bind(null, inspectLocalRig) : inspectLocalRig) });
    const output = await createWorkletPcmPlayout(ctx, { ownsOutput: owns, onReceipt: receipt });
    if (lifetime.signal.aborted) return output.dispose();
    player = output;
    if (!sim) {
      await ctx.audioWorklet.addModule(new URL('./mic-capture.worklet.mjs', import.meta.url));
      lifetime.signal.throwIfAborted();
      const input = await mediaDevices.getUserMedia({ audio: { echoCancellation: true }, video: false });
      if (lifetime.signal.aborted) return input.getTracks().forEach(track => track.stop());
      stream = input;
      for (const track of stream.getTracks()) {
        track.addEventListener('ended', () => fail('MIC_ENDED'), { signal: lifetime.signal });
      }
      microphone = ctx.createMediaStreamSource(stream);
      capture = new AudioWorkletNode(ctx, 'live2d-mic-capture', { numberOfOutputs: 0 });
      capture.onprocessorerror = () => fail('MIC_FAILED');
      capture.port.onmessage = ({ data }) => {
        if (!active() || socket.readyState !== 1) return;
        if (socket.bufferedAmount > 64000) return fail('MIC_OVERFLOW');
        socket.send(data.pcm);
      };
    }
    socket = new WebSocket(url.href);
    socket.binaryType = 'arraybuffer';
    deadline = setTimeout(() => void stop(), maxDurationSec * 1000);
    handshake = setTimeout(() => fail('HANDSHAKE_TIMEOUT'), 10000);
    // The proxy can tighten the requested limit before the handshake.
    socket.onopen = () => send({ type: 'voice:start', mode });
    socket.onmessage = ({ data }) => {
      try { receive(data); }
      catch (error) {
        console.error('Voice stream failed', error);
        fail('INVALID_STREAM');
      }
    };
    socket.onerror = () => fail('CONNECTION_FAILED');
    socket.onclose = () => {
      disconnected.resolve();
      if (!lifetime.signal.aborted) fail('CONNECTION_CLOSED');
    };
  }
  function start() {
    if (starting) return starting;
    if (lifetime.signal.aborted) return Promise.reject(new Error('SESSION_CLOSED'));
    starting = ready.promise;
    void connect().catch(error => {
      if (!lifetime.signal.aborted) {
        console.error('Voice session failed', error);
        fail('START_FAILED');
      }
    });
    return starting;
  }
  async function teardown(hangup) {
    clearTimeout(deadline);
    clearTimeout(handshake);
    lifetime.abort();
    if (state.status !== 'error') state.status = 'closing';
    if (starting) ready.reject(new Error(state.lastError ?? 'SESSION_CLOSED'));
    const cut = player?.hardCut();
    microphone?.disconnect();
    if (capture) {
      capture.port.onmessage = capture.onprocessorerror = null;
      capture.port.close();
      capture.disconnect();
    }
    stream?.getTracks().forEach(track => track.stop());
    invalidateCoGaze();
    const cancelled = [...updates.values()].filter(runningTask).map(task => tasks.cancelTask(task.taskId));
    notify();
    await cut;
    if (hangup) send({ action: 'session.close' });
    if (socket?.readyState === 0) socket.close();
    await player?.dispose();
    if (source && engine) engine.detachDevPcmSource(source);
    else if (source) await source.ctx.close();
    if (socket && socket.readyState !== 3) {
      const timeout = setTimeout(() => { socket.close(); disconnected.resolve(); }, 5500);
      await disconnected.promise;
      clearTimeout(timeout);
    }
    await Promise.all(cancelled);
    if (state.status !== 'error') state.status = 'closed';
    notify();
    return getTelemetry();
  }
  function stop(hangup = true) {
    if (!stopping) {
      const completion = Promise.withResolvers();
      stopping = completion.promise;
      teardown(hangup).then(completion.resolve, completion.reject);
    }
    return stopping;
  }
  return { start, stop, getTelemetry, triggerBargeIn, triggerSilentGesture, setCoGazeTarget,
    invalidateCoGaze, approveTask, reviseTask, cancelTask };
}
