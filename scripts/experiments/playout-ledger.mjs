// 每个 ledger 只属于一轮输出。所有帧区间均为左闭右开，时钟单位为设备帧。
const frame = value => Number.isSafeInteger(value) && value >= 0;
const id = value => typeof value === 'string' && value.length > 0;
const tiers = ['rendered', 'deviceEstimated', 'acousticMeasured'];

export class PlayoutLedger {
  #chunks = [];
  #ids = new Set();
  #renderIndex = 0;
  #acked = 0;
  #renderedThrough = 0;
  #position = 0;
  #evidence = 'rendered';
  #clockLost = false;
  #audioDone = false;
  #terminal = null;
  #emit;
  #outbox = [];
  #dispatching = false;
  #identity;
  #outputRate;

  constructor({ sessionId, connectionEpoch, leaseEpoch, generation, runId, turnId,
    outputRate = 48000, onReceipt = () => {} }) {
    if (![sessionId, runId, turnId].every(id) || ![connectionEpoch, leaseEpoch, generation].every(frame)
      || !frame(outputRate) || !outputRate) throw new RangeError('Invalid playout identity or rate');
    this.#identity = { sessionId, connectionEpoch, leaseEpoch, generation, runId, turnId };
    this.#outputRate = outputRate;
    this.#emit = onReceipt;
  }

  matches(data) {
    return Object.keys(this.#identity).every(key => !(key in data) || data[key] === this.#identity[key]);
  }

  registerChunk(data) {
    const { chunkId, sourceRate, sourceFrames, seq = this.#chunks.length } = data;
    if (this.#terminal || this.#audioDone || !this.matches(data) || !id(chunkId)
      || this.#ids.has(chunkId) || seq !== this.#chunks.length
      || !frame(sourceRate) || !sourceRate || !frame(sourceFrames) || !sourceFrames) return false;
    const chunk = { chunkId, sourceRate, sourceFrames, seq, rendered: 0, spans: [] };
    this.#ids.add(chunkId);
    this.#chunks.push(chunk);
    return true;
  }

  recordRenderedSpan(data) {
    const { chunkId, sourceOffset, sourceFrames, outputStartFrame, outputEndFrame, phase } = data;
    const chunk = this.#chunks[this.#renderIndex];
    // 降采样可能在同一设备帧内跨过两个原始块的边界。
    const sharedFrame = phase < 0 && outputStartFrame + 1 === this.#renderedThrough;
    if (this.#terminal || !this.matches(data) || !chunk || chunk.chunkId !== chunkId
      || (data.sourceRate !== undefined && data.sourceRate !== chunk.sourceRate)
      || (data.seq !== undefined && data.seq !== chunk.seq)
      || sourceOffset !== chunk.rendered || !frame(sourceFrames) || !sourceFrames
      || sourceOffset + sourceFrames > chunk.sourceFrames
      || !frame(outputStartFrame) || !frame(outputEndFrame) || outputEndFrame <= outputStartFrame
      || (outputStartFrame < this.#renderedThrough && !sharedFrame)
      || (phase !== undefined && !Number.isSafeInteger(phase))) return false;
    chunk.spans.push({ sourceOffset, sourceFrames, outputStartFrame, outputEndFrame, phase });
    chunk.rendered += sourceFrames;
    if (chunk.rendered === chunk.sourceFrames) this.#renderIndex++;
    this.#renderedThrough = outputEndFrame;
    return true;
  }

  // 欠载只推进渲染时钟。源音频中的静音照常通过 recordRenderedSpan 记账。
  recordRenderedThrough(outputFrame) {
    if (this.#terminal || !frame(outputFrame) || outputFrame < this.#renderedThrough) return false;
    this.#renderedThrough = outputFrame;
    return true;
  }

  #consumed(chunk) {
    if (!chunk) return 0;
    for (const span of chunk.spans) {
      const { outputStartFrame, outputEndFrame, sourceOffset, sourceFrames, phase } = span;
      if (this.#position >= outputEndFrame) continue;
      if (this.#position <= outputStartFrame) return sourceOffset;
      const elapsed = this.#position - outputStartFrame;
      // worklet 提供区间起点的相位余数，跨 quantum 保留分数帧。
      const count = phase === undefined
        ? Math.floor(elapsed * sourceFrames / (outputEndFrame - outputStartFrame))
        : Math.floor((elapsed * chunk.sourceRate + phase) / this.#outputRate);
      return sourceOffset + Math.min(sourceFrames, Math.max(0, count));
    }
    return chunk.rendered;
  }

  #receipt(type, fields) {
    return Object.freeze({ type, ...this.#identity, evidence: this.#evidence, ...fields });
  }

  #flush(stopping) {
    while (this.#acked < this.#renderIndex) {
      const chunk = this.#chunks[this.#acked];
      if (chunk.spans.at(-1).outputEndFrame > this.#position) break;
      this.#acked++;
      chunk.spans = [];
      this.#outbox.push(this.#receipt('chunkCompleted', { chunkId: chunk.chunkId }));
    }
    if (stopping) {
      const chunk = this.#chunks[this.#acked];
      const ms = chunk ? Math.floor(this.#consumed(chunk) * 1000 / chunk.sourceRate) : 0;
      this.#terminal = this.#receipt('stopped', { playedAudioMs: this.#evidence === 'unknown' ? null : ms });
    } else if (this.#audioDone && this.#acked === this.#chunks.length) {
      this.#terminal = this.#receipt('completed');
    }
    if (this.#terminal) this.#outbox.push(this.#terminal);
    // ACK 监听器可同步请求 stop。整段前缀的回执先于重入产生的事件。
    if (this.#dispatching || !this.#outbox.length) return;
    this.#dispatching = true;
    try {
      while (this.#outbox.length) this.#emit(this.#outbox.shift());
    } finally {
      this.#dispatching = false;
    }
  }

  #move(outputFrame, evidence) {
    if (!frame(outputFrame) || !tiers.includes(evidence)) return false;
    const position = Math.min(this.#renderedThrough, outputFrame);
    if (position < this.#position) return false;
    this.#position = position;
    this.#evidence = evidence;
    this.#clockLost = false;
    return true;
  }

  advance(outputFrame, evidence = 'rendered') {
    if (this.#terminal || !this.#move(outputFrame, evidence)) return false;
    this.#flush(false);
    return true;
  }

  projectDevicePosition(timestamp) {
    const position = deviceOutputFrame(timestamp, this.#outputRate);
    if (position === null) this.#clockLost = true;
    return position !== null && this.advance(position, 'deviceEstimated');
  }

  markAudioDone(generation = this.#identity.generation) {
    if (this.#terminal || this.#audioDone || generation !== this.#identity.generation) return false;
    this.#audioDone = true;
    this.#flush(false);
    return true;
  }

  stop(generation, stopOutputFrame, evidence) {
    if (generation !== this.#identity.generation) return null;
    if (this.#terminal) return this.#terminal.type === 'stopped' ? this.#terminal : null;
    if (this.#clockLost && evidence === undefined && this.#chunks[0]?.rendered) stopOutputFrame = null;
    // 仅有渲染切点时不能将设备游标向前推。第三个参数用于提交刚校准的切点。
    if (evidence === undefined && this.#evidence !== 'rendered' && frame(stopOutputFrame))
      stopOutputFrame = Math.min(stopOutputFrame, this.#position);
    if (!this.#move(stopOutputFrame, evidence ?? this.#evidence)) this.#evidence = 'unknown';
    this.#flush(true);
    return this.#terminal;
  }

  getSnapshot() {
    return { ...this.#identity, renderedThrough: this.#renderedThrough, position: this.#position,
      evidence: this.#evidence, chunks: this.#chunks.length, acknowledged: this.#acked,
      audioDone: this.#audioDone, terminal: this.#terminal };
  }
}

export function deviceOutputFrame(timestamp, outputRate) {
  const time = timestamp?.contextTime;
  if (!Number.isFinite(time) || time < 0 || (time === 0 && !timestamp.performanceTime)) return null;
  // 整帧时间换算回样本时可能少一个浮点尾数，例如 6960 / 48000。
  const frames = time * outputRate;
  const nearest = Math.round(frames);
  return nearest / outputRate === time ? nearest : Math.floor(frames);
}

export function createPlayoutLedger(options) {
  return new PlayoutLedger(options);
}
