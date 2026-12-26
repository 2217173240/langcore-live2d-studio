/**
 * Local continuous PCM output trial, deliberately not a model/GCP adapter.
 * One owner + one explicit generation + ordered fixed-format PCM16 chunks.
 * The real render clock is Web Audio, not an estimated server-side timer.
 */
import { pcmFormat } from './provider-audio.mjs';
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
