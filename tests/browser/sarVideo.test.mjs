import assert from 'node:assert/strict';
import { browserTest } from '../helpers/browser.mjs';

browserTest('SAR cancels an active WebCodecs session and hands only completed video to the player', async (_, { page, origin }) => {
  await page.goto(origin + '/__blank');
  const outcomes = await page.evaluate(async () => {
    const { runSarVideoExport } = await import('/src/sarCard/sarCardInteraction.ts');
    const { BufferTarget, CanvasSource, Output, WebMOutputFormat } = await import('/src/sarCard/sarVideoEncoder.ts');
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 64;
    const ctx = canvas.getContext('2d');
    const run = async stop => {
      const controller = new AbortController();
      const output = new Output({ target: new BufferTarget(), format: new WebMOutputFormat() });
      const source = new CanvasSource(canvas, { codec: 'vp9', bitrate: 100_000 });
      output.addVideoTrack(source, { frameRate: 30 });
      const progress = [];
      const urls = [];
      let done = 0;
      let video;
      const outcome = await runSarVideoExport({
        isAborted: () => controller.signal.aborted,
        labels: { preparing: 'start', rendering: p => p, muxing: 'finish' },
        startSession: async () => {
          await output.start();
          return {
            frameCount: 3, ext: 'webm',
            addFrame: async i => {
              await source.add(i / 30, 1 / 30);
              if (stop === 'frame') controller.abort();
            },
            finalize: async () => {
              await output.finalize();
              if (stop === 'finalize') controller.abort();
              return output.target.buffer;
            },
            cancel: () => output.cancel(),
          };
        },
        renderFrame: time => {
          ctx.fillStyle = time === 0 ? 'red' : 'blue';
          ctx.fillRect(0, 0, 64, 64);
        },
        createObjectUrl: (buffer, ext) => {
          const url = URL.createObjectURL(new Blob([buffer], { type: 'video/' + ext }));
          urls.push(url);
          return url;
        },
        onBusy: value => progress.push(value),
        onComplete: url => {
          video = document.createElement('video');
          video.src = url;
        },
        onError: error => { throw error; },
        onFinally: () => done++,
      });
      try {
        if (video) await new Promise((resolve, reject) => {
          video.onloadeddata = resolve;
          video.onerror = () => reject(video.error);
        });
        return { outcome, state: output.state, progress, done, urls: urls.length, width: video?.videoWidth };
      } finally {
        for (const url of urls) URL.revokeObjectURL(url);
      }
    };
    return [await run('frame'), await run('finalize'), await run('complete')];
  });
  const [during, after, completed] = outcomes;
  for (const result of outcomes) assert.equal(result.done, 1);
  for (const result of [during, after]) {
    assert.equal(result.outcome, 'aborted');
    assert.equal(result.urls, 0);
  }
  assert.equal(during.state, 'canceled');
  assert.equal(after.state, 'finalized');
  assert.equal(completed.outcome, 'completed');
  assert.equal(completed.width, 64);
  assert.equal(completed.urls, 1);
  assert.equal(completed.progress[0], 'start');
  assert.equal(completed.progress.at(-1), 'finish');
  assert.ok(completed.progress.some(value => typeof value === 'number' && value >= 0 && value <= 100));
});
