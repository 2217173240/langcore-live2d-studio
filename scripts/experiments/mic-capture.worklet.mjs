const MIC_RATE = 16000;
const PACKET_FRAMES = 320;

// 对称 Blackman 窗低通。群延迟以输入帧计，启动时历史样本补零。
function lowPass(inputRate, targetRate, delay) {
  const taps = new Float64Array(2 * delay + 1);
  const cutoff = 0.44 * Math.min(1, targetRate / inputRate);
  let sum = 0;
  for (let i = 0; i < taps.length; i++) {
    const x = i - delay;
    const angle = Math.PI * i / delay;
    const window = 0.42 - 0.5 * Math.cos(angle) + 0.08 * Math.cos(2 * angle);
    taps[i] = window * (x ? Math.sin(2 * Math.PI * cutoff * x) / (Math.PI * x) : 2 * cutoff);
    sum += taps[i];
  }
  return taps.map(value => value / sum);
}

export function createLinearAntiAliasResampler(inputRate, targetRate = MIC_RATE) {
  if (![inputRate, targetRate].every(rate => Number.isSafeInteger(rate) && rate > 0))
    throw new RangeError('Invalid resampling rate');
  const delayFrames = 31;
  const taps = lowPass(inputRate, targetRate, delayFrames);
  const history = new Float32Array(taps.length * 2);
  let phase = 0, cursor = 0, previous = 0;
  return {
    delayFrames,
    process(input) {
      const out = new Float32Array(Math.floor((phase + input.length * targetRate) / inputRate));
      let index = 0;
      for (let i = 0; i < input.length; i++) {
        if (!cursor) cursor = taps.length;
        cursor--;
        history[cursor] = history[cursor + taps.length] = input[i];
        let filtered = 0;
        for (let j = 0; j < taps.length; j++) filtered += history[cursor + j] * taps[j];
        // 整数余数跨渲染块传递，仅在插值时换算成小数。
        phase += targetRate;
        while (phase >= inputRate) {
          phase -= inputRate;
          out[index++] = filtered + (previous - filtered) * phase / targetRate;
        }
        previous = filtered;
      }
      return out;
    },
  };
}

// inputFrame 和 droppedFrames 都采用输入设备时钟。断流时丢弃未满包并重置滤波历史。
export function createMicCapture(inputRate, onChunk) {
  let resampler = createLinearAntiAliasResampler(inputRate);
  let nextFrame, origin, seq = 0, droppedFrames = 0, emitted = 0;
  let mono = new Float32Array(128);
  let pcm = new Int16Array(PACKET_FRAMES), view = new DataView(pcm.buffer);
  let used = 0, energy = 0;
  return {
    process(channels, inputFrame = nextFrame ?? 0) {
      const length = channels[0]?.length;
      if (!length) return;
      if (inputFrame !== nextFrame) {
        if (nextFrame !== undefined) {
          droppedFrames += Math.max(0, inputFrame - (origin + Math.floor(emitted * inputRate / MIC_RATE)));
          resampler = createLinearAntiAliasResampler(inputRate);
        }
        origin = inputFrame;
        emitted = used = energy = 0;
      }
      nextFrame = inputFrame + length;
      if (mono.length !== length) mono = new Float32Array(length);
      mono.fill(0);
      for (const channel of channels) {
        for (let i = 0; i < length; i++) mono[i] += channel[i] / channels.length;
      }
      const samples = resampler.process(mono);
      for (let i = 0; i < samples.length; i++) {
        const value = Math.max(-32768, Math.min(32767, Math.round(samples[i] * 32768)));
        view.setInt16(used++ * 2, value, true);
        energy += (value / 32768) ** 2;
        if (used !== PACKET_FRAMES) continue;
        onChunk({ seq: seq++, inputFrame: origin + Math.floor(emitted * inputRate / MIC_RATE),
          droppedFrames, rms: Math.sqrt(energy / PACKET_FRAMES), pcm });
        emitted += PACKET_FRAMES;
        used = energy = 0;
        pcm = new Int16Array(PACKET_FRAMES);
        view = new DataView(pcm.buffer);
      }
    },
  };
}

if (typeof registerProcessor === 'function') {
  registerProcessor('live2d-mic-capture', class extends AudioWorkletProcessor {
    constructor() {
      super();
      this.capture = createMicCapture(sampleRate, chunk => this.port.postMessage(chunk, [chunk.pcm.buffer]));
    }

    // 采集节点以 numberOfOutputs: 0 创建，麦克风只进入消息端口。
    process(inputs) {
      this.capture.process(inputs[0], currentFrame);
      return true;
    }
  });
}
