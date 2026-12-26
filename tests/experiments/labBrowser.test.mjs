import assert from 'node:assert/strict';
import rig from '../../public/model/rig.json' with { type: 'json' };
import { pcm16ToWav } from '../../scripts/agent-gemini-live.mjs';
import { browserTest } from '../helpers/browser.mjs';

// Longer than a browser assertion timeout, so natural completion cannot pass a cut.
const rate = 24000;
const pcm = Buffer.alloc(25 * rate * 2);
for (let i = 0; i < pcm.length / 2; i++) {
  pcm.writeInt16LE(Math.round(14000 * Math.sin(2 * Math.PI * 240 * i / rate)), i * 2);
}
const tone = { name: 'tone.wav', mimeType: 'audio/wav', buffer: pcm16ToWav(pcm, rate) };

async function openLab(page, origin) {
  // Observe actual destination signals in muted Chrome. The parallel analysers
  // have no output connections and never supply audio to Studio.
  await page.addInitScript(() => {
    const taps = [];
    const connect = AudioNode.prototype.connect;
    AudioNode.prototype.connect = function (...args) {
      const result = connect.apply(this, args);
      if (args[0] === this.context.destination) {
        const tap = this.context.createAnalyser();
        connect.call(this, tap);
        taps.push(tap);
      }
      return result;
    };
    const samples = new Float32Array(2048);
    window.audible = () => taps.some(tap => {
      if (tap.context.state !== 'running') return false;
      tap.getFloatTimeDomainData(samples);
      return samples.some(sample => Math.abs(sample) > 0.01);
    });
    const start = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function (...args) {
      const result = start.apply(this, args);
      window.lastBufferRate = this.buffer?.sampleRate;
      return result;
    };
  });
  await page.goto(origin + '/?mode=manual&voiceLab=1');
  await page.getByTestId('outfit-accessories-toggle').waitFor();
  const lab = page.getByRole('complementary', { name: 'Offline voice lab' });
  await lab.waitFor();
  const button = name => lab.getByRole('button', { name, exact: true });
  const [picker] = await Promise.all([page.waitForEvent('filechooser'), button('Choose WAV').click()]);
  await picker.setFiles(tone);
  await lab.getByRole('status').filter({ hasText: /^Ready/ }).waitFor();
  assert.equal(await page.evaluate(() => window.audible()), false);
  const play = async hz => {
    await button('Play').click();
    await button('Stop playback').waitFor();
    await page.waitForFunction(() => window.audible());
    assert.equal(await page.evaluate(() => window.lastBufferRate), hz);
    await page.waitForFunction(() => document.querySelector('#voice-lab meter')?.value > 0.01);
  };
  return { lab, button, play };
}

browserTest('voice lab is opt-in, keeps playing when collapsed and cuts real output on stop or close',
  async (_, { page, origin }) => {
    await page.goto(origin + '/');
    await page.getByTestId('outfit-accessories-toggle').waitFor();
    assert.equal(await page.locator('#voice-lab').count(), 0);

    const { lab, button, play } = await openLab(page, origin);
    await play(24000);
    await button('Collapse').click();
    await button('Expand').waitFor();
    assert.equal(await page.evaluate(() => window.audible()), true);
    await button('Expand').click();
    await button('Stop playback').click();
    await lab.getByRole('status').filter({ hasText: /^Stopped/ }).waitFor();
    await page.waitForFunction(() => !window.audible() && document.querySelector('#voice-lab meter')?.value === 0);

    await lab.getByRole('combobox', { name: 'Playback rate' }).selectOption('48000');
    await play(48000);
    await button('Close').click();
    await lab.waitFor({ state: 'hidden' });
    await page.waitForFunction(() => !window.audible());
  });

// Hold one real texture transfer at a known point in each scan. Let the local
// server provide all bytes, including on a successful retry after cancellation.
async function duringCheck(page, button, action) {
  const release = Promise.withResolvers();
  const pattern = new URL('/model/parts/*', page.url()).href;
  await page.route(pattern, async route => {
    await release.promise;
    await route.fallback();
  }, { times: 1 });
  try {
    const [request] = await Promise.all([page.waitForRequest(pattern), button('Check assets').click()]);
    await button('Cancel check').waitFor();
    await action(request, release.resolve);
  } finally {
    release.resolve();
  }
}

browserTest('cancelling the default character check leaves playback live and cutting playback lets a retry finish',
  async (_, { page, origin }) => {
    const { lab, button, play } = await openLab(page, origin);
    const status = hasText => lab.getByRole('status').filter({ hasText });
    await play(24000);
    await duringCheck(page, button, async (request, release) => {
      const cancelled = page.waitForEvent('requestfailed', failed => failed === request);
      await button('Cancel check').click();
      release();
      await cancelled;
      await status(/^Cancelled/).waitFor();
      assert.equal(await page.evaluate(() => window.audible()), true);
    });
    await duringCheck(page, button, async () => {
      await button('Stop playback').click();
      await page.waitForFunction(() => !window.audible());
      assert.equal(await button('Cancel check').isVisible(), true);
    });
    const count = new Set(rig.parts.map(part => part.src)).size;
    assert.ok((await status(/^Done/).innerText()).includes(`${count}/${count}`));
    assert.equal(await page.evaluate(() => window.audible()), false);
  });
