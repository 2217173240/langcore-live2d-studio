import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { pathToFileURL } from 'node:url';
import { WebSocket, WebSocketServer } from 'ws';

const words = ['one ', 'two ', 'three ', 'four ', 'five ', 'six'];
const duration = 400;
const heardText = ms => words.join('').slice(0, Math.floor(words.join('').length * ms / (words.length * duration)));
const samples = 48 * duration;
const usage = {
  total_duration_ms: 2400, audio_duration_ms: 2400, video_duration_ms: 0,
  standby_audio_duration_ms: 0, standby_audio_and_video_duration_ms: 0, web_search_count: 0,
};
const commands = [
  ['avatar_express', { expression: 'smile' }],
  ['avatar_gesture', { gesture: 'nod' }],
  ['avatar_look_at', { x: 0.25, y: -0.1 }],
];
function tone(index) {
  const bytes = Buffer.alloc(samples * 2);
  for (let i = 0; i < samples; i++) {
    const envelope = Math.min(1, i / 240, (samples - i) / 240);
    bytes.writeInt16LE(Math.round(8000 * envelope * Math.sin(2 * Math.PI * (220 + index * 35) * i / 48000)), 2 * i);
  }
  return bytes;
}
function speech(bytes) {
  let energy = 0;
  for (let i = 0; i < bytes.length; i += 2) energy += bytes.readInt16LE(i) ** 2;
  return Math.sqrt(energy / (bytes.length / 2)) > 1200;
}
const validFormat = (value, rate) => value?.format === 'pcm16' && value.sample_rate === rate;
function validSession(s) {
  if (typeof s?.instructions !== 'string' || !s.instructions.trim() || [...s.instructions].length > 16_000 ||
      !['normal', 'eager', 'cautious'].includes(s.scenario?.preset) || !Array.isArray(s.tools)) return false;
  const names = new Set();
  for (const t of s.tools) {
    if (t?.type !== 'function' || !/^[a-zA-Z_]\w{0,63}$/.test(t.name) || t.name === 'web_search' ||
        !t.description || names.has(t.name) || !['sync', 'async_query', 'async_effect'].includes(t.execution_mode) ||
        (t.execution_mode !== 'sync' && t.read_only !== (t.execution_mode === 'async_query'))) return false;
    names.add(t.name);
  }
  return true;
}

function simulate(ws, log, chunkIntervalMs, memoryRequests) {
  const session_id = log.sessionId;
  let phase = 'attach', number = 0, current, timer, talking = false, tagged = false, tools;
  let memoryTurn = 0, pendingMemory = false;
  const tasks = new Map(), events = new Map(), calls = new Map();
  const send = (action, data) => {
    if (ws.readyState !== WebSocket.OPEN) return;
    log.sent.push({ action, data });
    ws.send(JSON.stringify({ action, data }));
  };
  function reject(code, client_event_id) {
    send('error', { type: 'error', error: { code, message: code, client_event_id } });
  }
  function delegation(id) {
    if (tasks.has(id)) return;
    tasks.set(id, 'active');
    send('session.delegation.created', { type: 'session.delegation.created', event_id: 'created-' + id,
      delegation: { type: 'delegation', id, target: 'client' }, owner_turn_id: 'turn_' + number,
      offset_ms: 0, purpose: 'task', objective: 'Inspect the local rig', context: [] });
  }
  function revise() {
    if (tasks.get('A') !== 'active') return reject('unknown_delegation_id');
    tasks.set('A', 'cancelled');
    send('session.delegation.cancelled', { type: 'session.delegation.cancelled', event_id: 'cancel-A',
      delegation_id: 'A', reason: 'revision' });
    delegation('B');
  }
  function append(m) {
    const { action, content, event_id, delegation_id, status } = m;
    const previous = events.get(event_id);
    if (previous && JSON.stringify(previous) !== JSON.stringify(m)) return reject('event_id_conflict', event_id);
    if (!previous) {
      if (tasks.get(delegation_id) !== 'active') return reject('unknown_delegation_id', event_id);
      if (typeof event_id !== 'string' || !event_id || Buffer.byteLength(event_id) > 256 ||
          typeof content !== 'string' || !content.trim() || [...content].length > 2000 ||
          (status !== undefined && !['completed', 'failed', 'in_progress'].includes(status))) {
        return reject('invalid_append', event_id);
      }
      events.set(event_id, m);
      if (events.size > 256) events.delete(events.keys().next().value);
      log.appends.push(m);
      if (action === 'session.commentary.append' && status !== 'in_progress') tasks.set(delegation_id, 'final');
    }
    send(action + 'ed', { type: action + 'ed', client_event_id: event_id, delegation_id });
    if (pendingMemory && delegation_id === 'A' && action === 'session.thinking.append') memoryTools();
  }
  function callTools(requests, responseId) {
    for (const [output_index, [name, args]] of requests.entries()) {
      const tool = tools.find(t => t.name === name);
      if (!tool) continue;
      const { execution_mode } = tool;
      const call_id = 'call_' + responseId.slice('run_'.length) + '_' + output_index;
      const presets = tool.parameters?.properties?.expression?.enum;
      const encoded = JSON.stringify(presets?.length && !presets.includes(args.expression)
        ? { expression: presets[0] } : args);
      calls.set(call_id, 'requested');
      send('response.function_call_arguments.done', {
        type: 'response.function_call_arguments.done', response_id: responseId,
        item_id: 'item_' + call_id, output_index, name, call_id, arguments: encoded,
        ...(execution_mode !== 'sync' && { execution_mode, task_id: 'task_' + call_id, revision: 1,
          arguments_sha256: createHash('sha256').update(encoded).digest('hex') }),
      });
    }
  }
  function memoryTools() {
    // 等待控制器开始执行 A 后再写入笔记，计数场景仍使用独立的轮次编号。
    if (!memoryRequests && tools.some(t => t.name === 'task_note') && !tasks.has('A')) {
      pendingMemory = true;
      return delegation('A');
    }
    pendingMemory = false;
    const ids = { run_id: 'run_memory_' + ++memoryTurn, turn_id: 'turn_memory_' + memoryTurn };
    send('response.created', { ...ids, kind: 'tools' });
    callTools(memoryRequests ?? [
      ['memory_memorize', { text: 'Prefer short answers.' }],
      ['task_note', { task_id: 'A', slot: 1, action: 'set', text: 'Check rig texture count.' }],
      ['task_peek', { task_id: 'A' }],
    ], ids.run_id);
    send('response.ended', { ...ids, status: 'completed' });
  }
  function nextChunk() {
    if (!current || current.stopping || ws.readyState !== WebSocket.OPEN) return;
    const { ids } = current;
    const index = ++current.sent;
    send('output.transcript.updated', { ...ids, text: heardText(index * duration) });
    send('response.audio.context', { ...ids, chunk_id: 'chunk_' + index, duration_ms: duration });
    ws.send(tone(index));
    if (index === 2) {
      callTools(commands, ids.run_id);
      delegation('A');
    }
    if (index === words.length) {
      send('response.audio.done', ids);
      send('output.transcript.done', { ...ids, text: words.join('') });
    } else timer = setTimeout(nextChunk, chunkIntervalMs);
  }
  function stop() {
    if (!current || current.stopping) return;
    clearTimeout(timer);
    current.stopping = true;
    send('response.audio.stop', { ...current.ids, reason: 'user_interrupt' });
  }
  function start(early = false) {
    if (current) return reject('response_in_progress');
    number++;
    const ids = { run_id: 'run_' + number, turn_id: 'turn_' + number };
    current = { ids, sent: 0, completed: 0, stopping: false };
    send('response.created', { ...ids, kind: 'speech' });
    if (early) return stop();
    send('response.audio.started', { ...ids, kind: 'speech' });
    nextChunk();
  }
  function playback(m) {
    if (!current || m.run_id !== current.ids.run_id || m.turn_id !== current.ids.turn_id) {
      return reject('invalid_playback_owner');
    }
    const { ids, completed, sent } = current;
    if (m.action === 'playback.chunk.completed') {
      if (completed >= sent || m.chunk_id !== 'chunk_' + (completed + 1)) return reject('invalid_chunk_order');
      current.completed++;
    } else if (m.action === 'playback.completed') {
      if (current.stopping || completed !== words.length) return reject('invalid_completion');
      send('response.ended', { ...ids, status: 'completed', item_id: 'item_' + number });
      current = undefined;
    } else if (m.action === 'playback.stopped') {
      const ms = m.played_audio_ms;
      if (ms !== undefined && (!Number.isFinite(ms) || ms < 0 || ms >= duration ||
          (completed === sent && ms !== 0) || Math.abs(ms * 48 - Math.round(ms * 48)) > 1e-6)) {
        return reject('invalid_played_audio_ms');
      }
      clearTimeout(timer);
      // 无进度证据时仅返回完整确认块，保留部分进度未知。
      const heard = completed * duration + (ms ?? 0);
      const text = heardText(heard);
      send('response.interrupted', { ...ids, reason: current.stopping ? 'user_interrupt' : 'playback_stopped',
        text, ...(heard && { item_id: 'item_' + number }), ...(ms === undefined && { progress_unknown: true }) });
      current = undefined;
    } else reject('invalid_playback_action');
  }
  function handshake(m) {
    if (phase === 'attach' && m.action === 'attach_session' && m.session_id === null &&
        m.memory_scope === 'session' && m.delegation?.type === 'client') {
      phase = 'update';
      send('session_attached', { session_id, memory_scope: 'session', delegation: 'client' });
    } else if (phase === 'update' && m.action === 'session.update') {
      if (!validSession(m.session)) return send('session.updated', { error: 'invalid_session', tools: [] });
      phase = 'media';
      tools = m.session.tools;
      send('session.updated', { error: '', tools: tools.map(t => t.name) });
    } else if (phase === 'media' && !tagged && m.action === 'media.mode' && m.binary_protocol === 'tagged-v1') {
      tagged = true;
    } else if (phase === 'media' && m.action === 'media.configure') {
      if (m.playback !== 'client' || !validFormat(m.input_audio, 16000) || !validFormat(m.output_audio, 48000)) {
        return send('media.configured', { error: 'invalid_media' });
      }
      phase = 'live';
      const mono = { channels: 1, framing: 's16le' };
      send('media.configured', { error: '', profile: 'custom', playback: 'client',
        input_audio: { ...m.input_audio, ...mono }, output_audio: { ...m.output_audio, ...mono },
        ...(tagged && { binary_protocol: 'tagged-v1' }) });
    } else reject('invalid_handshake');
  }

  ws.on('message', (raw, binary) => {
    if (phase === 'closed') return;
    if (binary) {
      if (phase !== 'live' || (tagged && raw[0] !== 0)) return reject('invalid_audio');
      const bytes = tagged ? raw.subarray(1) : raw;
      if (!bytes.length || bytes.length % 2 || bytes.length > 8000) return reject('invalid_audio');
      log.inputFrames += bytes.length / 2;
      const loud = speech(bytes);
      if (loud && !talking) {
        send('input.speech.started', {});
        if (current) stop();
        else start();
      } else if (talking && !loud) send('input.speech.stopped', {});
      talking = loud;
      return;
    }
    let m;
    try { m = JSON.parse(raw.toString()); } catch { return reject('invalid_json'); }
    if (typeof m?.action !== 'string') return reject('invalid_event');
    log.received.push(m);
    if (m.action === 'session.close' && phase !== 'attach') {
      clearTimeout(timer);
      phase = 'closed';
      send('session.closed', { session_id, usage });
      ws.close(1000);
    } else if (phase !== 'live') handshake(m);
    else if (m.action === 'sim.control') {
      switch (m.cue) {
        case 'count': return start();
        case 'memory-tools': return memoryTools();
        case 'stop-before-first': return start(true);
        case 'barge-in': return stop();
        case 'revise': return revise();
        default: return reject('unknown_cue');
      }
    } else if (m.action.startsWith('playback.')) playback(m);
    else if (['session.thinking.append', 'session.commentary.append'].includes(m.action)) append(m);
    else if (m.action === 'conversation.item.create') {
      const item = m.item;
      if (item?.type !== 'function_call_output' || calls.get(item.call_id) !== 'requested' ||
          item.output === undefined) return reject('invalid_function_output');
      calls.set(item.call_id, 'confirmed');
      send('conversation.item.created', { type: 'conversation.item.created',
        item: { id: 'output_' + item.call_id, type: item.type, call_id: item.call_id } });
    } else if (m.action === 'response.create') {
      const ids = m.response?.call_ids;
      if (!Array.isArray(ids) || !ids.length || ids.some(id => calls.get(id) !== 'confirmed')) {
        return reject('invalid_response_request');
      }
      for (const id of ids) calls.set(id, 'continued');
    } else reject('unsupported_action');
  });
  const cleanup = () => clearTimeout(timer);
  ws.on('close', cleanup);
  ws.on('error', cleanup);
}

export async function createMossLiveSimServer({ requireAuth = false, chunkIntervalMs = duration, memoryRequests } = {}) {
  const sessions = [];
  const server = new WebSocketServer({
    host: '127.0.0.1', port: 0, maxPayload: 64 * 1024, perMessageDeflate: false,
    verifyClient({ req }, accept) {
      const authorized = /^Bearer [^\s]+$/.test(req.headers.authorization ?? '');
      accept(!req.headers.origin && (!requireAuth || authorized), 401);
    },
  });
  server.on('connection', ws => {
    const log = { sessionId: 'sim_' + (sessions.length + 1), sent: [], received: [], appends: [], inputFrames: 0 };
    sessions.push(log);
    simulate(ws, log, chunkIntervalMs, memoryRequests);
  });
  await once(server, 'listening');
  const url = 'ws://127.0.0.1:' + server.address().port;
  let closing;
  return { server, url, sessions, close() {
    if (!closing) closing = new Promise(resolve => {
      for (const ws of server.clients) ws.terminate();
      server.close(resolve);
    });
    return closing;
  } };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const sim = await createMossLiveSimServer();
  console.log(sim.url);
  process.once('SIGINT', () => sim.close());
  process.once('SIGTERM', () => sim.close());
}
