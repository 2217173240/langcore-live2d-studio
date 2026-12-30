import { createLabPanel } from './lab-panel.mjs';
import { createLiveSession, readVoiceHealth } from './live-session.mjs';
import { createLocalRigTask } from './local-rig-task.mjs';
import { createVoiceReplay } from './voice-replay.mjs';

// A previous primary can still own a finite clip. Check once on explicit play.
// Older or unavailable bridges leave the existing local ownership checks in force.
async function hasPendingAudio(controller) {
  const timer = setTimeout(() => controller.abort(), 750);
  try {
    const response = await fetch('/api/agent/status', {
      cache: 'no-store', redirect: 'error', signal: controller.signal,
    });
    if (!response.ok) return false;
    return (await response.json())?.hasPendingAudio === true;
  } catch (error) {
    if (controller.signal.aborted) return false;
    if (!(error instanceof TypeError || error instanceof SyntaxError)) throw error;
    console.warn('Offline voice lab could not read playback status', error);
    return false;
  } finally {
    clearTimeout(timer);
  }
}

// Three quiet pulses make opening and resting easy to see without a recording.
function testSignal(rate) {
  const buffer = new AudioBuffer({ length: 3 * rate, sampleRate: rate });
  const samples = buffer.getChannelData(0);
  for (let i = 0; i < samples.length; i++) {
    const t = i / rate;
    const envelope = Math.max(0, Math.sin(2 * Math.PI * t)) ** 2;
    samples[i] = 0.16 * envelope * Math.sin(2 * Math.PI * 200 * t);
  }
  return buffer;
}

// KSDATAFORMAT_SUBTYPE_PCM in RIFF byte order (00000001-0000-0010-8000-00aa00389b71).
const pcmSubtype = [1, 0, 0, 0, 0, 0, 0x10, 0, 0x80, 0, 0, 0xaa, 0, 0x38, 0x9b, 0x71];

// Read the declared PCM format before handing bytes to the browser decoder.
// Walk RIFF chunks because recorders may prepend metadata or pad odd chunks.
function wavDuration(bytes) {
  const view = new DataView(bytes);
  const u32 = offset => view.getUint32(offset, true);
  const u16 = offset => view.getUint16(offset, true);
  if (view.byteLength < 44 || u32(0) !== 0x46464952 || u32(8) !== 0x45564157) return 0;
  const end = u32(4) + 8;
  if (end > bytes.byteLength) return 0;
  let frameSize, rate;
  for (let pos = 12; pos + 8 <= end;) {
    const tag = u32(pos), size = u32(pos + 4), start = pos + 8;
    if (start + size > end) return 0;
    if (tag === 0x20746d66) { // fmt
      if (rate || size < 16 || u16(start + 14) !== 16) return 0;
      const format = u16(start);
      if (format === 0xfffe) {
        // WAVEFORMATEXTENSIBLE carries the valid bits and codec in its extension.
        if (size < 40 || u16(start + 16) !== size - 18 || u16(start + 18) !== 16 ||
            !pcmSubtype.every((byte, i) => view.getUint8(start + 24 + i) === byte)) return 0;
      } else if (format !== 1) return 0;
      frameSize = 2 * u16(start + 2);
      rate = u32(start + 4);
      if (![2, 4].includes(frameSize) || u16(start + 12) !== frameSize ||
          !rate || u32(start + 8) !== rate * frameSize) return 0;
    }
    if (tag === 0x61746164) return rate && size % frameSize === 0 ? size / frameSize / rate : 0;
    pos = start + size + (size & 1);
  }
  return 0;
}

export function mountVoiceLab(engine, getPetPreviewUrl, hostHooks = {}) {
  if (hostHooks.isDesktopPet && window.petAPI) return () => {};
  let closed = false, fileVersion = 0, generation = 0;
  let bytes, source, current, timer;
  let checking = false;
  let mode = 'offline', live;
  let health = null, healthRequest = 0, notice = null;
  let memory = null;

  function acceptMemory(next, receipt) {
    if (closed || !next?.permanentMemory || !next.limits || !Array.isArray(next.tasks)) return null;
    // A write can arrive over HTTP and the socket, in either order. Keep its feedback.
    if (memory && memory.writerEpoch === next.writerEpoch &&
        (next.revision < memory.revision || (!receipt && next.revision === memory.revision &&
          next.appliedMemoryRevision === memory.appliedMemoryRevision))) return memory;
    memory = next;
    panel.updateMemory(next, receipt);
    return next;
  }

  async function memoryRequest(path = '', payload) {
    if (closed) return null;
    const base = memory;
    let response, result;
    try {
      response = await fetch('/api/voice/memory' + path, {
        cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(4000),
        ...(payload && {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...payload, baseRevision: base?.revision, updateId: crypto.randomUUID() }),
        }),
      });
      if (response.status === 404) return null;
      result = await response.json();
    } catch (error) {
      // Older bridges can return the SPA shell instead of an API response.
      if (error instanceof TypeError || error instanceof SyntaxError || error.name === 'TimeoutError') return null;
      throw error;
    }
    if (!result) return null;
    if (!response.ok) {
      if (!payload) return null;
      const code = result.code ?? result.error?.code ?? result.error;
      if (code === 'REVISION_CONFLICT') await refreshMemory();
      throw Object.assign(new Error(code), { code, used: result.used, limit: result.limit });
    }
    const next = result.snapshot ?? result;
    // A delayed response from a previous writer cannot undo a socket handoff.
    if (memory !== base && next.writerEpoch !== memory?.writerEpoch) return memory;
    if (memory !== base && next.revision === memory?.revision) next.appliedMemoryRevision = memory.appliedMemoryRevision;
    if (path === '/reset' && next.tasks) {
      return acceptMemory(next, {
        removed: result.removedTasks ?? (base?.tasks.length ?? next.tasks.length) - next.tasks.length,
        kept: result.preservedActiveTasks ?? next.tasks.length,
      });
    }
    return acceptMemory(next, path === '/permanent' ? { saved: true } : null);
  }
  const refreshMemory = () => memoryRequest();
  const savePermanentMemory = text => memoryRequest('/permanent', { text });
  const clearTaskNote = (taskId, slot) => memoryRequest('/note', { taskId, slot, text: null });
  const dismissTask = taskId => memoryRequest('/tasks/' + encodeURIComponent(taskId) + '/dismiss', {});
  const resumeTask = taskId => memoryRequest('/tasks/' + encodeURIComponent(taskId) + '/resume', {});
  const resetMemory = () => memoryRequest('/reset', { includePermanent: true });
  let demoId = hostHooks.getPreferredDemoCharacter?.() === 'ai-claude-work' ? 'ai-claude-work' : 'default';
  const resolveDemoId = async () => {
    if (demoId !== 'default') return demoId;
    try {
      const response = await fetch('/api/agent/status', { cache: 'no-store' });
      const data = response.ok ? await response.json() : null;
      const available = data?.clients?.flatMap(c => c.availableCharacters ?? []) ?? [];
      if (available.includes('ai-claude-work')) demoId = 'ai-claude-work';
    } catch { /* fallback to default in single-pack mode */ }
    return demoId;
  };
  const getTelemetry = () => {
    const snapshot = live?.getTelemetry() ?? { mode, status: 'idle', generation: 0, ackedChunks: 0,
      playedAudioMs: null, evidenceTier: 'unknown', heardText: '', activeTasks: [], lastUsage: null };
    return { ...snapshot, notice, health, memory: structuredClone(memory) };
  };
  const invalidate = () => live?.invalidateCoGaze() ?? false;
  const liveActions = {
    getTelemetry,
    getMemory: () => structuredClone(memory),
    refreshMemory, savePermanentMemory, resetMemory,
    startSimSession: () => startSession('sim'),
    triggerSilentGesture: () => live?.triggerSilentGesture() ?? false,
    triggerBargeIn: () => live?.triggerBargeIn() ?? false,
    reviseTask: spec => live?.reviseTask(spec) ?? false,
    setCoGazeTarget: index => live?.setCoGazeTarget(index) ?? false,
    invalidateCoGaze() {
      window.dispatchEvent(new Event('scroll'));
      invalidate();
    },
    stopSession: () => live?.stop() ?? getTelemetry(),
  };
  const panel = createLabPanel({
    getPetPreviewUrl,
    demoId,
    canSelect: !!hostHooks.selectCharacter,
    canFocus: !!hostHooks.setFocusPoint && !!hostHooks.getViewRevision,
    onMode: selectMode,
    actions: {
      ...liveActions,
      clearTaskNote, dismissTask, resumeTask,
      selectDemo: () => void resolveDemoId().then(id => hostHooks.selectCharacter?.(id)),
      startSession: () => startSession(mode),
      approve: () => live?.approveTask(getTelemetry().activeTasks.find(t => t.status === 'proposed')?.taskId),
      cancel: () => live?.cancelTask(getTelemetry().activeTasks[0]?.taskId),
    },
    onFile: readFile,
    onPlay: play,
    onCut: () => stop('stopped'),
    onCheck: () => task.start(current?.proposal),
    onCancel: () => task.cancel(),
    onClose: close,
  });

  async function refreshHealth() {
    const request = ++healthRequest;
    const result = await readVoiceHealth();
    if (!closed && request === healthRequest) {
      health = result;
      panel.updateLive(getTelemetry());
    }
    return result;
  }
  void refreshHealth();
  void refreshMemory();

  function selectMode(next) {
    if (closed || mode === next) return;
    if (!['idle', 'closed', 'error'].includes(getTelemetry().status)) {
      notice = 'MODE_SWITCH_REQUIRES_STOP';
      panel.updateLive(getTelemetry());
      return;
    }
    notice = null;
    if (current) stop('stopped');
    mode = next;
    live = undefined;
    panel.updateLive(getTelemetry());
  }

  function startSession(next) {
    if (closed || next === 'offline') return false;
    selectMode(next);
    if (next !== mode) return false;
    if (live && !['closed', 'error'].includes(getTelemetry().status)) return live.start();
    if (source) {
      engine.detachDevPcmSource(source);
      source = undefined;
    }
    notice = null;
    let lastMemory;
    const session = createLiveSession({ engine, mode, probeHealth: refreshHealth,
      hostHooks: { getViewportRect: () => document.querySelector('canvas')?.getBoundingClientRect() ?? null, ...hostHooks },
      onChange(snapshot) {
        if (closed || session !== live) return;
        // Audio telemetry repeats the last socket snapshot, even after an HTTP edit.
        const next = snapshot.memory;
        if (next && (next.revision !== lastMemory?.revision || next.writerEpoch !== lastMemory?.writerEpoch)) {
          lastMemory = next;
          acceptMemory(next);
        }
        if (['closing', 'closed', 'error'].includes(snapshot.status)) notice = null;
        panel.updateLive({ ...snapshot, notice, health });
        if (snapshot.status === 'closed' || snapshot.status === 'error') {
          void refreshHealth();
          void refreshMemory();
        }
      },
    });
    live = session;
    return session.start();
  }
  const task = createLocalRigTask({
    onEvent(event) {
      if (closed) return;
      switch (event.type) {
        case 'task-proposed':
          // Approval belongs to this playback. An accepted check can finish independently.
          if (!current || checking) return;
          current.proposal = event.proposal;
          panel.update({ proposed: true });
          break;
        case 'task-started':
          checking = true;
          if (current) current.proposal = undefined;
          panel.update({ task: 'checking', proposed: false, total: 0, checked: 0, bytes: 0 });
          break;
        case 'task-progress': panel.update({ checked: event.checked, total: event.total }); break;
        case 'task-retired': checking = false; panel.update({ task: 'cancelled' }); break;
        case 'task-failed': checking = false; panel.update({ task: 'failed' }); break;
        case 'task-completed': checking = false; panel.update({ task: 'done', bytes: event.result.bytes }); break;
      }
    },
  });

  async function readFile(file) {
    const version = ++fileVersion;
    bytes = undefined;
    if (!file) return panel.update({ phase: 'empty', name: '', duration: 0, rate: 0, error: '' });
    panel.update({ phase: 'reading', name: file.name, duration: 0, rate: 0, error: '' });
    try {
      const data = file.size <= 24 * 1024 * 1024 && await file.arrayBuffer();
      if (closed || version !== fileVersion) return;
      const duration = data && wavDuration(data);
      if (!duration || duration > 60) return panel.update({ phase: 'error', error: 'file' });
      bytes = data;
      panel.update({ phase: 'ready', duration });
    } catch (error) {
      if (!closed && version === fileVersion) panel.update({ phase: 'error', error: 'read' });
      console.error('Local WAV read failed', error);
    }
  }

  function stop(phase, error = '') {
    const run = current;
    if (!run) return;
    current = undefined;
    clearTimeout(timer);
    run.status.abort();
    run.player?.dispose();
    if (!closed) panel.update({ phase, error, level: 0, proposed: false });
  }

  async function play(rate) {
    if (closed || current || mode !== 'offline') return;
    if (source?.ctx.state === 'closed') {
      engine.detachDevPcmSource(source);
      source = undefined;
    }
    const run = current = { id: ++generation, status: new AbortController() };
    panel.update({ phase: 'playing', rate, error: '' });
    try {
      source ??= engine.attachDevPcmSource((ctx, owns) => ({
        ctx, owns,
        sample: () => current?.player?.sample() ?? null,
        cancel: () => stop('interrupted'),
      }));
      if (!source.owns()) return stop('error', 'owner');
      // Resume on the button's user activation, never when merely choosing a file.
      const [, decoded, busy] = await Promise.all([
        source.ctx.resume(),
        bytes ? new OfflineAudioContext(1, 1, rate).decodeAudioData(bytes.slice(0)) : testSignal(rate),
        hasPendingAudio(run.status),
      ]);
      if (current !== run) return;
      if (busy) return stop('error', 'owner');
      if (decoded.duration > 60 || !decoded.length || decoded.numberOfChannels > 2) {
        return stop('error', 'file');
      }
      const player = run.player = createVoiceReplay(source.ctx, source.owns, {
        sampleRate: rate, onTask: task.onTask,
      });
      if (!player.begin(run.id)) return stop('error', 'owner');
      const left = decoded.getChannelData(0);
      const right = decoded.numberOfChannels === 2 ? decoded.getChannelData(1) : left;
      let offset = 0, sequence = 0;
      // Use the actual audio clock for queue depth. UI refreshes do not advance playback.
      function pump() {
        if (current !== run) return;
        const out = player.observe();
        if (out.terminal?.generation === run.id) {
          stop(out.terminal.kind === 'drained' ? 'finished' : 'interrupted');
          return;
        }
        panel.update({ level: out.rms });
        // File playback can pre-schedule a second of audio for throttled tabs.
        // Stay under the 1.5 s queue limit. A missed deadline is an interruption.
        if (offset < left.length && offset && out.nextStart < out.clock) return stop('interrupted');
        let ahead = out.nextStart - out.clock;
        while (offset < left.length && ahead < 1.3) {
          const block = new Int16Array(Math.min(rate / 10, left.length - offset));
          for (let i = 0; i < block.length; i++, offset++) {
            block[i] = Math.min(32767, Math.max(-32768, Math.round((left[offset] + right[offset]) * 16384)));
          }
          const queued = player.append(run.id, sequence++, block);
          if (!queued || queued.underflow) return stop('interrupted');
          ahead = queued.end - out.clock;
          if (offset === left.length && !player.end(run.id)) return stop('interrupted');
        }
        timer = setTimeout(pump, 40);
      }
      pump();
    } catch (error) {
      if (current !== run) return;
      stop('error', error.name === 'EncodingError' ? 'file' : 'audio');
      console.error('Offline playback failed', error);
    }
  }

  function close() {
    if (closed) return;
    closed = true;
    window.removeEventListener('pagehide', close);
    window.removeEventListener('scroll', invalidate);
    window.removeEventListener('resize', invalidate);
    if (window.__live2dVoiceLab === liveActions) delete window.__live2dVoiceLab;
    void live?.stop();
    stop('stopped');
    bytes = undefined;
    if (source) engine.detachDevPcmSource(source);
    void task.close();
    panel.destroy();
  }
  if (import.meta.env.DEV) window.__live2dVoiceLab = liveActions;
  window.addEventListener('scroll', invalidate);
  window.addEventListener('resize', invalidate);
  window.addEventListener('pagehide', close);
  return close;
}
