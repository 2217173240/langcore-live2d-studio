// https://platform.moss.cn/en/docs/reference/moss-live/
// 每条连接独占一次握手、媒体配对和回执记录。浏览器只报告本地播放事实。
import type { FloorState } from '../src/types/duplexPrimitives.ts';

type Fields = Record<string, any>;
export type Frame = Fields | Uint8Array;
interface WireOptions {
  send: (frame: Frame) => void;
  emit: (frame: Frame) => void;
  taggedV1?: boolean;
  expressions?: readonly string[];
  maxToolsPerTurn?: number;
  memoryContext?: string | ((options: { maxChars: number }) => string);
  getFloor?: () => FloorState;
  enableMemoryTools?: boolean;
}
type Run = {
  run_id: string;
  turn_id: string;
  phase: 'created' | 'playing' | 'sealed' | 'stopping' | 'stopped' | 'completed';
  chunks: { id: string; frames: number }[];
  seen: Set<string>;
  confirmed: number;
};

export const MAX_OUTPUT_BYTES = 96_000;
export const MAX_INPUT_BYTES = 8_000;
const id = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 512;
const pair = (d: Fields) => id(d.run_id) && id(d.turn_id);
const key = (d: Fields) => JSON.stringify([d.run_id, d.turn_id]);
const audio = (d: Fields, rate: number) => d?.format === 'pcm16' && d.sample_rate === rate &&
  d.channels === 1 && d.framing === 's16le';
const pcm = (bytes: Uint8Array, max: number) =>
  bytes.byteLength > 0 && bytes.byteLength % 2 === 0 && bytes.byteLength <= max;
const axis = { type: 'number', minimum: -1, maximum: 1 };
function tool(name: string, description: string, execution_mode: string, properties: Fields, required = Object.keys(properties)) {
  return { type: 'function', name, description, execution_mode, read_only: execution_mode === 'async_query',
    parameters: { type: 'object', properties, required, additionalProperties: false } };
}
export function createMossWire({ send, emit, taggedV1 = false, expressions, maxToolsPerTurn = 4, getFloor,
  memoryContext, enableMemoryTools = false }: WireOptions) {
  if (!Number.isSafeInteger(maxToolsPerTurn) || maxToolsPerTurn < 0) throw new RangeError('INVALID_TOOL_LIMIT');
  const presets = expressions && [...new Set(expressions.filter(x => typeof x === 'string' && /^[\w-]{1,64}$/.test(x)))];
  const tools = [
    tool('avatar_gesture', 'USE FOR: brief non-blocking head nods or tilts during speech. DO NOT USE FOR: persistent facial expressions (avatar_express) or directional gaze (avatar_look_at).',
      'async_effect', { gesture: { enum: ['nod', 'tilt'] } }),
    tool('avatar_look_at', 'USE FOR: directional eye and head gaze at normalized screen coordinates. DO NOT USE FOR: nods or tilts (avatar_gesture) or persistent expressions (avatar_express).',
      'sync', { x: axis, y: axis }),
    tool('avatar_capabilities', 'USE FOR: reading the loaded character’s available expressions. DO NOT USE FOR: inspecting local rig layers or texture counts (use client delegation).',
      'async_query', {}),
  ];
  if (!presets || presets.length) {
    tools.unshift(tool('avatar_express', 'USE FOR: persistent expression presets from the allowed enum. DO NOT USE FOR: transient nods or tilts (avatar_gesture), gaze targets (avatar_look_at), or rig inspection (use delegation).',
      'sync', { expression: { type: 'string', ...(presets && { enum: presets }) } }));
  }
  if (enableMemoryTools) {
    tools.push(
      tool('memory_memorize', 'USE FOR: saving stable long-term user preferences or personal facts within the 100-unit permanent memory budget. DO NOT USE FOR: temporary task scratchpads (task_note), overriding hard system switches/leases, or avatar gestures (avatar_gesture).',
        'sync', { text: { type: 'string' } }),
      tool('task_note', 'USE FOR: writing or clearing a numbered scratchpad slot (1..8) bound to an active or paused task; clear an occupied slot before replacing it. DO NOT USE FOR: global preferences (memory_memorize) or host filesystem writes.',
        'sync', { task_id: { type: 'string' }, slot: { type: 'integer', minimum: 1, maximum: 8 },
          action: { enum: ['set', 'clear'] }, text: { type: 'string' } }),
      tool('task_peek', 'USE FOR: reading permanent memory and live task slots (omit task_id for summary), or notes for one task. Continue with the returned nextOffset as offset. DO NOT USE FOR: modifying tasks, approving delegations, or listing avatar expressions (avatar_capabilities).',
        'async_query', { task_id: { type: 'string' }, offset: { type: 'integer', minimum: 0 } }, []),
    );
  }
  const toolNames = tools.map(t => t.name);
  const base = 'Keep replies brief. Use avatar tools for gestures. Delegate rig inspection for local approval.';
  const maxChars = 15_500 - [...base].length - 2;
  const context = (typeof memoryContext === 'function' ? memoryContext({ maxChars }) : memoryContext)?.trim();
  const instructions = base + (context ? '\n\n' + context : '');
  if ([...instructions].length > 15_500) throw new RangeError('MOSS_INSTRUCTIONS_TOO_LONG');
  const session = {
    instructions,
    scenario: { preset: 'normal' }, tools,
  };
  let toolsUsed = 0;
  let phase: 'initial' | 'opening' | 'updating' | 'configuring' | 'live' | 'closing' | 'closed' = 'initial';
  let sessionId: string | undefined;
  let pending: Fields | undefined;
  const runs = new Map<string, Run>();
  const tasks = new Map<string, 'active' | 'final' | 'cancelled'>();
  const notifications = new Set<string>();
  const callbacks = new Map<string, { request: Fields; acknowledged: boolean }>();
  const calls = new Map<string, 'requested' | 'submitted' | 'continued' | 'cancelled'>();
  const revisions = new Map<string, { revision: number; callId: string }>();

  function open() {
    if (phase !== 'initial') return;
    phase = 'opening';
    send({ action: 'attach_session', session_id: null, memory_scope: 'session', delegation: { type: 'client' } });
  }
  function close(reason = 'hangup') {
    if (phase === 'closed' || phase === 'closing') return;
    const connected = phase !== 'initial';
    phase = 'closing';
    pending = undefined;
    if (reason === 'lease_preempted' || reason === 'duration_limit') {
      for (const run of runs.values()) {
        if (run.phase !== 'playing' && run.phase !== 'sealed') continue;
        run.phase = 'stopped';
        emit({ action: 'response.audio.stop', data: { run_id: run.run_id, turn_id: run.turn_id, reason } });
      }
    }
    emit({ type: 'voice:closing', reason });
    if (connected) send({ action: 'session.close' });
  }
  function fail(code: string) {
    emit({ type: 'voice:error', code });
    close(code);
  }
  function configure(action: string, d: Fields) {
    if (phase === 'opening' && action === 'session_attached' && id(d.session_id) &&
        d.delegation === 'client' && d.memory_scope === 'session' && !d.error) {
      sessionId = d.session_id;
      phase = 'updating';
      emit({ action, data: d });
      send({ action: 'session.update', session });
    } else if (phase === 'updating' && action === 'session.updated' && d.error === '' &&
        Array.isArray(d.tools) && d.tools.length === toolNames.length && toolNames.every(n => d.tools.includes(n))) {
      phase = 'configuring';
      emit({ action, data: d });
      if (taggedV1) send({ action: 'media.mode', binary_protocol: 'tagged-v1' });
      send({ action: 'media.configure', playback: 'client',
        input_audio: { format: 'pcm16', sample_rate: 16000 },
        output_audio: { format: 'pcm16', sample_rate: 48000 } });
    } else if (phase === 'configuring' && action === 'media.configured' && d.error === '' &&
        d.playback === 'client' && audio(d.input_audio, 16000) && audio(d.output_audio, 48000) &&
        (taggedV1 ? d.binary_protocol === 'tagged-v1' : !d.binary_protocol)) {
      phase = 'live';
      emit({ action, data: d });
      emit({ type: 'voice:ready', sessionId });
    } else fail('HANDSHAKE_REJECTED');
  }
  function microphone(bytes: Uint8Array) {
    if (phase !== 'live' || !pcm(bytes, MAX_INPUT_BYTES)) return false;
    send(taggedV1 ? Buffer.concat([Buffer.from([0]), bytes]) : bytes);
    return true;
  }
  function binary(bytes: Uint8Array) {
    const d = pending;
    pending = undefined;
    if (!d || !pcm(bytes, MAX_OUTPUT_BYTES)) return fail('INVALID_AUDIO_FRAME');
    const run = runs.get(key(d));
    if (!run || run.phase !== 'playing' || run.seen.has(d.chunk_id)) return;
    if (run.chunks.length >= 4096) return fail('CHUNK_LIMIT');
    run.seen.add(d.chunk_id);
    run.chunks.push({ id: d.chunk_id, frames: bytes.byteLength / 2 });
    emit({ action: 'response.audio.context', data: d });
    emit(bytes);
  }
  function complete(run: Run) {
    if (run.phase !== 'sealed' || !run.confirmed || run.confirmed !== run.chunks.length) return;
    run.phase = 'completed';
    send({ action: 'playback.completed', run_id: run.run_id, turn_id: run.turn_id });
  }
  function receipt(d: Fields) {
    if (phase !== 'live') return false;
    const run_id = d.run_id ?? d.runId, turn_id = d.turn_id ?? d.turnId;
    const run = runs.get(key({ run_id, turn_id }));
    if (!run || run.phase === 'completed' || run.phase === 'stopped') return false;
    const head = run.chunks[run.confirmed];
    const action = d.action ?? d.type;
    if (action === 'playback.chunk.completed') {
      if (!head || head.id !== (d.chunk_id ?? d.chunkId)) return false;
      run.confirmed++;
      send({ action, run_id, turn_id, chunk_id: head.id });
      complete(run);
    } else if (action === 'playback.stopped') {
      const ms = d.played_audio_ms ?? d.playedAudioMs;
      if (ms !== undefined && (!Number.isFinite(ms) || ms < 0 || (head ? ms >= head.frames / 48 : ms !== 0) ||
          Math.abs(ms * 48 - Math.round(ms * 48)) > 1e-6)) {
        return false;
      }
      run.phase = 'stopped';
      send({ action, run_id, turn_id, ...(ms !== undefined && { played_audio_ms: ms }) });
    } else return false;
    return true;
  }
  function yieldFloor(floor: FloorState) {
    const { activeId: id, speaker, source } = floor;
    if (source !== 'human' && source !== 'media') return;
    let yielded = false;
    for (const run of runs.values()) {
      if (run.phase !== 'playing' && run.phase !== 'sealed') continue;
      if (!yielded) emit({ type: 'floor:yield', id, speaker, source });
      yielded = true;
      media('response.audio.stop', { run_id: run.run_id, turn_id: run.turn_id, reason: 'floor_yield' });
    }
  }
  function media(action: string, d: Fields) {
    if (!pair(d)) return fail('INVALID_AUDIO_ID');
    const k = key(d);
    const run = runs.get(k);
    if (action === 'response.created') {
      if (run) return;
      if (runs.size >= 4096) return fail('RUN_LIMIT');
      toolsUsed = 0;
      runs.set(k, { run_id: d.run_id, turn_id: d.turn_id, phase: 'created',
        chunks: [], seen: new Set(), confirmed: 0 });
    } else if (action === 'response.audio.context') {
      if (!id(d.chunk_id) || (d.duration_ms !== undefined &&
          (!Number.isFinite(d.duration_ms) || d.duration_ms < 0))) return fail('INVALID_AUDIO_CONTEXT');
      pending = d;
      return;
    } else if (!run || ['completed', 'stopped', 'stopping'].includes(run.phase)) return;
    else if (action === 'response.audio.started' && run.phase === 'created') {
      const floor = getFloor?.();
      if (floor?.source === 'human' || floor?.source === 'media') {
        // 尚未下发任何音频，可以直接确认零播放，避免打断外部发言。
        receipt({ ...d, action: 'playback.stopped', played_audio_ms: 0 });
        return;
      }
      run.phase = 'playing';
    } else if (action === 'response.audio.done' && run.phase === 'playing') {
      run.phase = 'sealed';
      complete(run);
    } else if (action === 'response.audio.stop') {
      run.phase = 'stopping';
      if (!run.chunks.length) receipt({ ...d, action: 'playback.stopped', played_audio_ms: 0 });
    } else return;
    emit({ action, data: d });
  }

  function append({ action, event_id, delegation_id, content, status }: Fields) {
    const commentary = action === 'session.commentary.append';
    if (phase !== 'live' || (!commentary && action !== 'session.thinking.append') ||
        !id(event_id) || Buffer.byteLength(event_id) > 256 || typeof content !== 'string' ||
        !content.trim() || [...content].length > 2000 ||
        ((commentary || status !== undefined) && !['in_progress', 'completed', 'failed'].includes(status))) return false;
    if (tasks.get(delegation_id) === 'cancelled') return false;
    const request = { action, event_id, delegation_id, content, status };
    const previous = callbacks.get(event_id);
    if (previous) return JSON.stringify(previous.request) === JSON.stringify(request);
    if (tasks.get(delegation_id) !== 'active' || callbacks.size >= 4096) return false;
    if (commentary && status !== 'in_progress') tasks.set(delegation_id, 'final');
    callbacks.set(event_id, { request, acknowledged: false });
    send(request);
    return true;
  }
  function cancelDelegation(taskId: string) {
    if (tasks.has(taskId)) tasks.set(taskId, 'cancelled');
  }
  function toolResult(callId: string, output: unknown) {
    if (phase !== 'live' || calls.get(callId) !== 'requested' || output === undefined) return false;
    calls.set(callId, 'submitted');
    send({ action: 'conversation.item.create', item: {
      type: 'function_call_output', call_id: callId, output: JSON.stringify(output),
    } });
    return true;
  }
  function receive(frame: Frame) {
    if (phase === 'closed') return;
    if (!(frame instanceof Uint8Array) && frame.action === 'session.closed') {
      phase = 'closed';
      emit({ action: 'session.closed', data: { session_id: sessionId, usage: frame.data?.usage ?? null } });
      return;
    }
    if (phase === 'closing') return;
    if (frame instanceof Uint8Array) return binary(frame);
    if (pending) return fail('BINARY_NOT_IMMEDIATE');
    const { action, data: d } = frame;
    if (typeof action !== 'string' || !d || typeof d !== 'object') return fail('INVALID_EVENT');
    if (phase !== 'live') return configure(action, d);
    if (action === 'error') {
      emit({ type: 'voice:error', code: 'UPSTREAM_REJECTED', eventId: d.error?.client_event_id });
      return;
    }
    if (['session_attached', 'session.updated', 'media.configured'].includes(action)) return fail('UNEXPECTED_CONFIG');
    if (action === 'response.created' || action.startsWith('response.audio.')) return media(action, d);
    if (action === 'response.ended' || action === 'response.interrupted') toolsUsed = 0;
    if (action === 'session.delegation.created') {
      const task = d.delegation;
      if (!id(d.event_id) || notifications.has(d.event_id) || !id(d.owner_turn_id) ||
          !id(task?.id) || tasks.has(task.id) || task.type !== 'delegation' || task.target !== 'client' ||
          typeof d.objective !== 'string') return;
      notifications.add(d.event_id);
      tasks.set(task.id, 'active');
    } else if (action === 'session.delegation.cancelled') {
      if (!id(d.event_id) || notifications.has(d.event_id) || !tasks.has(d.delegation_id)) return;
      notifications.add(d.event_id);
      cancelDelegation(d.delegation_id);
    } else if (action === 'session.thinking.appended' || action === 'session.commentary.appended') {
      const cb = callbacks.get(d.client_event_id);
      if (!cb || cb.acknowledged || cb.request.action + 'ed' !== action ||
          cb.request.delegation_id !== d.delegation_id || tasks.get(d.delegation_id) === 'cancelled') return;
      cb.acknowledged = true;
    } else if (action === 'response.function_call_arguments.done') {
      if (!id(d.call_id) || calls.has(d.call_id) || !toolNames.includes(d.name) || typeof d.arguments !== 'string') return;
      const mode = tools.find(t => t.name === d.name)!.execution_mode;
      if ((d.execution_mode ?? 'sync') !== mode) return;
      if (mode !== 'sync') {
        if (!id(d.task_id) || !Number.isSafeInteger(d.revision) || d.revision < 1 || !id(d.arguments_sha256)) return;
        const prev = revisions.get(d.task_id);
        if (prev && prev.revision >= d.revision) return;
        if (prev) calls.set(prev.callId, 'cancelled');
        revisions.set(d.task_id, { revision: d.revision, callId: d.call_id });
      }
      calls.set(d.call_id, 'requested');
      if (toolsUsed >= maxToolsPerTurn) {
        toolResult(d.call_id, { error: 'RATE_LIMITED' });
        emit({ type: 'voice:error', code: 'RATE_LIMITED' });
        return;
      }
      toolsUsed++;
    } else if (action === 'response.function_call.cancel_requested') {
      if (calls.has(d.call_id)) calls.set(d.call_id, 'cancelled');
    } else if (action === 'conversation.item.created' && d.item?.type === 'function_call_output') {
      const callId = d.item.call_id;
      if (calls.get(callId) !== 'submitted') return;
      calls.set(callId, 'continued');
      send({ action: 'response.create', response: { call_ids: [callId] } });
    }
    emit({ action, data: d });
  }
  return { open, receive, microphone, receipt, append, cancelDelegation, toolResult, close, yieldFloor,
    get state() { return phase; } };
}
