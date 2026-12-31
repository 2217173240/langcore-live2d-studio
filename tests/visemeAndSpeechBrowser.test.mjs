import test from 'node:test';
import assert from 'node:assert/strict';
import { SpeechEngine } from '../src/engine/speech.ts';
import { splitBrowserSpeech } from '../src/engine/browserSpeechChunks.ts';

test('browser speech keeps English and Korean words whole at an utterance boundary', () => {
  for (const text of [
    'Welcome back to the stream, everyone. Today we are going to build a new outfit for the character and then answer the questions you posted in the chat yesterday.',
    'Hello!  ' + 'a'.repeat(110) + ' end.',
    '여러분 안녕하세요 오늘 방송에서는 새로운 의상을 함께 만들어 보고 그다음에는 어제 채팅창에 남겨 주신 질문에 하나씩 천천히 답변해 드리는 시간을 가져 보려고 하니까 끝까지 함께해 주시면 정말 감사하겠습니다 그럼 시작할게요',
  ]) {
    const chunks = splitBrowserSpeech(text);
    assert.equal(chunks.join(''), text);
    assert.ok(chunks.every(chunk => chunk.length <= 110));
    assert.deepEqual(chunks.flatMap(chunk => chunk.trim().split(/\s+/)), text.split(/\s+/));
  }
});

test('browser speech keeps trailing marks with their sentence without swallowing the next opener', () => {
  for (const sentences of [
    ['Wait!!!'],
    ['Really?...', ' (No!)', ' Fine.'],
    ['He said, "Stop!"', ' and left.'],
    ['真的吗？！', '太好了！～', '“你好！”', '她说。'],
    ['「本当？」', 'うん！！'],
    ['好！', '「走吧。」'],
    ['Hi!\n', '"Yes!"\n', '"No."'],
  ]) {
    assert.deepEqual(splitBrowserSpeech(sentences.join('')), sentences);
  }
});

test('browser speech bounds unbroken text without dropping spaces or splitting a surrogate pair', () => {
  const url = 'https://example.com/' + 'a'.repeat(200);
  for (const text of [
    '今天 ' + '直播内容很多'.repeat(20), '今日は ' + 'とてもたのしい'.repeat(20),
    'Wow! ' + url, 'Wow!  ' + url, 'See  ' + url, '音'.repeat(109) + '🎙️开始',
    'Wow! ' + 'x'.repeat(109) + '🎤', 'Hello!\nAgain', 'No' + '!'.repeat(200),
  ]) {
    const chunks = splitBrowserSpeech(text);
    assert.equal(chunks.join(''), text);
    assert.ok(chunks.every(chunk => chunk.trim() && chunk.length <= 110 && chunk.isWellFormed()), text);
  }
});

function withMockBrowserSpeech(fn, options = {}) {
  const prevWindow = globalThis.window;
  const spoken = [];
  let nextTimerId = 1;
  const timeouts = new Map();
  const intervals = new Map();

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
      timeouts.delete(id);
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
        pendingTimers: () => timeouts.size + intervals.size,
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

test('late browser events cannot skip a Korean chunk or interrupt its mouth animation', async () => {
  await withMockBrowserSpeech(async ({ speechSynthesis, spoken, flushTimeouts, pendingTimers }) => {
    const engine = new SpeechEngine();
    engine.updateSettings({ engine: 'browser' });

    await engine.speak('안녕하세요! 반갑습니다.');

    flushTimeouts();
    assert.equal(spoken.length, 1);
    const firstUtter = spoken[0];
    assert.equal(firstUtter.lang, 'ko-KR');
    assert.equal(firstUtter.text, '안녕하세요!');

    // Capture chunk-1 handler before completion to verify stale callbacks cannot skip chunk 2
    const capturedFirstOnEnd = firstUtter.onend;
    const capturedFirstOnError = firstUtter.onerror;

    // Start + boundary + mouth sampling work while speaking
    firstUtter.onstart();
    assert.equal(engine.getSnapshot().status, 'speaking');
    firstUtter.onboundary({ charIndex: 0 });
    const mouth = { open: 0, form: 0, funnel: 0, pucker: 0 };
    assert.equal(engine.sampleMouth(mouth, 0.05), true);
    assert.ok(mouth.open > 0.1, 'expected Korean utterance to open mouth');

    firstUtter.onend();
    assert.equal(firstUtter.onstart, null);
    assert.equal(firstUtter.onboundary, null);
    assert.equal(firstUtter.onend, null);
    assert.equal(firstUtter.onerror, null);

    flushTimeouts();
    assert.equal(spoken.length, 2);
    const secondUtter = spoken[1];
    assert.equal(secondUtter.text.trim(), '반갑습니다.');
    secondUtter.onstart();
    capturedFirstOnEnd();
    capturedFirstOnError({ error: 'synthesis-failed' });
    assert.equal(engine.getSnapshot().status, 'speaking');
    assert.equal(engine.sampleMouth(mouth, 0.05), true);
    assert.ok(mouth.open > 0.1);

    speechSynthesis.speaking = false;
    secondUtter.onend();
    assert.equal(secondUtter.onend, null);
    assert.equal(engine.getSnapshot().status, 'idle');
    assert.equal(pendingTimers(), 0);
    assert.equal(engine.sampleMouth(mouth, 0.05), true, 'audible speech releases smoothly');

    // NFD Korean and compatibility Jamo both select ko-KR
    await engine.speak('ㅠㅠ');
    flushTimeouts();
    assert.equal(spoken[2].lang, 'ko-KR');
    engine.stop();

    await engine.speak('안녕하세요'.normalize('NFD'));
    flushTimeouts();
    assert.equal(spoken[3].lang, 'ko-KR');
    engine.stop();
  });
});

test('preparing and canceling browser speech before it starts leaves the mouth free', async () => {
  await withMockBrowserSpeech(async ({ spoken, flushTimeouts, pendingTimers }) => {
    const engine = new SpeechEngine();
    engine.updateSettings({ engine: 'browser' });

    await engine.speak('ゆよを');
    assert.equal(engine.getSnapshot().status, 'preparing');
    assert.equal(engine.sampleMouth({}, 1 / 60), false);

    engine.stop();
    assert.equal(engine.sampleMouth({}, 1 / 60), false);
    assert.equal(pendingTimers(), 0);

    // Flushing timers must not invoke synth.speak after stop()
    flushTimeouts(100);
    assert.equal(spoken.length, 0);
    assert.equal(engine.getSnapshot().status, 'idle');
  });
});

test('browser speech errors release timers and allow retry, cancellation returns to idle', async () => {
  await withMockBrowserSpeech(async ({ spoken, flushTimeouts, pendingTimers }) => {
    const engine = new SpeechEngine();
    engine.updateSettings({ engine: 'browser' });

    await engine.speak('Hello world');
    flushTimeouts();
    assert.equal(spoken.length, 1);
    const utter1 = spoken[0];

    utter1.onerror({ error: 'synthesis-failed' });
    assert.equal(utter1.onerror, null);
    assert.equal(utter1.onend, null);
    assert.equal(pendingTimers(), 0);
    assert.equal(engine.getSnapshot().status, 'error');
    assert.equal(engine.sampleMouth({}, 1 / 60), false);

    // Canceled error transitions cleanly back to idle and releases activeUtterance
    await engine.speak('Second try');
    flushTimeouts();
    const utter2 = spoken[1];
    utter2.onerror({ error: 'canceled' });
    assert.equal(utter2.onerror, null);
    assert.equal(pendingTimers(), 0);
    assert.equal(engine.getSnapshot().status, 'idle');
  });

  // Synchronous throw inside synth.speak() also releases activeUtterance and sets error state
  await withMockBrowserSpeech(
    async ({ flushTimeouts, pendingTimers }) => {
      const engine = new SpeechEngine();
      engine.updateSettings({ engine: 'browser' });

      await engine.speak('Throw test');
      flushTimeouts();
      assert.equal(pendingTimers(), 0);
      assert.equal(engine.getSnapshot().status, 'error');
    },
    {
      onSpeak() {
        throw new Error('speech engine busy');
      },
    }
  );
});
