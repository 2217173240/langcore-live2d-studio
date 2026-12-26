import assert from 'node:assert/strict';
import { pcm16ToWav } from '../../scripts/agent-gemini-live.mjs';
import { browserTest } from '../helpers/browser.mjs';

const wav = 'data:audio/wav;base64,' + pcm16ToWav(Buffer.alloc(4_800)).toString('base64');

browserTest('Studio probes real images and audio, rejects damaged files and releases cancelled loads', async (t, { page, origin }) => {
  await page.goto(origin + '/__blank');
  const results = await page.evaluate(async wav => {
    const { validateMedia } = await import('/src/hooks/validateMedia.ts');
    const image = await (await fetch('/model/avatar.png')).blob();
    const audio = await (await fetch(wav)).blob();
    const results = [];
    for (const [kind, file] of [['image', image], ['audio', audio]]) {
      const url = URL.createObjectURL(file);
      const broken = URL.createObjectURL(file.slice(0, 4, file.type));
      try {
        const valid = await validateMedia(url, kind);
        const damaged = await validateMedia(broken, kind);
        const probe = kind === 'image' ? new Image() : new Audio();
        const controller = new AbortController();
        const pending = validateMedia(url, kind, () => probe, controller.signal);
        const started = probe.getAttribute('src') === url;
        controller.abort();
        const aborted = await pending;
        const released = !probe.getAttribute('src');
        const cancelled = await validateMedia(url, kind, undefined, controller.signal);
        results.push({ kind, valid, damaged, started, aborted, released, cancelled });
      } finally {
        URL.revokeObjectURL(url);
        URL.revokeObjectURL(broken);
      }
    }
    return results;
  }, wav);
  for (const [index, kind] of ['image', 'audio'].entries()) {
    assert.deepEqual(results[index], {
      kind, valid: true, damaged: false, started: true, aborted: false, released: true, cancelled: false,
    });
  }
});

browserTest('audio metadata needs a grace period and a healthy decoder when canplay is unavailable', async (t, { page, origin }) => {
  await page.goto(origin + '/__blank');
  const result = await page.evaluate(async wav => {
    const { validateMedia } = await import('/src/hooks/validateMedia.ts');
    async function probe(fail, suppressError) {
      const audio = new Audio();
      audio.addEventListener('canplay', event => event.stopImmediatePropagation());
      if (suppressError) audio.addEventListener('error', event => event.stopImmediatePropagation());
      let metadata = false;
      audio.addEventListener('loadedmetadata', () => {
        metadata = audio.duration > 0 && Number.isFinite(audio.duration);
        if (fail) setTimeout(() => { audio.src = 'data:audio/wav;base64,AAAA'; }, 0);
      });
      const valid = await validateMedia(wav, 'audio', () => audio);
      return { metadata, valid, released: !audio.getAttribute('src') };
    }
    return Promise.all([probe(false, false), probe(true, false), probe(true, true)]);
  }, wav);
  assert.deepEqual(result, [true, false, false].map(valid => ({ metadata: true, valid, released: true })));
});

browserTest('a silent media probe holds its source until the 12-second timeout, then releases it', async (t, { page, origin }) => {
  await page.clock.install({ time: 0 });
  await page.goto(origin + '/__blank');
  await page.clock.pauseAt(60_000);
  const probe = await page.evaluateHandle(async () => {
    const { validateMedia } = await import('/src/hooks/validateMedia.ts');
    const audio = new Audio();
    const media = new MediaSource();
    const url = URL.createObjectURL(media);
    const opened = new Promise(resolve => media.addEventListener('sourceopen', resolve, { once: true }));
    let valid = null;
    const pending = validateMedia(url, 'audio', () => audio).then(result => { valid = result; });
    await Promise.race([opened, pending]);
    return {
      read: () => ({ valid, attached: audio.hasAttribute('src'), error: audio.error?.code ?? null }),
      release: () => URL.revokeObjectURL(url),
    };
  });
  try {
    await page.clock.fastForward(11_999);
    assert.deepEqual(await probe.evaluate(p => p.read()), { valid: null, attached: true, error: null });
    await page.clock.fastForward(1);
    assert.deepEqual(await probe.evaluate(p => p.read()), { valid: false, attached: false, error: null });
  } finally {
    await probe.evaluate(p => p.release());
    await probe.dispose();
  }
});
