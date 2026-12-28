import test from 'node:test';
import assert from 'node:assert/strict';
import { buildVisemeTimeline, findSegmentByChar } from 'banana-live2d-player/lipsync';
import { SpeechEngine } from '../src/engine/speech.ts';

function nonRestVisemes(tl) {
  return tl.segments.filter((s) => s.viseme !== 'REST').map((s) => s.viseme);
}

function withMockBrowserSpeech(fn, options = {}) {
  const prevWindow = globalThis.window;
  const spoken = [];
  let nextTimerId = 1;
  const timeouts = new Map();
  const intervals = new Map();
  const clearedTimeoutIds = [];

  class MockSpeechSynthesisUtterance {
    constructor(text) {
      this.text = text;
      this.voice = null;
      this.lang = '';
      this.rate = 1;
      this.pitch = 1;
      this.volume = 1;
      this.onstart = null;
      this.onboundary = null;
      this.onend = null;
      this.onerror = null;
    }
  }

  const speechSynthesis = {
    speaking: false,
    pending: false,
    getVoices: () => [
      { voiceURI: 'ko-local', name: 'Korean Local', lang: 'ko-KR', localService: true },
      { voiceURI: 'ja-local', name: 'Japanese Local', lang: 'ja-JP', localService: true },
      { voiceURI: 'en-local', name: 'English Local', lang: 'en-US', localService: true },
    ],
    addEventListener() {},
    removeEventListener() {},
    speak(utter) {
      if (options.onSpeak) options.onSpeak(utter);
      this.speaking = true;
      spoken.push(utter);
    },
    cancel() {
      this.speaking = false;
      this.pending = false;
    },
  };

  function flushTimeouts(maxDelayMs = 100) {
    const due = [...timeouts.entries()].filter(([, entry]) => entry.delay <= maxDelayMs);
    for (const [id, entry] of due) {
      timeouts.delete(id);
      entry.cb();
    }
  }

  globalThis.window = {
    speechSynthesis,
    SpeechSynthesisUtterance: MockSpeechSynthesisUtterance,
    setTimeout(cb, delay = 0) {
      const id = nextTimerId++;
      timeouts.set(id, { cb, delay });
      return id;
    },
    clearTimeout(id) {
      if (timeouts.delete(id)) clearedTimeoutIds.push(id);
    },
    setInterval(cb, delay = 0) {
      const id = nextTimerId++;
      intervals.set(id, { cb, delay });
      return id;
    },
    clearInterval(id) {
      intervals.delete(id);
    },
    localStorage: {
      getItem: () => null,
      setItem() {},
    },
  };

  return Promise.resolve()
    .then(() =>
      fn({
        speechSynthesis,
        spoken,
        flushTimeouts,
        getPendingTimeouts: () => [...timeouts.keys()],
        getClearedTimeoutIds: () => [...clearedTimeoutIds],
      })
    )
    .finally(() => {
      timeouts.clear();
      intervals.clear();
      if (prevWindow === undefined) {
        delete globalThis.window;
      } else {
        globalThis.window = prevWindow;
      }
    });
}

test('SpeechEngine retains active SpeechSynthesisUtterance across chunks, ignores stale callbacks, and detects ko-KR for NFD/Jamo', async () => {
  await withMockBrowserSpeech(async ({ speechSynthesis, spoken, flushTimeouts }) => {
    const engine = new SpeechEngine();
    engine.updateSettings({ engine: 'browser' });

    await engine.speak('안녕하세요! 반갑습니다.');

    // Active utterance is retained immediately even before the 30ms speak delay fires
    const retainedBeforeTimer = Object.values(engine).find(
      (v) => v instanceof window.SpeechSynthesisUtterance
    );
    assert.ok(retainedBeforeTimer, 'expected SpeechEngine to retain activeUtterance before timer fires');
    assert.equal(typeof retainedBeforeTimer.onend, 'function');
    assert.equal(typeof retainedBeforeTimer.onboundary, 'function');

    // Flush the 30ms delayed synth.speak() deterministically
    flushTimeouts(30);
    assert.equal(spoken.length, 1);
    const firstUtter = spoken[0];
    assert.equal(firstUtter, retainedBeforeTimer);
    assert.equal(firstUtter.lang, 'ko-KR');

    // Capture chunk-1 handler before completion to verify stale callbacks cannot skip chunk 2
    const capturedFirstOnEnd = firstUtter.onend;

    // Start + boundary + mouth sampling work while speaking
    firstUtter.onstart();
    assert.equal(engine.getSnapshot().status, 'speaking');
    firstUtter.onboundary({ charIndex: 0 });
    const mouth = { open: 0, form: 0, funnel: 0, pucker: 0 };
    assert.equal(engine.sampleMouth(mouth, 0.05), true);
    assert.ok(mouth.open > 0.1, 'expected Korean utterance to open mouth');

    // Finishing chunk 1 detaches chunk 1 handlers and retains chunk 2
    firstUtter.onend();
    assert.equal(firstUtter.onstart, null);
    assert.equal(firstUtter.onboundary, null);
    assert.equal(firstUtter.onend, null);
    assert.equal(firstUtter.onerror, null);

    flushTimeouts(30);
    assert.equal(spoken.length, 2);
    const secondUtter = spoken[1];
    assert.ok(
      Object.values(engine).includes(secondUtter),
      'expected SpeechEngine to retain second chunk utterance'
    );

    // Late/replayed chunk-1 onend must be ignored while chunk 2 is active
    capturedFirstOnEnd();
    assert.ok(
      Object.values(engine).includes(secondUtter),
      'stale chunk-1 callback must not advance or release chunk 2'
    );

    // Finishing final chunk releases strong reference and returns to idle
    speechSynthesis.speaking = false;
    secondUtter.onend();
    assert.equal(secondUtter.onend, null);
    assert.equal(
      Object.values(engine).some((v) => v instanceof window.SpeechSynthesisUtterance),
      false
    );
    assert.equal(engine.getSnapshot().status, 'idle');

    // NFD Korean and compatibility Jamo both select ko-KR
    await engine.speak('ㅠㅠ');
    flushTimeouts(30);
    assert.equal(spoken[2].lang, 'ko-KR');
    engine.stop();

    await engine.speak('안녕하세요'.normalize('NFD'));
    flushTimeouts(30);
    assert.equal(spoken[3].lang, 'ko-KR');
    engine.stop();
  });
});

async function speakAllChunks(text) {
  const chunks = [];
  await withMockBrowserSpeech(async ({ spoken, flushTimeouts }) => {
    const engine = new SpeechEngine();
    engine.updateSettings({ engine: 'browser' });
    await engine.speak(text);
    while (engine.getSnapshot().status !== 'idle') {
      flushTimeouts(30);
      const utter = spoken.at(-1);
      chunks.push(utter.text);
      utter.onend();
    }
  });
  return chunks;
}

test('SpeechEngine never splits a word across two utterances in long English and Korean text', async () => {
  const samples = [
    'Welcome back to the stream, everyone. Today we are going to build a new outfit for the character and then answer the questions you posted in the chat yesterday.',
    '여러분 안녕하세요 오늘 방송에서는 새로운 의상을 함께 만들어 보고 그다음에는 어제 채팅창에 남겨 주신 질문에 하나씩 천천히 답변해 드리는 시간을 가져 보려고 하니까 끝까지 함께해 주시면 정말 감사하겠습니다 그럼 시작할게요',
  ];
  for (const text of samples) {
    const chunks = await speakAllChunks(text);
    assert.ok(chunks.length > 1);
    assert.ok(chunks.every((chunk) => chunk.length <= 110));
    assert.equal(chunks.join(''), text);
    assert.deepEqual(chunks.flatMap((chunk) => chunk.trim().split(/\s+/)), text.split(/\s+/));
  }
});

test('SpeechEngine still caps text without a usable space at 110 characters', async () => {
  const cjk = `今天 ${'直播内容很多'.repeat(20)}`;
  const kana = `今日は ${'とてもたのしい'.repeat(20)}`;
  const url = `See https://example.com/${'a'.repeat(200)}`;
  assert.deepEqual((await speakAllChunks(cjk)).map((chunk) => chunk.length), [110, 13]);
  assert.deepEqual((await speakAllChunks(kana)).map((chunk) => chunk.length), [110, 34]);
  const urlChunks = await speakAllChunks(url);
  assert.equal(urlChunks.join(''), url);
  assert.deepEqual(urlChunks.map((chunk) => chunk.length), [4, 110, 110]);
});

test('SpeechEngine keeps the spaces before a long word after punctuation or a double space', async () => {
  for (const lead of ['Wow! ', 'Wow!  ', 'See  ']) {
    const text = `${lead}https://example.com/${'a'.repeat(200)}`;
    assert.equal((await speakAllChunks(text)).join(''), text);
  }
});

test('SpeechEngine keeps repeated marks, closing quotes and brackets in the sentence they end', async () => {
  const samples = [
    ['Wait!!!'],
    ['Really?!', ' Yes.'],
    ['Really?...', ' (No!)', ' Fine.'],
    ['He said, "Stop!"', ' and left.'],
    ['真的吗？！', '太好了！～', '“你好！”', '她说。'],
    ['「本当？」', 'うん！！'],
    // A quote or bracket that opens the next sentence stays with it
    ['好！', '「走吧。」'],
    ['Hi!', ' "Yes!"'],
  ];
  for (const sentences of samples) {
    assert.deepEqual(await speakAllChunks(sentences.join('')), sentences);
  }
  assert.deepEqual(await speakAllChunks('Hi!\n"Yes!"\n"No."'), ['Hi!', '"Yes!"', '"No."']);
  const capped = await speakAllChunks(`No${'!'.repeat(200)}`);
  assert.deepEqual(capped.map((chunk) => chunk.length), [110, 92]);
});

test('SpeechEngine stop() before 30ms delay cancels pending synth.speak() timer and detaches utterance handlers', async () => {
  await withMockBrowserSpeech(async ({ spoken, flushTimeouts, getPendingTimeouts, getClearedTimeoutIds }) => {
    const engine = new SpeechEngine();
    engine.updateSettings({ engine: 'browser' });

    await engine.speak('ゆよを');
    const retained = Object.values(engine).find((v) => v instanceof window.SpeechSynthesisUtterance);
    assert.ok(retained);

    engine.stop();
    assert.equal(retained.onstart, null);
    assert.equal(retained.onboundary, null);
    assert.equal(retained.onend, null);
    assert.equal(retained.onerror, null);
    assert.equal(
      Object.values(engine).some((v) => v instanceof window.SpeechSynthesisUtterance),
      false
    );
    assert.ok(getClearedTimeoutIds().length >= 2, 'expected both startTimer and speakTimer to be cleared');
    assert.deepEqual(getPendingTimeouts(), [], 'expected no dangling timeouts after stop()');

    // Flushing timers must not invoke synth.speak after stop()
    flushTimeouts(100);
    assert.equal(spoken.length, 0);
    assert.equal(engine.getSnapshot().status, 'idle');
  });
});

test('SpeechEngine releases activeUtterance and detaches handlers on speechSynthesis error, canceled, and synchronous speak throw', async () => {
  await withMockBrowserSpeech(async ({ spoken, flushTimeouts }) => {
    const engine = new SpeechEngine();
    engine.updateSettings({ engine: 'browser' });

    await engine.speak('Hello world');
    flushTimeouts(30);
    assert.equal(spoken.length, 1);
    const utter1 = spoken[0];

    utter1.onerror({ error: 'synthesis-failed' });
    assert.equal(utter1.onerror, null);
    assert.equal(utter1.onend, null);
    assert.equal(
      Object.values(engine).some((v) => v instanceof window.SpeechSynthesisUtterance),
      false
    );
    assert.equal(engine.getSnapshot().status, 'error');

    // Canceled error transitions cleanly back to idle and releases activeUtterance
    await engine.speak('Second try');
    flushTimeouts(30);
    const utter2 = spoken[1];
    utter2.onerror({ error: 'canceled' });
    assert.equal(utter2.onerror, null);
    assert.equal(
      Object.values(engine).some((v) => v instanceof window.SpeechSynthesisUtterance),
      false
    );
    assert.equal(engine.getSnapshot().status, 'idle');
  });

  // Synchronous throw inside synth.speak() also releases activeUtterance and sets error state
  await withMockBrowserSpeech(
    async ({ flushTimeouts }) => {
      const engine = new SpeechEngine();
      engine.updateSettings({ engine: 'browser' });

      await engine.speak('Throw test');
      const retained = Object.values(engine).find(
        (v) => v instanceof window.SpeechSynthesisUtterance
      );
      assert.ok(retained);

      flushTimeouts(30);
      assert.equal(retained.onend, null);
      assert.equal(retained.onerror, null);
      assert.equal(
        Object.values(engine).some((v) => v instanceof window.SpeechSynthesisUtterance),
        false
      );
      assert.equal(engine.getSnapshot().status, 'error');
    },
    {
      onSpeak() {
        throw new Error('speech engine busy');
      },
    }
  );
});
