import assert from 'node:assert/strict';
import { browserTest } from '../helpers/browser.mjs';

// PCM16 signal with a short lead-in and tail, no microphone or external TTS.
function wave(kind) {
  const channels = kind === 'anti' ? 2 : 1;
  const rate = 24000;
  const frames = rate * 2;
  const data = Buffer.alloc(44 + frames * channels * 2);
  data.write('RIFF');
  data.writeUInt32LE(data.length - 8, 4);
  data.write('WAVEfmt ', 8);
  data.writeUInt32LE(16, 16);
  data.writeUInt16LE(1, 20);
  data.writeUInt16LE(channels, 22);
  data.writeUInt32LE(rate, 24);
  data.writeUInt32LE(rate * 2 * channels, 28);
  data.writeUInt16LE(channels * 2, 32);
  data.writeUInt16LE(16, 34);
  data.write('data', 36);
  data.writeUInt32LE(data.length - 44, 40);
  for (let i = rate / 20; i < frames - rate / 20 && kind !== 'silent'; i++) {
    const phase = 2 * Math.PI * 240 * i / rate;
    const sample = Math.round(7000 * (Math.sin(phase) + Math.sin(3 * phase) + Math.sin(5 * phase)));
    data.writeInt16LE(sample, 44 + i * channels * 2);
    if (channels === 2) data.writeInt16LE(-sample, 46 + i * channels * 2);
  }
  return data;
}

function middleware(req, res, next) {
  if (req.url === '/mono.wav' || req.url === '/anti.wav') {
    return res.writeHead(200, { 'Content-Type': 'audio/wav' }).end(wave(req.url.slice(1, -4)));
  }
  if (req.url !== '/v1/audio/speech' || req.method !== 'POST') return next();
  let body = '';
  req.setEncoding('utf8');
  req.on('data', chunk => { body += chunk; });
  req.on('end', () => {
    const request = JSON.parse(body);
    if (request.input === 'hold response') {
      res.writeHead(200, { 'Content-Type': 'audio/wav' });
      res.write(wave('mono').subarray(0, 44));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'audio/wav' }).end(wave(request.input));
  });
}

browserTest('the speech panel can stop a partial response and retry with the same voice', async (_, { page, origin }) => {
  await page.goto(origin + '/?mode=manual');
  const panel = page.locator('aside[data-tour=inspector]');
  await panel.locator('button[aria-label=Speak]').click();
  const button = name => panel.getByRole('button', { name, exact: true });
  await button('Cloud API').click();
  await panel.getByLabel('Endpoint', { exact: true }).fill(origin + '/v1');
  await panel.getByLabel('API key', { exact: true }).fill('local-only');
  await panel.getByLabel('Model', { exact: true }).fill('studio-reader');
  await panel.getByLabel('Voice ID', { exact: true }).fill('narrator');
  const text = panel.locator('textarea');
  const endpoint = origin + '/v1/audio/speech';
  await text.fill('hold response');
  const pending = page.waitForResponse(endpoint);
  await text.press('Enter');
  await pending;
  await panel.getByText('Preparing voice…', { exact: true }).waitFor();
  const canceled = page.waitForEvent('requestfailed', request => request.url() === endpoint);
  await button('Stop').click();
  await canceled;
  await text.fill('retry');
  const retry = page.waitForRequest(endpoint);
  await text.press('Enter');
  const request = (await retry).postDataJSON();
  assert.equal(request.input, 'retry');
  assert.equal(request.model, 'studio-reader');
  assert.equal(request.voice, 'narrator');
  await panel.getByText('Speaking…', { exact: true }).waitFor();
  await button('Stop').click();
  await button('Stop').waitFor({ state: 'hidden' });
  assert.equal(await text.inputValue(), 'retry');
}, { middleware });

browserTest('replacing audible speech with silence releases the mouth and starts at rest', async (_, { page, origin }) => {
  const requests = [];
  page.on('request', request => {
    if (request.url() === origin + '/v1/audio/speech') requests.push(request.postDataJSON());
  });
  await page.goto(origin + '/__blank');
  const result = await page.evaluate(async () => {
    localStorage.setItem('live2d-studio-speech', JSON.stringify({
      engine: 'cloud', cloudBaseUrl: location.origin + '/v1', cloudApiKey: 'local-only',
      rate: 'broken', lipSpeed: {}, cloudVoice: 'reader', cloudModel: 'studio',
    }));
    const { getSpeechEngine } = await import('/src/engine/speech.ts');
    const engine = getSpeechEngine();
    const mouth = {};
    await engine.speak('aaaa');
    while (engine.getSnapshot().status === 'speaking' && !(mouth.open > 0.3)) {
      await new Promise(requestAnimationFrame);
      engine.sampleMouth(mouth, 1 / 60);
    }
    const open = mouth.open;
    const replacement = engine.speak('silent');
    const preparing = engine.sampleMouth(mouth, 1 / 60);
    await replacement;
    const playing = engine.getSnapshot().status;
    const sampled = engine.sampleMouth(mouth, 1 / 60);
    const silent = { ...mouth };
    while (engine.getSnapshot().status === 'speaking') await new Promise(requestAnimationFrame);
    const finished = engine.getSnapshot().status;
    await new Promise(resolve => setTimeout(resolve, 250));
    return { open, preparing, playing, sampled, silent, finished, idle: engine.sampleMouth(mouth, 1 / 60) };
  });
  assert.deepEqual(requests.map(r => [r.input, r.model, r.voice, r.speed]),
    [['aaaa', 'studio', 'reader', 1], ['silent', 'studio', 'reader', 1]]);
  assert.ok(result.open > 0.3);
  assert.equal(result.preparing, false);
  assert.equal(result.playing, 'speaking');
  assert.equal(result.sampled, true);
  assert.deepEqual(result.silent, { open: 0, form: 0.25, funnel: 0, pucker: 0, energy: 0 });
  assert.equal(result.finished, 'idle');
  assert.equal(result.idle, false);
}, { middleware });

browserTest('a saved preset follows the selected model while a custom voice survives the next switch', async (_, { page, origin }) => {
  await page.goto(origin + '/__blank');
  const requests = [];
  page.on('request', request => {
    if (request.url() === origin + '/v1/audio/speech') requests.push(request.postDataJSON());
  });
  const state = await page.evaluate(async () => {
    const storageKey = 'live2d-studio-speech';
    localStorage.setItem(storageKey, JSON.stringify({
      engine: 'cloud', cloudBaseUrl: 'https://api.siliconflow.cn/v1/audio/speech',
      cloudApiKey: 'local-only', cloudModel: 'fnlp/MOSS-TTSD-v0.5', cloudVoice: 'FunAudioLLM/CosyVoice2-0.5B:anna',
    }));
    const { SpeechEngine } = await import('/src/engine/speech.ts');
    // Keep the provider's request body and send it only to the local PCM endpoint.
    const engine = new SpeechEngine({ fetchImpl: (_, init) => fetch('/v1/audio/speech', init) });
    const restored = engine.getSnapshot().settings.cloudVoice;
    await engine.speak('restored');
    engine.updateSettings({ cloudModel: 'FunAudioLLM/CosyVoice2-0.5B' });
    await engine.speak('switched');
    engine.updateSettings({ cloudVoice: 'speech:my-voice:xyz' });
    engine.updateSettings({ cloudModel: 'fnlp/MOSS-TTSD-v0.5' });
    await engine.speak('custom');
    engine.updateSettings({ cloudBaseUrl: location.origin + '/v1' });
    const saved = JSON.parse(localStorage.getItem(storageKey));
    return { restored, status: engine.getSnapshot().status, cleared: saved.cloudApiKey === '' };
  });
  assert.deepEqual(state, { restored: 'fnlp/MOSS-TTSD-v0.5:anna', status: 'idle', cleared: true });
  assert.deepEqual(requests.map(r => [r.model, r.voice]), [
    ['fnlp/MOSS-TTSD-v0.5', 'fnlp/MOSS-TTSD-v0.5:anna'],
    ['FunAudioLLM/CosyVoice2-0.5B', 'FunAudioLLM/CosyVoice2-0.5B:anna'],
    ['fnlp/MOSS-TTSD-v0.5', 'speech:my-voice:xyz'],
  ]);
}, { middleware });

browserTest('Studio suspends music on pause, unloads on stop and closes audio on exit', async (_, { page, origin }) => {
  await page.goto(origin + '/__blank');
  const studio = await page.evaluateHandle(async () => {
    history.replaceState({}, '', '/?mode=manual');
    const { mountAudioStudio } = await import('/tests/helpers/mountAudioStudio.mjs');
    return mountAudioStudio();
  });
  const upload = () => page.locator('input[accept="audio/*"]').setInputFiles({
    name: 'tone.wav', mimeType: 'audio/wav', buffer: wave('mono'),
  });
  const groove = page.getByTestId('music-groove-toggle');
  const singing = page.getByTestId('music-singing-toggle');
  const toggle = page.getByTestId('music-play-toggle');
  await upload();
  await groove.click();
  await singing.click();
  await page.waitForFunction(() => window.__studioDemo.getMusicStats().ctxState === 'running');
  const graph = await page.evaluateHandle(async () => {
    const { acquireMediaAudioGraph } = await import('/src/engine/mediaAudioGraph.ts');
    return acquireMediaAudioGraph(document.querySelector('audio'));
  });
  const hearing = () => page.waitForFunction(({ ctx, audioEl, analyser }) => {
    if (ctx.state !== 'running' || audioEl.paused || audioEl.currentTime < 0.1) return false;
    const samples = new Float32Array(analyser.fftSize);
    analyser.getFloatTimeDomainData(samples);
    return samples.some(value => value > 0.05);
  }, graph);
  await hearing();
  await toggle.click();
  await page.waitForFunction(({ ctx }) => ctx.state === 'suspended', graph);
  assert.ok(await graph.evaluate(({ audioEl }) => audioEl.paused && audioEl.readyState >= audioEl.HAVE_CURRENT_DATA));
  // Both optional analysers may be switched off while paused. The element still needs its graph.
  await groove.click();
  await singing.click();
  await toggle.click();
  await hearing();
  await page.getByTestId('music-stop-btn').click();
  await page.waitForFunction(({ ctx }) => ctx.state === 'suspended', graph);
  const unloaded = () => graph.evaluate(({ audioEl }) =>
    audioEl.paused && !audioEl.hasAttribute('src') && audioEl.readyState === audioEl.HAVE_NOTHING);
  assert.ok(await unloaded());
  await upload();
  await hearing();
  await studio.evaluate(unmount => unmount());
  await page.waitForFunction(({ ctx }) => ctx.state === 'closed', graph);
  assert.ok(await unloaded());
});

browserTest('groove and singing share one playing element and separate mono from antiphase stereo', async (_, { page, origin }) => {
  await page.goto(origin + '/__blank');
  const result = await page.evaluate(async () => {
    const { MusicBeatGrooveController } = await import('/src/engine/musicBeatGroove.ts');
    const { SingingLipSyncController } = await import('/src/engine/singingLipSync.ts');
    const { acquireMediaAudioGraph } = await import('/src/engine/mediaAudioGraph.ts');
    const audio = new Audio();
    const groove = new MusicBeatGrooveController();
    const singing = new SingingLipSyncController();
    const attached = [groove.attach(audio)];
    const graph = acquireMediaAudioGraph(audio);
    const lazy = !graph.midSide;
    attached.push(singing.attach(audio), groove.attach(audio), singing.attach(audio));
    const { midAnalyser, sideAnalyser } = graph.midSide;
    const peak = node => {
      const samples = new Float32Array(node.fftSize);
      node.getFloatTimeDomainData(samples);
      return Math.max(...samples);
    };
    const tracks = [];
    for (const name of ['mono', 'anti']) {
      audio.src = '/' + name + '.wav';
      await audio.play();
      while (audio.currentTime < 0.25) await new Promise(requestAnimationFrame);
      tracks.push({ mid: peak(midAnalyser), side: peak(sideAnalyser), main: peak(graph.analyser) });
      audio.pause();
    }
    groove.dispose();
    singing.dispose();
    await graph.ctx.close();
    const closed = groove.attach(audio);
    return { attached, lazy, tracks, closed };
  });
  assert.ok(result.attached.every(Boolean));
  assert.ok(result.lazy);
  const [mono, anti] = result.tracks;
  assert.ok(mono.mid > 0.2 && mono.side < 0.001);
  assert.ok(Math.abs(mono.main - mono.mid) < 0.01);
  assert.ok(anti.side > 0.2 && anti.mid < 0.001);
  assert.equal(result.closed, false);
}, { middleware });

browserTest('music controllers stop spectrum reads on disable, pause, end, failure and unload', async (_, { page, origin }) => {
  await page.goto(origin + '/__blank');
  const samples = await page.evaluate(async () => {
    const { MusicBeatGrooveController } = await import('/src/engine/musicBeatGroove.ts');
    const { SingingLipSyncController } = await import('/src/engine/singingLipSync.ts');
    const { acquireMediaAudioGraph } = await import('/src/engine/mediaAudioGraph.ts');
    const audio = new Audio('/mono.wav');
    const groove = new MusicBeatGrooveController();
    const singing = new SingingLipSyncController();
    groove.attach(audio);
    singing.attach(audio);
    const graph = acquireMediaAudioGraph(audio);
    const nodes = [graph.analyser, graph.midSide.midAnalyser, graph.midSide.sideAnalyser];
    const reads = [0, 0, 0];
    nodes.forEach((node, index) => {
      const read = node.getByteFrequencyData.bind(node);
      node.getByteFrequencyData = data => {
        reads[index]++;
        read(data);
      };
    });
    const sample = enabled => {
      reads.fill(0);
      groove.resetTrack(false);
      singing.resetTrack(false);
      const beat = groove.sample(1 / 60, enabled);
      const mouth = singing.sample(1 / 60, enabled);
      return { reads: [...reads], open: mouth.mouthOpenY, bpm: beat.detectedBpm };
    };
    await audio.play();
    const playing = sample(true);
    const disabled = sample(false);
    audio.pause();
    const paused = sample(true);
    await graph.ctx.suspend();
    groove.resumeIfNeeded();
    await audio.play();
    while (graph.ctx.state !== 'running') await new Promise(requestAnimationFrame);
    const resumed = sample(true);
    const ended = new Promise(resolve => audio.addEventListener('ended', () => resolve(sample(true)), { once: true }));
    audio.currentTime = audio.duration - 0.05;
    const endedSample = await ended;
    const failed = new Promise(resolve => audio.addEventListener('error', () => resolve(sample(true)), { once: true }));
    audio.src = URL.createObjectURL(new Blob(['invalid audio']));
    const failedSample = await failed;
    URL.revokeObjectURL(audio.src);
    audio.removeAttribute('src');
    audio.load();
    const unloaded = sample(true);
    await graph.ctx.close();
    return { playing, resumed, disabled, paused, endedSample, failedSample, unloaded };
  });
  for (const [state, sample] of Object.entries(samples)) {
    if (state === 'playing' || state === 'resumed') assert.ok(sample.reads.every(n => n > 0), state);
    else assert.deepEqual(sample, { reads: [0, 0, 0], open: 0, bpm: 0 }, state);
  }
}, { middleware });

browserTest('an element can retry before binding, but cannot take a second media source', async (_, { page, origin }) => {
  await page.goto(origin + '/__blank');
  const result = await page.evaluate(async () => {
    const { acquireMediaAudioGraph } = await import('/src/engine/mediaAudioGraph.ts');
    const audio = new Audio();
    const ctor = window.AudioContext;
    delete window.AudioContext;
    const unavailable = acquireMediaAudioGraph(audio);
    window.AudioContext = ctor;
    const retried = acquireMediaAudioGraph(audio);
    const other = new Audio();
    retried.ctx.createMediaElementSource(other);
    const duplicate = [acquireMediaAudioGraph(other), acquireMediaAudioGraph(other)];
    await retried.ctx.close();
    return { unavailable, recovered: Boolean(retried), duplicate };
  });
  assert.deepEqual(result, { unavailable: null, recovered: true, duplicate: [null, null] });
});

browserTest('microphone speed controls a real player stream at 60 and 144 Hz and stop returns to rest', async (_, { page, origin }) => {
  await page.goto(origin + '/__blank');
  const runs = await page.evaluate(async () => {
    const { AudioLipSyncAnalyzer } = await import('/node_modules/banana-live2d-player/dist/lipsync.js');
    const { createMicLipEnvelopeState, stepMicLipSpeed } = await import('/src/engine/micLipEnvelope.ts');
    const ctx = new AudioContext();
    const source = ctx.createOscillator();
    const gain = ctx.createGain();
    const dest = ctx.createMediaStreamDestination();
    source.connect(gain).connect(dest);
    source.start();
    await ctx.resume();
    // Let the stream and the analyser window fill before advancing the simulated frame clock.
    const settle = async () => {
      const readyAt = ctx.currentTime + 0.25;
      while (ctx.currentTime < readyAt) await new Promise(requestAnimationFrame);
    };
    const runs = [];
    for (const [fps, speed] of [[60, 0.35], [60, 1], [144, 1], [60, 0.75], [60, Number.NaN]]) {
      gain.gain.value = 1;
      const analyzer = new AudioLipSyncAnalyzer({ getUserMedia: async () => dest.stream.clone() });
      const scratch = createMicLipEnvelopeState();
      const sample = () => {
        const face = { ParamMouthOpenY: 0, ParamMouthForm: 0.25, ParamMouthFunnel: 0, ParamMouthPucker: 0 };
        stepMicLipSpeed(face, analyzer, scratch, 1 / fps, 0.35, 1, speed);
        return face.ParamMouthOpenY;
      };
      await analyzer.start();
      await settle();
      let open = 0;
      for (let i = 0; i < Math.round(fps / 12); i++) open = sample();
      for (let i = 0; i < fps; i++) sample();
      gain.gain.value = 0;
      await settle();
      let dip = 0;
      for (let i = 0; i < Math.round(fps * 0.045); i++) dip = sample();
      let quiet = dip;
      for (let i = 0; i < 2 * fps; i++) quiet = sample();
      gain.gain.value = 1;
      await settle();
      let resumed = 0;
      for (let i = 0; i < fps / 2; i++) resumed = sample();
      analyzer.stop();
      runs.push({ open, dip, quiet, resumed, stopped: sample() });
    }
    source.stop();
    dest.stream.getTracks().forEach(track => track.stop());
    await ctx.close();
    return runs;
  });
  const [slow, fast, highRefresh, standard, fallback] = runs;
  assert.ok(slow.open > 0 && fast.open > slow.open * 1.5, JSON.stringify(runs));
  assert.ok(Math.abs(fast.open - highRefresh.open) < 0.1, JSON.stringify(runs));
  assert.ok(Math.abs(standard.open - fallback.open) < 0.05, JSON.stringify(runs));
  assert.ok(runs.every(run => run.dip > 0.1 && run.quiet < 0.02 && run.resumed > 0.3 && run.stopped === 0), JSON.stringify(runs));
});
