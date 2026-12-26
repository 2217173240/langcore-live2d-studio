import assert from 'node:assert/strict';
import { pcm16ToWav } from '../../scripts/agent-gemini-live.mjs';
import { browserTest } from '../helpers/browser.mjs';

browserTest('recording waits for the performance and exports playable WebM even with an MP4 preference', async (t, { page, origin }) => {
  const release = Promise.withResolvers();
  t.after(release.resolve);
  await page.route('**/delayed.wav', async route => {
    await release.promise;
    await route.continue();
  });
  await page.goto(origin + '/?mode=manual');
  await page.getByTestId('outfit-accessories-toggle').waitFor();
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
    const visible = video.videoWidth > 0 && video.videoHeight > 0;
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
