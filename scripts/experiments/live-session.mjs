import { createWorkletPcmPlayout } from './pcm-playout.mjs';
import { avatarGesture } from './task-controller.mjs';

const LIVE_LIMIT_SEC = 25;
const runningTask = task => ['proposed', 'approved', 'running'].includes(task.status);

export async function readVoiceHealth(fetch = globalThis.fetch) {
  if (!fetch) return null;
  try {
    const response = await fetch('/api/voice/health', {
      cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(500),
    });
    if (!response.ok) return null;
    const health = await response.json();
    return health?.ok === false ? null : health;
  } catch {
    // Standalone bridges can omit health. The socket still enforces ownership.
    return null;
  }
}

export function createLiveSession({
  engine, hostHooks = {}, mode = 'sim', maxDurationSec = mode === 'sim' ? 300 : LIVE_LIMIT_SEC,
  origin = globalThis.location?.origin, WebSocket = globalThis.WebSocket, AudioContext = globalThis.AudioContext,
  fetch = globalThis.fetch, mediaDevices = globalThis.navigator?.mediaDevices,
  probeHealth = () => readVoiceHealth(fetch), onChange = () => {},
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
    lastError: null, gestures: 0, focus: null, lateResults: 0, maxDurationSec, memory: null };
  const updates = new Map();
  const calls = new Set();
  const lifetime = new AbortController();
  const ready = Promise.withResolvers();
  const disconnected = Promise.withResolvers();
  let socket, source, player, stream, microphone, capture, deadline, handshake;
  let turn, pending, revision, starting, stopping;
  let leaseEpoch = 0, leaseActive = false;
  const active = () => leaseActive && !lifetime.signal.aborted;
  const notify = () => onChange(getTelemetry());
  function getTelemetry() {
    const tasks = [...updates.values()];
    return structuredClone({ ...state, tasks, activeTasks: active() ? tasks.filter(runningTask) : [],
      audioContextState: source?.ctx.state ?? null, leaseEpoch, leaseActive,
      mouthRms: active() ? player?.sampleMouth()?.rms ?? 0 : 0 });
  }
  function send(message) {
    if (socket?.readyState !== 1) return false;
    socket.send(JSON.stringify(message));
    return true;
  }

  function approveTask(id) {
    const task = updates.get(id);
    return active() && task?.status === 'proposed' && send({ type: 'task:approve', taskId: id, revision: task.revision });
  }
  function cancelTask(id) {
    const task = updates.get(id);
    if (!active() || !task || !runningTask(task)) return false;
    return send({ type: 'task:cancel', taskId: id, revision: task.revision });
  }
  function reviseTask(nextSpec = {}) {
    const old = [...updates.values()].find(task => runningTask(task) && (!sim || task.taskId === 'A'));
    if (!active() || !old || revision) return false;
    const sent = send({ type: 'task:revise', taskId: old.taskId,
      objective: nextSpec.objective ?? old.objective, idempotencyKey: nextSpec.idempotencyKey ?? crypto.randomUUID() });
    if (sent) revision = old;
    return sent;
  }

  function focus(x, y) {
    if (!active() || !hostHooks.setFocusPoint || !hostHooks.getViewRevision) return false;
    const viewRevision = hostHooks.getViewRevision();
    if (!Number.isSafeInteger(viewRevision) || viewRevision < 0) return false;
    const rect = hostHooks.getViewportRect?.() ?? globalThis.document?.querySelector?.('canvas')?.getBoundingClientRect?.();
    const point = { space: 'client-css', viewRevision, ttlMs: 8000,
      x: Math.round((rect?.left ?? rect?.x ?? 0) + (rect?.width ?? globalThis.innerWidth ?? 1000) * (1 + x) / 2),
      y: Math.round((rect?.top ?? rect?.y ?? 0) + (rect?.height ?? globalThis.innerHeight ?? 600) * (1 - y) / 2) };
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
    if (!response.ok) return false;
    const receipt = await response.json();
    return receipt.ok === true && receipt.requestId === requestId &&
      receipt.target === 'primary' && receipt.deliveredTo === 1;
  }
  async function triggerSilentGesture(gesture = 'nod') {
    const payload = avatarGesture(gesture);
    if (!active() || !payload) return false;
    const ok = await post('perform', payload);
    if (!active()) return false;
    if (ok) state.gestures++;
    else state.lastError = 'AVATAR_ACTION_UNCONFIRMED';
    notify();
    return ok;
  }
  async function tool({ call_id, name, arguments: encoded }) {
    // The bridge owns both execution and the reply for memory calls.
    if (['memory_memorize', 'task_note', 'task_peek'].includes(name)) return;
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
    const msg = JSON.parse(raw);
    const { type, action, data, code, sessionId } = msg;
    if (action === 'session.closed') {
      state.lastUsage = data.usage ?? null;
      void stop(false);
      return;
    }
    if (type === 'voice:closing') return void stop(false);
    if (lifetime.signal.aborted) return;
    if (type === 'voice:lease_lost') {
      leaseActive = false;
      state.lastError = 'LEASE_LOST';
      return void stop();
    }
    if (type === 'voice:error') {
      revision = null;
      state.lastError = code;
      if (msg.usage) state.lastUsage = msg.usage;
      if (!state.sessionId) return fail(code);
      notify();
      return;
    }
    if (type === 'voice:ready' && !state.sessionId) {
      clearTimeout(handshake);
      leaseEpoch = msg.leaseEpoch ?? 1;
      leaseActive = true;
      if (msg.maxDurationSec) state.maxDurationSec = msg.maxDurationSec;
      state.sessionId = sessionId;
      state.status = 'ready';
      if (sim) pulse();
      else microphone.connect(capture);
      ready.resolve(getTelemetry());
    } else if (type === 'memory:snapshot') {
      state.memory = msg.memory;
    } else if (type === 'task:snapshot') {
      const { task, lateResults } = msg;
      if (Number.isSafeInteger(lateResults)) state.lateResults = Math.max(state.lateResults, lateResults);
      if (task.revision >= (updates.get(task.taskId)?.revision ?? 0)) updates.set(task.taskId, task);
      if (revision?.taskId === task.taskId && (task.revision > revision.revision || !runningTask(task))) revision = null;
    } else if (!active()) return;
    else if (action === 'input.speech.started') engine?.setLiveSemanticHint?.('listening');
    else if (action === 'response.audio.started') {
      if (turn?.playing || !player.startTurn({ sessionId: state.sessionId, connectionEpoch: 1, leaseEpoch,
        generation: ++state.generation, runId: data.run_id, turnId: data.turn_id })) throw new Error('PCM_BUSY');
      turn = { run_id: data.run_id, turn_id: data.turn_id, playing: true };
      engine?.setLiveSemanticHint?.('speaking');
      Object.assign(state, { status: 'speaking', playedAudioMs: null, ackedChunks: 0,
        heardText: '', transcript: '', evidenceTier: 'unknown' });
    } else if (action === 'response.audio.context') pending = data;
    else if (action === 'response.audio.stop' && matches(data)) turn.cut ??= player.hardCut(state.generation);
    else if (action === 'response.audio.done' && matches(data)) player.markAudioDone(state.generation);
    else if (action === 'response.interrupted' && matches(data)) {
      engine?.setLiveSemanticHint?.(null);
      state.status = 'interrupted';
      state.heardText = data.text ?? '';
    } else if (action === 'response.ended' && matches(data)) {
      engine?.setLiveSemanticHint?.(null);
      state.status = 'ready';
      state.heardText = state.transcript;
    } else if (action?.startsWith('output.transcript.') && matches(data)) state.transcript = data.text;
    else if (action === 'response.function_call_arguments.done') void tool(data);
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
    source = engine ? engine.attachDevPcmSource(attach, { hasOutputLease: () => leaseActive })
      : attach(new AudioContext(), () => true);
    const { ctx, owns } = source;
    if (!owns()) return fail('AUDIO_OUTPUT_BUSY');
    const checking = probeHealth();
    try { await ctx.resume(); }
    catch (error) {
      if (error.name === 'NotAllowedError') return fail('AUDIO_GESTURE_REQUIRED');
      throw error;
    }
    if (ctx.state !== 'running') return fail('AUDIO_GESTURE_REQUIRED');
    const health = await checking;
    lifetime.signal.throwIfAborted();
    if (!sim && health?.liveConfigured === false) return fail('MISSING_API_KEY');
    if (health?.occupied) return fail('VOICE_SESSION_OCCUPIED');
    if (health?.lease?.kind === 'finite' || !owns()) return fail('AUDIO_OUTPUT_BUSY');
    const output = await createWorkletPcmPlayout(ctx, { ownsOutput: () => owns() && leaseActive, onReceipt: receipt });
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
    leaseActive = false;
    if (source) engine?.setLiveSemanticHint?.(null);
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
