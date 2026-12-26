import test from 'node:test';
import assert from 'node:assert/strict';
import { SpeechEngine } from '../src/engine/speech.ts';

function createFakeAudioBuffer(durationSec = 0.5, sampleRate = 16000, amplitude = 0.45) {
  const length = Math.max(1, Math.round(durationSec * sampleRate));
  const data = new Float32Array(length);
  for (let i = 0; i < length; i++) {
    // 440 Hz tone with leading/trailing silence so VAD finds a voiced island
    const t = i / sampleRate;
    data[i] = t > 0.08 && t < durationSec - 0.08 ? Math.sin(2 * Math.PI * 440 * t) * amplitude : 0;
  }
  return {
    duration: durationSec,
    length,
    numberOfChannels: 1,
    sampleRate,
    getChannelData: () => data,
  };
}

function createMockAudioContextHarness(behavior = {}) {
  const instances = [];

  class MockAudioContext {
    constructor() {
      this.state = behavior.initialState ?? 'suspended';
      this.currentTime = 0;
      this.sampleRate = 16000;
      this.destination = { kind: 'destination' };
      this.resumeCalls = 0;
      this.closeCalls = 0;
      this.startedSources = [];
      instances.push(this);
    }

    resume() {
      this.resumeCalls += 1;
      if (behavior.hangResume) {
        return new Promise(() => {});
      }
      if (behavior.keepSuspendedOnResume) {
        return Promise.resolve();
      }
      this.state = 'running';
      return Promise.resolve();
    }

    close() {
      this.closeCalls += 1;
      this.state = 'closed';
      return Promise.resolve();
    }

    decodeAudioData(buffer) {
      if (behavior.onDecode) {
        return behavior.onDecode(buffer, this);
      }
      return Promise.resolve(createFakeAudioBuffer());
    }

    createBufferSource() {
      const ctx = this;
      const source = {
        buffer: null,
        onended: null,
        connect() {},
        start(when = 0) {
          ctx.startedSources.push({ source, when });
        },
        stop() {},
      };
      return source;
    }

    createAnalyser() {
      return {
        fftSize: 2048,
        smoothingTimeConstant: 0.45,
        frequencyBinCount: 1024,
        connect() {},
        getFloatFrequencyData(arr) {
          arr.fill(-100);
        },
      };
    }
  }

  return { MockAudioContext, instances };
}

function makeCloudEngine(options = {}) {
  const engine = new SpeechEngine({
    fetchImpl: async () => new Response(new Uint8Array(16)),
    cloudTimeoutMs: 120,
    audioResumeTimeoutMs: 50,
    ...options,
  });
  engine.updateSettings({
    engine: 'cloud',
    cloudBaseUrl: 'https://mock-tts.example/v1',
    cloudApiKey: 'test-key',
    cloudModel: 'tts-1',
    cloudVoice: 'alloy',
  });
  return engine;
}

test('creates and resumes AudioContext synchronously before async fetch resolves (Safari/iOS gesture unlock)', async () => {
  const { MockAudioContext, instances } = createMockAudioContextHarness({
    initialState: 'suspended',
  });

  let resolveFetch;
  const fetchImpl = (_url, init) => {
    assert.ok(init?.signal instanceof AbortSignal, 'fetch should receive an AbortSignal');
    return new Promise((resolve) => {
      resolveFetch = () => resolve(new Response(new Uint8Array(16)));
    });
  };

  const engine = makeCloudEngine({ fetchImpl, audioContextCtor: MockAudioContext });
  const speakPromise = engine.speak('Hello world');

  // Still in the synchronous turn after speak() was called — fetch has not resolved yet
  assert.equal(instances.length, 1);
  assert.equal(instances[0].resumeCalls, 1);
  assert.equal(engine.getSnapshot().status, 'preparing');

  resolveFetch();
  await speakPromise;

  assert.equal(engine.getSnapshot().status, 'speaking');
  assert.equal(instances[0].startedSources.length, 1);
  assert.equal(instances[0].closeCalls, 0);

  // Trigger natural playback end
  instances[0].startedSources[0].source.onended();
  assert.equal(engine.getSnapshot().status, 'idle');
  assert.equal(instances[0].closeCalls, 1);
});

test('does not hang when Safari/iOS AudioContext.resume() never settles, and closes the context', async () => {
  const { MockAudioContext, instances } = createMockAudioContextHarness({
    initialState: 'suspended',
    hangResume: true,
  });

  const engine = makeCloudEngine({
    audioContextCtor: MockAudioContext,
    audioResumeTimeoutMs: 35,
  });

  const t0 = performance.now();
  await engine.speak('Hello Safari');
  const elapsed = performance.now() - t0;

  assert.ok(elapsed < 1000, `expected bounded resume wait, took ${elapsed}ms`);
  assert.equal(engine.getSnapshot().status, 'error');
  assert.equal(engine.getSnapshot().error?.code, 'timeout');
  assert.equal(instances.length, 1);
  assert.equal(instances[0].startedSources.length, 0);
  assert.equal(instances[0].closeCalls, 1);
});

test('refuses to start playback when AudioContext stays suspended even if resume() resolves', async () => {
  const { MockAudioContext, instances } = createMockAudioContextHarness({
    initialState: 'suspended',
    keepSuspendedOnResume: true,
  });

  const engine = makeCloudEngine({
    audioContextCtor: MockAudioContext,
    audioResumeTimeoutMs: 30,
  });

  await engine.speak('Blocked autoplay');

  assert.equal(engine.getSnapshot().status, 'error');
  assert.equal(engine.getSnapshot().error?.code, 'timeout');
  assert.equal(instances.length, 1);
  assert.equal(instances[0].startedSources.length, 0);
  assert.equal(instances[0].closeCalls, 1);
});

test('closes AudioContext on every decodeAudioData failure (including Safari null rejections)', async () => {
  let attempt = 0;
  const { MockAudioContext, instances } = createMockAudioContextHarness({
    initialState: 'running',
    onDecode: () => {
      attempt += 1;
      return Promise.reject(attempt % 2 === 0 ? null : new Error('Unable to decode audio data'));
    },
  });

  const engine = makeCloudEngine({ audioContextCtor: MockAudioContext });

  for (let i = 0; i < 5; i++) {
    await engine.speak(`bad audio ${i}`);
    const snap = engine.getSnapshot();
    assert.equal(snap.status, 'error');
    assert.ok(snap.error && snap.error.message.length > 0 && snap.error.message !== 'null');
  }

  assert.equal(instances.length, 5);
  for (const ctx of instances) {
    assert.equal(ctx.closeCalls, 1);
  }
});

test('closes AudioContext on HTTP error and on downstream analysis error', async () => {
  const { MockAudioContext, instances } = createMockAudioContextHarness({
    initialState: 'running',
    onDecode: () =>
      Promise.resolve({
        duration: 1,
        length: 100,
        numberOfChannels: 1,
        sampleRate: 16000,
        getChannelData() {
          throw new Error('corrupt channel buffer');
        },
      }),
  });

  let step = 0;
  const fetchImpl = async () => {
    step += 1;
    if (step === 1) {
      return new Response('bad gateway', { status: 502 });
    }
    return new Response(new Uint8Array(8));
  };

  const engine = makeCloudEngine({ fetchImpl, audioContextCtor: MockAudioContext });

  await engine.speak('first fail http');
  assert.equal(engine.getSnapshot().status, 'error');
  assert.equal(engine.getSnapshot().error?.code, 'network');
  assert.equal(instances[0].closeCalls, 1);

  await engine.speak('second fail analysis');
  assert.equal(engine.getSnapshot().status, 'error');
  assert.equal(instances[1].closeCalls, 1);
});

test('stop() aborts in-flight fetch and closes AudioContext immediately', async () => {
  const { MockAudioContext, instances } = createMockAudioContextHarness({
    initialState: 'running',
  });

  let capturedSignal = null;
  const fetchImpl = (_url, init) => {
    capturedSignal = init.signal;
    return new Promise((_resolve, reject) => {
      init.signal.addEventListener('abort', () => {
        const err = new Error('The operation was aborted.');
        err.name = 'AbortError';
        reject(err);
      });
    });
  };

  const engine = makeCloudEngine({
    fetchImpl,
    audioContextCtor: MockAudioContext,
    cloudTimeoutMs: 5000,
  });

  const p = engine.speak('cancel me');
  assert.equal(capturedSignal.aborted, false);
  assert.equal(engine.getSnapshot().status, 'preparing');

  engine.stop();
  await p;

  assert.equal(capturedSignal.aborted, true);
  assert.equal(engine.getSnapshot().status, 'idle');
  assert.equal(engine.getSnapshot().error, null);
  assert.equal(instances.length, 1);
  assert.equal(instances[0].closeCalls, 1);
});

test('rapid re-speak aborts the previous request, closes its context, and plays only the latest', async () => {
  const { MockAudioContext, instances } = createMockAudioContextHarness({
    initialState: 'running',
  });

  const signals = [];
  let resolveSecond;
  const fetchImpl = (_url, init) => {
    signals.push(init.signal);
    if (signals.length === 1) {
      return new Promise((_resolve, reject) => {
        init.signal.addEventListener('abort', () => reject(new Error('aborted')));
      });
    }
    return new Promise((resolve) => {
      resolveSecond = () => resolve(new Response(new Uint8Array(16)));
    });
  };

  const engine = makeCloudEngine({
    fetchImpl,
    audioContextCtor: MockAudioContext,
    cloudTimeoutMs: 5000,
  });

  const first = engine.speak('first');
  const second = engine.speak('second');

  assert.equal(signals.length, 2);
  assert.equal(signals[0].aborted, true);
  assert.equal(signals[1].aborted, false);
  assert.equal(instances[0].closeCalls, 1);
  assert.equal(instances[1].closeCalls, 0);

  resolveSecond();
  await Promise.all([first, second]);

  assert.equal(engine.getSnapshot().status, 'speaking');
  assert.equal(instances[0].startedSources.length, 0);
  assert.equal(instances[1].startedSources.length, 1);

  instances[1].startedSources[0].source.onended();
  assert.equal(instances[1].closeCalls, 1);
  assert.equal(engine.getSnapshot().status, 'idle');
});

test('late decoding cannot replace a newer utterance or reopen its audio context', async () => {
  const decoding = Promise.withResolvers();
  const firstBuffer = Promise.withResolvers();
  const { MockAudioContext, instances } = createMockAudioContextHarness({
    initialState: 'running',
    onDecode: async (_, ctx) => {
      if (ctx !== instances[0]) return createFakeAudioBuffer();
      decoding.resolve();
      return firstBuffer.promise;
    },
  });
  const engine = makeCloudEngine({ audioContextCtor: MockAudioContext });
  const first = engine.speak('old');
  await decoding.promise;
  await engine.speak('new');
  assert.equal(instances[0].state, 'closed');
  firstBuffer.resolve(createFakeAudioBuffer());
  await first;
  assert.equal(engine.getSnapshot().status, 'speaking');
  assert.deepEqual(instances.map(ctx => ctx.startedSources.length), [0, 1]);
  engine.stop();
  assert.ok(instances.every(ctx => ctx.state === 'closed'));
});

test('stalled fetch and stalled response body both time out cleanly and close AudioContext', async () => {
  const { MockAudioContext, instances } = createMockAudioContextHarness({
    initialState: 'running',
  });

  let call = 0;
  const fetchImpl = (_url, init) => {
    call += 1;
    if (call === 1) {
      // Stalled before headers
      return new Promise((_resolve, reject) => {
        init.signal.addEventListener('abort', () => reject(new Error('aborted')));
      });
    }
    // Headers arrive immediately, body stalls
    return Promise.resolve({
      ok: true,
      status: 200,
      arrayBuffer: () =>
        new Promise((_resolve, reject) => {
          init.signal.addEventListener('abort', () => reject(new Error('body aborted')));
        }),
    });
  };

  const engine = makeCloudEngine({
    fetchImpl,
    audioContextCtor: MockAudioContext,
    cloudTimeoutMs: 40,
  });

  await engine.speak('hang headers');
  assert.equal(engine.getSnapshot().status, 'error');
  assert.equal(engine.getSnapshot().error?.code, 'timeout');
  assert.equal(instances[0].closeCalls, 1);

  await engine.speak('hang body');
  assert.equal(engine.getSnapshot().status, 'error');
  assert.equal(engine.getSnapshot().error?.code, 'timeout');
  assert.equal(instances[1].closeCalls, 1);
});

test('stop() during hanging AudioContext.resume() cancels immediately without waiting for resume timeout', async () => {
  const { MockAudioContext, instances } = createMockAudioContextHarness({
    initialState: 'suspended',
    hangResume: true,
  });

  const engine = makeCloudEngine({
    audioContextCtor: MockAudioContext,
    audioResumeTimeoutMs: 5000,
  });

  const t0 = performance.now();
  const p = engine.speak('abort during resume');
  await new Promise(setImmediate);
  engine.stop();
  await p;
  const elapsed = performance.now() - t0;

  assert.ok(elapsed < 500, `expected immediate stop cancellation, took ${elapsed}ms`);
  assert.equal(engine.getSnapshot().status, 'idle');
  assert.equal(instances[0].closeCalls, 1);
});

test('missing cloud endpoint or API key fails before allocating an AudioContext', async () => {
  const { MockAudioContext, instances } = createMockAudioContextHarness();
  const engine = new SpeechEngine({ audioContextCtor: MockAudioContext });
  engine.updateSettings({ engine: 'cloud', cloudBaseUrl: 'https://api.openai.com/v1', cloudApiKey: '' });

  await engine.speak('no key');

  assert.equal(engine.getSnapshot().status, 'error');
  assert.equal(engine.getSnapshot().error?.code, 'config');
  engine.updateSettings({ cloudBaseUrl: '', cloudApiKey: 'local-only' });
  await engine.speak('no endpoint');
  assert.equal(engine.getSnapshot().error?.code, 'config');
  assert.equal(instances.length, 0);
});

test('an audible whisper animates the mouth and releases even if the end event is late', async () => {
  const { MockAudioContext, instances } = createMockAudioContextHarness({
    initialState: 'running',
    onDecode: async () => createFakeAudioBuffer(0.5, 16000, 0.005 * Math.SQRT2),
  });
  const engine = makeCloudEngine({ audioContextCtor: MockAudioContext });
  await engine.speak('Hello');
  const ctx = instances[0];
  let peak = 0;
  const mouth = {};
  for (let i = 0; i < 50; i++) {
    ctx.currentTime = i * 0.02;
    assert.equal(engine.sampleMouth(mouth, 0.02), true);
    if (ctx.currentTime < 0.5) peak = Math.max(peak, mouth.open);
  }
  engine.stop();
  assert.ok(peak > 0.2);
  assert.ok(mouth.open < 0.03);
});

test('response resolving after cloud timeout still surfaces timeout error and closes AudioContext', async () => {
  const { MockAudioContext, instances } = createMockAudioContextHarness({
    initialState: 'running',
  });

  // Simulates a fetch/response that resolves once timeout fires instead of rejecting on abort
  const fetchImpl = (_url, init) =>
    Promise.resolve({
      ok: true,
      status: 200,
      arrayBuffer: () =>
        new Promise((resolve) => {
          init.signal.addEventListener('abort', () => resolve(new ArrayBuffer(16)), { once: true });
        }),
    });

  const engine = makeCloudEngine({
    fetchImpl,
    audioContextCtor: MockAudioContext,
    cloudTimeoutMs: 20,
  });

  await engine.speak('late body resolve');

  assert.equal(engine.getSnapshot().status, 'error');
  assert.equal(engine.getSnapshot().error?.code, 'timeout');
  assert.equal(instances.length, 1);
  assert.equal(instances[0].startedSources.length, 0);
  assert.equal(instances[0].closeCalls, 1);
});

test('cancels response body if stop() happens right as headers resolve', async () => {
  const { MockAudioContext, instances } = createMockAudioContextHarness({
    initialState: 'running',
  });

  let read = false;
  let canceled = false;
  const body = new ReadableStream({
    pull(controller) { read = true; controller.close(); },
    cancel() { canceled = true; },
  }, { highWaterMark: 0 });
  const engine = makeCloudEngine({ audioContextCtor: MockAudioContext, fetchImpl: async () => new Response(body) });
  const pending = engine.speak('stop on headers');
  engine.stop();
  await pending;

  assert.equal(canceled, true);
  assert.equal(read, false);
  assert.equal(engine.getSnapshot().status, 'idle');
  assert.equal(instances[0].closeCalls, 1);
});

test('switching engine via updateSettings during cloud preparing aborts fetch and closes AudioContext', async () => {
  const { MockAudioContext, instances } = createMockAudioContextHarness({
    initialState: 'running',
  });

  let capturedSignal = null;
  const fetchImpl = (_url, init) => {
    capturedSignal = init.signal;
    return new Promise((_resolve, reject) => {
      init.signal.addEventListener('abort', () => reject(new Error('aborted')));
    });
  };

  const engine = makeCloudEngine({
    fetchImpl,
    audioContextCtor: MockAudioContext,
    cloudTimeoutMs: 5000,
  });

  const p = engine.speak('switch engine mid-flight');
  assert.equal(engine.getSnapshot().status, 'preparing');

  engine.updateSettings({ engine: 'browser' });
  await p;

  assert.equal(capturedSignal.aborted, true);
  assert.equal(engine.getSnapshot().status, 'idle');
  assert.equal(engine.getSnapshot().settings.engine, 'browser');
  assert.equal(instances.length, 1);
  assert.equal(instances[0].closeCalls, 1);
});

test('switching providers cancels the request and clears its key, equivalent speech URLs keep it', async () => {
  const { MockAudioContext, instances } = createMockAudioContextHarness({ initialState: 'running' });
  let request;
  const engine = makeCloudEngine({
    audioContextCtor: MockAudioContext,
    fetchImpl: (url, options) => new Promise((_, reject) => {
      request = { url, ...options };
      options.signal.addEventListener('abort', () => reject(new Error('cancelled')), { once: true });
    }),
  });
  engine.updateSettings({ cloudBaseUrl: 'https://mock-tts.example/v1/audio/speech/' });
  const pending = engine.speak('Hello');
  assert.equal(request.url, 'https://mock-tts.example/v1/audio/speech');
  assert.equal(request.headers.Authorization, 'Bearer test-key');
  engine.updateSettings({ cloudBaseUrl: 'https://next.example/v1' });
  await pending;
  assert.equal(request.signal.aborted, true);
  assert.equal(engine.getSnapshot().settings.cloudApiKey, '');
  assert.equal(engine.getSnapshot().status, 'idle');
  assert.equal(instances[0].closeCalls, 1);
  engine.stop();
});

test('failed authorization reports the status and never reads the provider error body', async () => {
  const { MockAudioContext, instances } = createMockAudioContextHarness({ initialState: 'running' });
  let bodyRead = false;
  let canceled = false;
  const body = new ReadableStream({
    pull(controller) {
      bodyRead = true;
      controller.enqueue(new TextEncoder().encode('sensitive provider response'));
      controller.close();
    },
    cancel() { canceled = true; },
  }, { highWaterMark: 0 });
  const engine = makeCloudEngine({
    audioContextCtor: MockAudioContext,
    fetchImpl: async () => new Response(body, { status: 401 }),
  });
  await engine.speak('Hello');
  assert.equal(engine.getSnapshot().error?.code, 'auth');
  assert.equal(engine.getSnapshot().error?.message, 'HTTP 401');
  assert.equal(bodyRead, false);
  assert.equal(canceled, true);
  assert.equal(instances[0].closeCalls, 1);
  engine.stop();
});
