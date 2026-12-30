import { decodeAudioFrame } from './provider-audio.mjs';

// 支持的三种源采样率都整除 48 kHz，可按整数时长限制混合队列。
const TICKS = 48000;

export function createPcmRingEngine({ outputRate, maxQueuedSec = 1.5, generation }) {
  if (!Number.isSafeInteger(outputRate) || outputRate <= 0 || !Number.isFinite(maxQueuedSec)
    || maxQueuedSec <= 0 || maxQueuedSec > 1.5) throw new RangeError('Invalid PCM ring configuration');
  const ring = new Float32Array(Math.floor(TICKS * maxQueuedSec));
  const queue = [];
  let read = 0, length = 0, ticks = 0, phase = 0, previousRate;
  let renderedThrough = 0, underruns = 0, stopped = null;

  function appendChunk(data) {
    const { chunkId, token, sourceRate, sourceOffset = 0 } = data;
    if (stopped || !Number.isSafeInteger(data.generation) || data.generation < 0
      || (generation !== undefined && data.generation !== generation)
      || ![16000, 24000, 48000].includes(sourceRate) || !Number.isSafeInteger(sourceOffset)
      || (data.channels !== undefined && data.channels !== 1)
      || sourceOffset < 0 || typeof chunkId !== 'string' || !chunkId.length || token == null) return false;
    const samples = data.samples ?? decodeAudioFrame({ ...data, rate: sourceRate, channels: 1,
      maxBytes: ring.length * 4 });
    if (!(samples instanceof Int16Array || samples instanceof Float32Array) || !samples.length) return false;
    const duration = samples.length * (TICKS / sourceRate);
    if (ticks + duration > ring.length) return false;
    const scale = samples instanceof Int16Array ? 1 / 32768 : 1;
    let write = (read + length) % ring.length;
    for (let i = 0; i < samples.length; i++) {
      if (!Number.isFinite(samples[i])) return false;
      ring[write] = samples[i] * scale;
      if (++write === ring.length) write = 0;
    }
    generation = data.generation;
    queue.push({ token, chunkId, sourceRate, sourceOffset, sourceFrames: samples.length });
    ticks += duration;
    length += samples.length;
    return true;
  }

  function cut(expectedGeneration) {
    if (generation !== expectedGeneration) return null;
    if (stopped) return stopped;
    stopped = { type: 'cut', generation, stopOutputFrame: renderedThrough, discardedSpans: queue.splice(0) };
    ticks = length = phase = 0;
    return stopped;
  }

  // gate 为 a-rate AudioParam。单值作用于整个 quantum，逐帧值可在块内精确关闸。
  function render(output, outputStartFrame = renderedThrough, gate) {
    output.fill(0);
    const spans = [];
    let part = queue[0], start = outputStartFrame, startPhase = phase;
    let initialFrames = part?.sourceFrames;
    let energy = 0, underrunFrames = 0, i = 0;
    if (part && part.sourceRate !== previousRate) startPhase = phase = 0;

    function flush(end) {
      const consumed = initialFrames - part.sourceFrames;
      if (consumed) {
        spans.push({ generation, token: part.token, chunkId: part.chunkId, sourceRate: part.sourceRate,
          sourceOffset: part.sourceOffset, sourceFrames: consumed, phase: startPhase,
          outputStartFrame: start, outputEndFrame: end });
        part.sourceOffset += consumed;
      }
    }

    for (; i < output.length && !stopped; i++) {
      if (gate && gate[gate.length === 1 ? 0 : i] <= 0) break;
      if (!part) {
        underrunFrames++;
        phase = 0;
        continue;
      }
      const rate = previousRate = part.sourceRate;
      const a = ring[read];
      const b = part.sourceFrames > 1 || queue[1]?.sourceRate === rate ? ring[(read + 1) % ring.length] : a;
      output[i] = a + (b - a) * phase / outputRate;
      energy += output[i] ** 2;
      phase += rate;
      while (phase >= outputRate && part) {
        const count = Math.min(part.sourceFrames, Math.floor(phase / outputRate));
        read = (read + count) % ring.length;
        phase -= count * outputRate;
        length -= count;
        ticks -= count * (TICKS / rate);
        part.sourceFrames -= count;
        if (part.sourceFrames) break;
        const end = outputStartFrame + i + 1;
        flush(end);
        queue.shift();
        part = queue[0];
        initialFrames = part?.sourceFrames;
        if (part && part.sourceRate !== rate) phase = 0;
        if (!part && phase >= outputRate) phase = 0;
        // 同一设备帧可能还消费了下一块的一个或多个源帧。
        const shared = phase >= outputRate;
        start = shared ? end - 1 : end;
        startPhase = shared ? phase - rate : phase;
      }
    }
    if (part) flush(outputStartFrame + i);
    if (!stopped) renderedThrough = outputStartFrame + i;
    if (!stopped && i < output.length) cut(generation);
    underruns += underrunFrames;
    return { type: 'rendered', generation, spans, renderedThrough, underrunFrames,
      rms: output.length ? Math.sqrt(energy / output.length) : 0, cut: stopped };
  }

  return {
    appendChunk, render, cut,
    getSnapshot: () => ({ generation, renderedThrough, queuedFrames: length, queuedSec: ticks / TICKS,
      underrunFrames: underruns, stopped }),
  };
}

if (typeof registerProcessor === 'function') {
  registerProcessor('live2d-pcm-sink', class extends AudioWorkletProcessor {
    static get parameterDescriptors() {
      return [{ name: 'gate', defaultValue: 1, minValue: 0, maxValue: 1, automationRate: 'a-rate' }];
    }

    constructor({ processorOptions }) {
      super();
      this.engine = createPcmRingEngine({ ...processorOptions, outputRate: sampleRate });
      this.port.onmessage = ({ data }) => {
        if (data.type === 'cut') {
          const result = this.engine.cut(data.generation);
          if (result) this.port.postMessage(result);
        } else if (data.type === 'append' && !this.engine.appendChunk(data)) {
          this.port.postMessage({ type: 'rejected', generation: data.generation });
        }
      };
    }

    process(_inputs, outputs, parameters) {
      const result = this.engine.render(outputs[0][0], currentFrame, parameters.gate);
      this.port.postMessage(result);
      return !result.cut;
    }
  });
}
