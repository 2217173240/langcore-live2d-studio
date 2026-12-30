/**
 * Local continuous PCM output trial, deliberately not a model/GCP adapter.
 * One owner + one explicit generation + ordered fixed-format PCM16 chunks.
 * The real render clock is Web Audio, not an estimated server-side timer.
 */
import { decodeAudioFrame, pcmFormat } from './provider-audio.mjs';
import { PlayoutLedger, deviceOutputFrame } from './playout-ledger.mjs';
const MAX_AHEAD_SEC = 1.5;
const MAX_NODES = 96;
const START_LEAD_SEC = 0.035;

export function createPcmPlayout(ctx, ownsOutput, { maxAheadSec = MAX_AHEAD_SEC, sampleRate = 24000 } = {}) {
  const rate = pcmFormat(sampleRate).rate;
  const maxChunkFrames = rate / 4;
  if (!Number.isFinite(maxAheadSec) || maxAheadSec <= START_LEAD_SEC || maxAheadSec > MAX_AHEAD_SEC) {
    throw new RangeError('Invalid experimental PCM queue limit');
  }
  const analyser = ctx.createAnalyser();
  analyser.fftSize = 2048;
  analyser.connect(ctx.destination);
  const window = new Float32Array(analyser.fftSize);
  let active = null;
  let disposed = false;
  let lastGeneration = -1;
  let lastTerminal = null;

  function readRms(source = analyser) {
    source.getFloatTimeDomainData(window);
    let total = 0;
    for (const x of window) total += x * x;
    return Math.sqrt(total / window.length);
  }
  // A suspended audio clock freezes both the scheduled tail and the analyser.
  // Retire live media even when the renderer is hidden and no frames are sampled.
  function onStateChange() {
    if (ctx.state !== 'running') cancel();
  }
  function disconnect(turn) {
    ctx.removeEventListener('statechange', onStateChange);
    turn.gain.disconnect();
    turn.analyser.disconnect();
  }
  function cancel() {
    const turn = active;
    if (!turn) return null;
    active = null; // isolate late chunks and ended callbacks BEFORE touching the graph
    const at = ctx.currentTime;
    // Mute the generation bus immediately, even if stop()/onended is delayed.
    turn.gain.gain.setValueAtTime(0, at);
    disconnect(turn);
    for (const node of turn.nodes) {
      node.onended = null;
      node.stop(at);
      node.disconnect();
    }
    const discardedNodes = turn.nodes.size;
    turn.nodes.clear();
    lastTerminal = { generation: turn.generation, kind: 'cut', at, discardedNodes };
    return lastTerminal;
  }
  function begin(generation) {
    if (disposed || !ownsOutput() || ctx.state !== 'running' || !Number.isSafeInteger(generation)
        || generation <= lastGeneration) return false;
    cancel();
    const gain = ctx.createGain();
    // Each generation starts with a fresh analysis window, so residual history
    // from a previous bus never drives that generation's mouth.
    const generationAnalyser = ctx.createAnalyser();
    generationAnalyser.fftSize = analyser.fftSize;
    gain.connect(generationAnalyser);
    generationAnalyser.connect(analyser);
    lastGeneration = generation;
    active = { generation, gain, analyser: generationAnalyser, nodes: new Set(), nextSequence: 0, nextStart: 0,
      sealed: false, gaps: 0 };
    ctx.addEventListener('statechange', onStateChange);
    return true;
  }
  function currentTurn() {
    if (disposed || !ownsOutput() || ctx.state !== 'running') cancel();
    return active;
  }
  function checkDrained(turn) {
    if (active !== turn || !turn.sealed || turn.nodes.size > 0) return;
    disconnect(turn);
    active = null;
    lastTerminal = { generation: turn.generation, kind: 'drained',
      at: ctx.currentTime, discardedNodes: 0 };
  }
  function append(generation, sequence, pcm16) {
    const turn = currentTurn();
    if (!turn || generation !== turn.generation || turn.sealed || sequence !== turn.nextSequence
      || !(pcm16 instanceof Int16Array) || !pcm16.length || pcm16.length > maxChunkFrames) return false;
    const duration = pcm16.length / rate;
    const now = ctx.currentTime;
    // Preserve contiguous starts while there is buffered media. Underflow is a
    // reported gap, not filled by claiming the unsent samples were rendered.
    const underflow = turn.nextSequence > 0 && turn.nextStart < now;
    const start = turn.nextSequence === 0 || underflow
      ? now + START_LEAD_SEC : turn.nextStart;
    if (turn.nodes.size >= MAX_NODES || start + duration - now > maxAheadSec) return false;
    const buffer = ctx.createBuffer(1, pcm16.length, rate);
    const f32 = buffer.getChannelData(0);
    for (let i = 0; i < pcm16.length; i++) f32[i] = pcm16[i] / 32768;
    const node = ctx.createBufferSource();
    node.buffer = buffer;
    node.connect(turn.gain);
    turn.nodes.add(node);
    node.onended = () => {
      node.disconnect();
      if (active !== turn) return;
      turn.nodes.delete(node);
      checkDrained(turn);
    };
    node.start(start);
    if (underflow) turn.gaps++;
    turn.nextStart = start + duration;
    turn.nextSequence++;
    return { start, end: turn.nextStart, sequence, underflow };
  }
  function end(generation) {
    const turn = currentTurn();
    if (!turn || generation !== turn.generation || turn.sealed) return false;
    turn.sealed = true; // input end is NOT playout complete
    checkDrained(turn);
    return true;
  }
  return {
    sampleRate: rate,
    resume() {
      // The suspend promise can settle before the statechange event is delivered.
      if (ctx.state !== 'running') cancel();
      return ctx.resume();
    },
    begin,
    append,
    end,
    cancel,
    dispose() {
      if (disposed) return;
      cancel();
      disposed = true;
      analyser.disconnect();
    },
    sample() {
      const turn = currentTurn();
      return turn ? { generation: turn.generation, rms: readRms(turn.analyser) } : null;
    },
    observe() {
      return {
        clock: ctx.currentTime,
        sampleRate: rate,
        state: ctx.state,
        owner: ownsOutput(),
        rms: readRms(), // real post-gate Web Audio samples; NOT a physical speaker
        activeGeneration: active?.generation ?? null,
        queuedNodes: active?.nodes.size ?? 0,
        nextSequence: active?.nextSequence ?? null,
        nextStart: active?.nextStart ?? null,
        sealed: active?.sealed ?? null,
        gaps: active?.gaps ?? null,
        terminal: lastTerminal,
      };
    },
  };
}

// BufferSource 兼容路径只在音频时钟越过排程区间后记账。onended 负责唤醒，
// 设备时钟落后时继续采样，回执不依赖 UI 的刷新频率。
function createBufferSink(ctx, report) {
  const rate = ctx.sampleRate;
  const queue = [];
  const analyser = ctx.createAnalyser?.();
  const window = analyser && new Float32Array(analyser.fftSize);
  analyser?.connect(ctx.destination);
  let timer, tail = 0;
  const now = () => deviceOutputFrame({ contextTime: ctx.currentTime }, rate) ?? 0;

  function collect() {
    const renderedThrough = now();
    const spans = [];
    while (queue.length && renderedThrough > queue[0].through) {
      const item = queue[0];
      const { start, end, sourceRate, chunkId, sourceFrames, through, offset } = item;
      const until = Math.min(end, renderedThrough);
      const consumed = Math.min(sourceFrames, Math.floor((until - start) * sourceRate / rate));
      if (consumed > offset) {
        spans.push({ chunkId, sourceRate, sourceOffset: offset, sourceFrames: consumed - offset,
          outputStartFrame: through, outputEndFrame: until, phase: (through - start) * sourceRate % rate });
      }
      item.through = until;
      item.offset = consumed;
      if (until < end) break;
      queue.shift();
      item.node.disconnect();
    }
    let energy = 0;
    if (analyser) {
      analyser.getFloatTimeDomainData(window);
      for (const x of window) energy += x * x;
    }
    return { spans, renderedThrough, rms: analyser ? Math.sqrt(energy / window.length) : 0 };
  }

  return {
    collect,
    append({ samples, sourceRate, chunkId }) {
      const buffer = ctx.createBuffer(1, samples.length, sourceRate);
      const out = buffer.getChannelData(0);
      const scale = samples instanceof Int16Array ? 1 / 32768 : 1;
      for (let i = 0; i < samples.length; i++) out[i] = samples[i] * scale;
      const node = ctx.createBufferSource();
      node.buffer = buffer;
      node.connect(analyser ?? ctx.destination);
      const start = tail > now() ? tail : now() + Math.ceil(START_LEAD_SEC * rate);
      tail = start + Math.ceil(samples.length * rate / sourceRate);
      queue.push({ node, start, end: tail, through: start, offset: 0, sourceRate, chunkId,
        sourceFrames: samples.length });
      node.onended = report;
      node.start(start / rate);
      timer ??= setInterval(report, 20);
      timer.unref?.();
    },
    close() {
      clearInterval(timer);
      for (const { node } of queue) {
        node.onended = null;
        node.stop(ctx.currentTime);
        node.disconnect();
      }
      queue.length = 0;
      analyser?.disconnect();
    },
  };
}

function scheduleTimeout(callback, delay) {
  const timer = setTimeout(callback, delay);
  return () => clearTimeout(timer);
}

// startTurn 接受完整的六元身份，appendChunk 按原始块接收 samples 或带编码的 bytes。
// hardCut 同步关闸，返回的 Promise 在音频线程报告切点或证据丢失后结束。
export async function createWorkletPcmPlayout(ctx, {
  maxQueuedSec = MAX_AHEAD_SEC, ownsOutput = () => true, onReceipt,
  scheduleCheck = globalThis.window?.petAPI?.schedulePlaybackCheck ?? scheduleTimeout,
} = {}) {
  const outputRate = ctx.sampleRate;
  if (!Number.isSafeInteger(outputRate) || outputRate <= 0 || !Number.isFinite(maxQueuedSec)
    || maxQueuedSec <= 0 || maxQueuedSec > MAX_AHEAD_SEC) throw new RangeError('Invalid PCM queue or rate');
  const worklet = ctx.audioWorklet;
  const device = typeof ctx.getOutputTimestamp === 'function';
  if (worklet) await worklet.addModule(new URL('./pcm-sink.worklet.mjs', import.meta.url));
  const listeners = new Set(onReceipt ? [onReceipt] : []);
  const budget = Math.floor(48000 * maxQueuedSec);
  let active = null, last = null, disposed = false;
  const running = () => (!ctx.state || ctx.state === 'running') && ownsOutput();

  function finish(turn, receipt) {
    if (receipt.type !== 'chunkCompleted') {
      turn.cancelCheck?.();
      if (turn.node) {
        // 空轮、正常播完和异常终止也要让 process 返回 false。
        if (!turn.cut) turn.node.port.postMessage({ type: 'cut', generation: turn.generation });
        turn.node.port.onmessage = null;
        turn.node.port.onmessageerror = null;
        turn.node.onprocessorerror = null;
        turn.node.port.close();
        turn.node.disconnect();
      }
      turn.fallback?.close();
      turn.rms = turn.ticks = 0;
      active = null;
      turn.resolveCut?.(receipt);
    }
    for (const listener of listeners) listener(receipt);
  }

  function lost(turn) {
    if (turn === active) turn.ledger.stop(turn.generation, null);
  }

  function project(turn, cut) {
    const { ledger, generation } = turn;
    const { renderedThrough, position } = ledger.getSnapshot();
    const frame = device ? deviceOutputFrame(ctx.getOutputTimestamp?.(), outputRate) : renderedThrough;
    const evidence = device ? 'deviceEstimated' : 'rendered';
    if (cut) {
      turn.cut = cut;
      const boundary = Math.min(cut.stopOutputFrame, renderedThrough);
      if (frame === null && boundary > 0 && turn.started) return lost(turn);
      ledger.stop(generation, Math.min(boundary, Math.max(position, frame ?? 0)), frame === null ? 'rendered' : evidence);
    } else if (frame !== null) {
      ledger.advance(frame, evidence);
    }
  }

  function report(turn, data) {
    if (active !== turn || (data.generation !== undefined && data.generation !== turn.generation)) return;
    if (data.type === 'rejected') return lost(turn);
    if (data.type === 'cut') return project(turn, data);
    for (const span of data.spans) {
      if (!turn.ledger.recordRenderedSpan(span)) return lost(turn);
      turn.started = true;
      turn.ticks -= span.sourceFrames * (48000 / span.sourceRate);
    }
    if (!turn.ledger.recordRenderedThrough(data.renderedThrough)) return lost(turn);
    turn.underrunFrames += data.underrunFrames ?? 0;
    turn.rms = data.rms;
    if (data.cut || !turn.cutting) project(turn, data.cut);
  }

  function refresh() {
    const turn = active;
    if (!turn || turn.cutting) return;
    if (!running()) void hardCut(turn.generation);
    else if (turn.fallback) report(turn, turn.fallback.collect());
  }

  function startTurn(identity) {
    if (disposed || active || !running() || identity.generation <= (last?.generation ?? -1)) return false;
    const turn = { generation: identity.generation, ticks: 0, rms: 0, underrunFrames: 0 };
    turn.ledger = new PlayoutLedger({ ...identity, outputRate, onReceipt: event => finish(turn, event) });
    if (worklet) {
      const node = turn.node = new AudioWorkletNode(ctx, 'live2d-pcm-sink', {
        numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [1],
        processorOptions: { generation: turn.generation, maxQueuedSec },
      });
      node.port.onmessage = ({ data }) => {
        if (!running() && !turn.cutting) void hardCut(turn.generation);
        report(turn, data);
      };
      node.port.onmessageerror = node.onprocessorerror = () => lost(turn);
      node.connect(ctx.destination);
    } else {
      turn.fallback = createBufferSink(ctx, () => {
        if (active === turn) refresh();
      });
    }
    active = last = turn;
    return true;
  }

  function appendChunk(data) {
    refresh();
    const turn = active;
    if (!turn || turn.cutting || data.generation !== turn.generation || !turn.ledger.matches(data)
      || (data.channels !== undefined && data.channels !== 1)) return false;
    const { sourceRate, chunkId } = data;
    const samples = data.samples ?? decodeAudioFrame({ ...data, rate: sourceRate, channels: data.channels ?? 1,
      maxBytes: budget * 4 });
    if (![16000, 24000, 48000].includes(sourceRate) || !samples?.length
      || !(samples instanceof Int16Array || samples instanceof Float32Array)
      || (samples instanceof Float32Array && !samples.every(Number.isFinite))) return false;
    if (!turn.ledger.registerChunk({ ...data, sourceFrames: samples.length })) return false;
    turn.ticks += samples.length * (48000 / sourceRate);
    if (turn.ticks > budget) {
      void hardCut(turn.generation);
      return false;
    }
    if (turn.node) {
      const copy = samples.slice();
      turn.node.port.postMessage({ type: 'append', generation: turn.generation, token: data.token ?? chunkId,
        sourceRate, chunkId, samples: copy }, [copy.buffer]);
    } else {
      turn.fallback.append({ sourceRate, chunkId, samples });
    }
    return true;
  }

  function hardCut(generation = last?.generation) {
    const turn = last;
    if (!turn || generation !== turn.generation) return Promise.resolve(null);
    if (turn.cutting) return turn.cutting;
    if (!active) return Promise.resolve(null);
    turn.cutting = new Promise(resolve => { turn.resolveCut = resolve; });
    turn.rms = 0;
    if (turn.node) {
      const cutStartedAt = performance.now();
      turn.node.parameters.get('gate').setValueAtTime(0, ctx.currentTime);
      turn.node.port.postMessage({ type: 'cut', generation });
      // 后台限流可能推迟切点回执。只补查一次，且从关闸时开始计时。
      turn.cancelCheck = scheduleCheck(() => {
        if (active !== turn) return;
        const remaining = 1000 - (performance.now() - cutStartedAt);
        if (globalThis.document?.hidden && remaining > 0) {
          turn.cancelCheck = scheduleCheck(() => lost(turn), remaining);
        } else lost(turn);
      }, 250);
    } else {
      const data = turn.fallback.collect();
      report(turn, { ...data, cut: { stopOutputFrame: data.renderedThrough } });
    }
    return turn.cutting;
  }

  ctx.addEventListener?.('statechange', refresh);
  return {
    startTurn, appendChunk, hardCut,
    markAudioDone(generation = active?.generation) {
      refresh();
      return active && !active.cutting ? active.ledger.markAudioDone(generation) : false;
    },
    sampleMouth() {
      refresh();
      return active && !active.cutting ? { generation: active.generation, rms: active.rms } : null;
    },
    onReceipt(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getSnapshot() {
      refresh();
      return last && { ...last.ledger.getSnapshot(), queuedSec: last.ticks / 48000,
        underrunFrames: last.underrunFrames, cut: last.cut ?? null };
    },
    async dispose() {
      disposed = true;
      ctx.removeEventListener?.('statechange', refresh);
      await hardCut();
      listeners.clear();
    },
  };
}
