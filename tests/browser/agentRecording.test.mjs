import assert from 'node:assert/strict';
import { pcm16ToWav } from '../../scripts/agent-gemini-live.mjs';
import { browserTest } from '../helpers/browser.mjs';

browserTest('recording waits for the performance and exports playable WebM even with an MP4 preference', async (t, { page, origin }) => {
  const rig = Promise.withResolvers();
  const release = Promise.withResolvers();
  let audioRequested = false;
  t.after(() => { rig.resolve(); release.resolve(); });
  await page.setViewportSize({ width: 1024, height: 512 });
  await page.route('**/model/rig.json*', async route => {
    await rig.promise;
    await route.continue();
  });
  await page.route('**/delayed.wav', async route => {
    audioRequested = true;
    await release.promise;
    await route.continue();
  });
  await page.goto(origin + '/?mode=manual&char=langcore');
  await page.getByText('Loading model...').waitFor();
  await page.keyboard.press('Tab');
  await page.waitForFunction(async () => {
    const status = await (await fetch('/api/agent/status')).json();
    return status.clients.some(client => client.primary && client.canRecord);
  });
  // Observe browser-owned tracks without changing the stream or its recording settings.
  const tracks = await page.evaluateHandle(() => {
    const captured = [];
    const capture = HTMLCanvasElement.prototype.captureStream;
    HTMLCanvasElement.prototype.captureStream = function (...args) {
      const stream = capture.apply(this, args);
      captured.push(...stream.getVideoTracks());
      return stream;
    };
    return captured;
  });
  const requested = page.waitForRequest(origin + '/delayed.wav');
  const upload = page.waitForRequest(r => new URL(r.url()).pathname === '/api/agent/upload-export');
  const response = await page.request.post(origin + '/api/agent/perform', { data: {
    speech: { audioUrl: '/delayed.wav' },
    record: { outputPath: 'performance.webm', mimeType: 'video/mp4' },
    keyframes: [{ t: 0, params: { ParamAngleX: -20 } }, { t: 1, params: { ParamAngleX: 20 } }],
  } });
  assert.ok(response.ok(), await response.text());
  // The next command reaches the same socket while the real character is still loading.
  const marker = await page.request.post(origin + '/api/agent/state', { data: { requestId: 'after-perform' } });
  assert.ok(marker.ok(), await marker.text());
  await page.waitForFunction(async () =>
    (await (await fetch('/api/agent/status')).json()).lastEvent?.requestId === 'after-perform');
  assert.equal(audioRequested, false, 'speech must not run ahead of the first character frame');
  rig.resolve();
  await requested;
  const waiting = await tracks.evaluate(list => list.some(track => track.readyState === 'live'));
  release.resolve();
  const request = await upload;
  const bytes = request.postDataBuffer();
  assert.ok(bytes?.length);
  assert.equal(new URL(request.url()).searchParams.get('path'), 'performance.webm');
  assert.match(request.headers()['content-type'], /^video\/webm\b/i);
  assert.deepEqual([...bytes.subarray(0, 4)], [0x1a, 0x45, 0xdf, 0xa3]);
  assert.equal(waiting, false);
  assert.ok(await tracks.evaluate(list => list.length > 0 && list.every(track => track.readyState === 'ended')));
  const decoded = await page.evaluate(async data => {
    const video = document.createElement('video');
    video.muted = true;
    video.src = 'data:video/webm;base64,' + data;
    await video.play();
    const ctx = document.createElement('canvas').getContext('2d');
    ctx.drawImage(video, 0, 0, 32, 32);
    const visible = video.videoWidth > 0 && video.videoHeight > 0 &&
      ctx.getImageData(0, 0, 32, 32).data.some((value, i) => i % 4 === 3 && value > 0);
    video.pause();
    return visible;
  }, bytes.toString('base64'));
  assert.ok(decoded);
}, {
  middleware(req, res, next) {
    if (req.url !== '/delayed.wav') return next();
    res.writeHead(200, { 'Content-Type': 'audio/wav' }).end(pcm16ToWav(Buffer.alloc(24_000)));
  },
});

browserTest('suspending frame delivery discards partial video while the performance queue continues', async (_, { page, origin }) => {
  const uploads = [];
  const events = [];
  const tail = Promise.withResolvers();
  page.on('request', request => {
    const url = new URL(request.url());
    if (url.pathname === '/api/agent/upload-export') uploads.push(url.searchParams.get('path'));
  });
  page.on('websocket', socket => {
    if (new URL(socket.url()).pathname !== '/ws/agent-driver') return;
    socket.on('framesent', ({ payload }) => {
      const e = JSON.parse(payload);
      if (e.type !== 'event') return;
      events.push([e.requestId, e.event, e.component]);
      if (e.requestId === 'tail' && e.event === 'done') tail.resolve();
    });
  });
  await page.goto(origin + '/__blank');
  const engine = await page.evaluateHandle(async () => {
    const { AgentDriverEngine } = await import('/src/engine/agentDriver.ts');
    const { createDefaultParams } = await import('/src/types/live2d.ts');
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    const engine = new AgentDriverEngine({
      role: 'studio', getCanvas: () => canvas,
      getCapabilities: () => ({
        role: 'studio', characterId: 'langcore', availableCharacters: ['langcore'],
        expressions: [], props: [], canRecord: true,
      }),
    });
    const status = async () => (await fetch('/api/agent/status')).json();
    const perform = async (requestId, fields = {}) => {
      const res = await fetch('/api/agent/perform', { method: 'POST', body: JSON.stringify({ requestId, ...fields }) });
      if (!res.ok) throw new Error(await res.text());
    };
    const frame = createDefaultParams();
    const next = () => new Promise(requestAnimationFrame);
    engine.connect();
    while (!(await status()).clients.some(c => c.primary && c.canRecord)) await next();
    await perform('partial', {
      record: { outputPath: 'partial.webm' },
      keyframes: [{ t: 0, params: { ParamAngleX: 0 } }, { t: 1.2, params: { ParamAngleX: 24 } }],
    });
    await perform('suspended', { record: { outputPath: 'suspended.webm' } });
    await perform('tail');
    // Stop supplying frames only after real motion has reached the canvas.
    while (frame.ParamAngleX < 10) {
      await next();
      engine.sample(frame, 1 / 60);
      ctx.fillRect(frame.ParamAngleX * 5, 0, 8, 8);
    }
    engine.setFrameLoopSuspended(true);
    return engine;
  });
  await tail.promise;
  await engine.evaluate(driver => driver.dispose());
  assert.deepEqual(uploads, []);
  for (const id of ['partial', 'suspended']) {
    assert.equal(events.filter(([key, e, component]) => key === id && e === 'error' && component === 'recording').length, 1);
    assert.ok(events.some(([key, e]) => key === id && e === 'done'));
  }
});
