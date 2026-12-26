import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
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
    window.closePlaybackDevice = () => taps.at(-1).context.close();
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
  const status = hasText => lab.getByRole('status').filter({ hasText });
  const choose = async (file, expected = /^Ready/) => {
    const [picker] = await Promise.all([page.waitForEvent('filechooser'), button('Choose WAV').click()]);
    await picker.setFiles(file);
    await status(expected).waitFor();
    assert.equal(await page.evaluate(() => window.audible()), false);
  };
  const play = async hz => {
    await button('Play').click();
    await button('Stop playback').waitFor();
    await button('Accept asset check').waitFor();
    await page.waitForFunction(() => window.audible());
    assert.equal(await page.evaluate(() => window.lastBufferRate), hz);
    await page.waitForFunction(() => document.querySelector('#voice-lab meter')?.value > 0.01);
  };
  return { lab, button, status, choose, play };
}

// Studio's inspector displays the live character pose after motion and lip sync
// have been applied. It is independent of the lab's audio level meter.
async function revealMouth(page) {
  await page.keyboard.press('Control+k');
  const search = page.getByRole('dialog').getByRole('combobox');
  await search.fill('ParamMouthOpenY');
  await search.press('Enter');
  await page.locator('[data-parameter=ParamMouthOpenY] input:focus').waitFor();
}

function expectMouth(page, open) {
  return page.waitForFunction(open => {
    const value = document.querySelector('[data-parameter=ParamMouthOpenY] input')?.valueAsNumber;
    return open ? value > 0.5 : value < 0.05;
  }, open);
}

browserTest('voice lab is opt-in, drives the active character and releases its mouth on stop or close',
  async (t, { page, origin }) => {
    await page.goto(origin + '/');
    await page.getByTestId('outfit-accessories-toggle').waitFor();
    assert.equal(await page.locator('#voice-lab').count(), 0);

    const { lab, button, status, choose, play } = await openLab(page, origin);
    await revealMouth(page);
    await choose(tone);
    await expectMouth(page, false);
    await play(24000);
    await button('Collapse').click();
    await button('Expand').waitFor();
    assert.equal(await page.evaluate(() => window.audible()), true);
    await expectMouth(page, true);
    await button('Expand').click();
    await button('Stop playback').click();
    await status(/^Stopped/).waitFor();
    await button('Check assets').waitFor();
    await page.waitForFunction(() => !window.audible() && document.querySelector('#voice-lab meter')?.value === 0);
    await expectMouth(page, false);

    await lab.getByRole('combobox', { name: 'Playback rate' }).selectOption('48000');
    await play(48000);
    await expectMouth(page, true);
    if (existsSync(new URL('../../public/characters/sori/rig.json', import.meta.url))) {
      await page.getByRole('button', { name: /Switch Character · LangCore/ }).click();
      await page.getByRole('dialog').getByRole('button', { name: 'Sori', exact: true }).click();
      await page.getByRole('button', { name: /Switch Character · Sori/ }).waitFor();
      await revealMouth(page);
      await expectMouth(page, true);
      assert.equal(await page.evaluate(() => window.audible()), true);
    } else {
      t.diagnostic('Single-pack source archive: testing both rates with the default character');
    }
    await button('Close').click();
    await lab.waitFor({ state: 'hidden' });
    await page.waitForFunction(() => !window.audible());
    await expectMouth(page, false);
  });

browserTest('the lab previews a local test signal, rejects a truncated WAV and plays a new file to completion',
  async (_, { page, origin }) => {
    const { button, status, choose, play } = await openLab(page, origin);
    assert.equal(await page.evaluate(() => window.audible()), false);
    await button('Test tone').click();
    await page.waitForFunction(() => window.audible());
    await status(/^Finished/).waitFor();
    await button('Check assets').waitFor();
    await choose({ ...tone, buffer: tone.buffer.subarray(0, 64) }, /^Unsupported WAV/);
    assert.equal(await button('Play').isDisabled(), true);
    await choose({ ...tone, name: 'short.wav', buffer: pcm16ToWav(pcm.subarray(0, 2 * rate * 2), rate) });
    await play(24000);
    await status(/^Finished/).waitFor();
    await page.waitForFunction(() => !window.audible() && document.querySelector('#voice-lab meter')?.value === 0);
    assert.equal(await button('Play').isEnabled(), true);
  });

browserTest('after the browser closes the output, replay needs a fresh click and reuses the chosen WAV',
  async (_, { page, origin }) => {
    const { button, status, choose, play } = await openLab(page, origin);
    await choose(tone);
    await play(24000);
    await page.evaluate(() => window.closePlaybackDevice());
    await status(/^Playback interrupted/).waitFor();
    assert.equal(await page.evaluate(() => window.audible()), false);
    await play(24000);
    await button('Stop playback').click();
    await status(/^Stopped/).waitFor();
  });

// Send the first bytes of a real texture so cancellation interrupts a live HTTP
// response. Initial Studio loading and all other requests go straight to Vite.
const texture = rig.parts[0].src;
const path = new URL(texture, 'http://127.0.0.1/').pathname;
const bytes = readFileSync(new URL('../../public/' + texture, import.meta.url));
let hold;
function middleware(req, res, next) {
  if (!hold || req.url !== path) return next();
  res.writeHead(200, {
    'Content-Type': texture.endsWith('.webp') ? 'image/webp' : 'image/png',
    'Content-Length': bytes.length,
  });
  res.write(bytes.subarray(0, 64));
  hold.promise.then(() => {
    if (!res.destroyed) res.end(bytes.subarray(64));
  });
}

async function duringCheck(page, button, action) {
  hold = Promise.withResolvers();
  try {
    const url = new URL(path, page.url()).href;
    const [response] = await Promise.all([page.waitForResponse(url), button.click()]);
    await action(response.request());
  } finally {
    hold.resolve();
    hold = undefined;
  }
}

browserTest('cancelling the default character check leaves playback live and cutting playback lets a retry finish',
  async (_, { page, origin }) => {
    const { button, status, choose, play } = await openLab(page, origin);
    await choose(tone);
    await play(24000);
    await duringCheck(page, button('Accept asset check'), async request => {
      await Promise.all([
        page.waitForEvent('requestfailed', failed => failed === request),
        button('Cancel check').click(),
      ]);
      await status(/^Cancelled/).waitFor();
      assert.equal(await page.evaluate(() => window.audible()), true);
    });
    await duringCheck(page, button('Check assets'), async () => {
      await button('Stop playback').click();
      await page.waitForFunction(() => !window.audible());
      assert.equal(await button('Cancel check').isVisible(), true);
    });
    const count = new Set(rig.parts.map(part => part.src)).size;
    assert.ok((await status(/^Done/).innerText()).includes(`${count}/${count}`));
    assert.equal(await page.evaluate(() => window.audible()), false);
  }, { middleware });
