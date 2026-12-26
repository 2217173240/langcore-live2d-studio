import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { setTimeout as wait } from 'node:timers/promises';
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

async function observeAudio(target) {
  // Observe actual destination signals in muted Chrome. The parallel analysers
  // have no output connections and never supply audio to Studio.
  await target.addInitScript(() => {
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
}

async function openLab(page, origin, extra = '') {
  await observeAudio(page);
  await page.goto(origin + '/?mode=manual&voiceLab=1' + extra);
  await page.getByTestId('outfit-accessories-toggle').waitFor();
  return labControls(page);
}

async function labControls(page) {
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
    await button('Clear WAV').press('Enter');
    await button('Test tone').waitFor();
    assert.equal(await page.evaluate(() => window.audible()), false);
    await page.keyboard.press('Space');
    await page.waitForFunction(() => window.audible());
    await button('Stop playback').click();
    await page.waitForFunction(() => !window.audible());
    // The user can choose a corrected file under the same name.
    await choose({ ...tone, buffer: pcm16ToWav(pcm.subarray(0, 2 * rate * 2), rate) });
    await play(24000);
    assert.equal(await button('Clear WAV').isDisabled(), true);
    await status(/^Finished/).waitFor();
    await page.waitForFunction(() => !window.audible() && document.querySelector('#voice-lab meter')?.value === 0);
    assert.equal(await button('Play').isEnabled(), true);
  });

browserTest('the lab checks extensible WAV headers and plays a corrected 96 kHz PCM16 stereo file',
  async (_, { page, origin }) => {
    const { button, status, choose, play } = await openLab(page, origin);
    const standard = pcm16ToWav(pcm.subarray(0, 96000 * 4), 96000, 2);
    // WAVEFORMATEXTENSIBLE adds cbSize, valid bits, stereo mask and the PCM subtype.
    const extension = Buffer.from('1600 1000 03000000 01000000 0000 1000 800000aa00389b71'.replaceAll(' ', ''), 'hex');
    const wav = Buffer.concat([standard.subarray(0, 36), extension, standard.subarray(36)]);
    wav.writeUInt32LE(wav.length - 8, 4);
    wav.writeUInt32LE(40, 16);
    wav.writeUInt16LE(0xfffe, 20);
    const file = { name: 'stereo.wav', mimeType: 'application/octet-stream' };
    for (const [offset, value] of [
      [16, 38],  // short fmt chunk
      [36, 21], [36, 23], // extension too short or past the chunk
      [38, 12],  // only 12 valid bits
      [44, 3], [58, 0], // IEEE float or a foreign GUID with the PCM prefix
      [28, 0], [32, 2], // inconsistent byte rate or frame alignment
    ]) {
      const invalid = Buffer.from(wav);
      invalid.writeUInt16LE(value, offset);
      await choose({ ...file, buffer: invalid }, /^Unsupported WAV/);
      assert.equal(await button('Play').isDisabled(), true);
      await button('Clear WAV').click();
    }
    const tooLong = Buffer.from(wav);
    tooLong.writeUInt32LE(1000, 24);
    tooLong.writeUInt32LE(4000, 28);
    await choose({ ...file, buffer: tooLong }, /^Unsupported WAV/);
    await button('Clear WAV').click();
    await choose({ ...file, buffer: wav.subarray(0, -1) }, /^Unsupported WAV/);
    await choose({ ...file, buffer: wav });
    await play(24000);
    await status(/^Finished/).waitFor();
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

async function waitForBridge(origin, check) {
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    const state = await (await fetch(origin + '/api/agent/status')).json();
    if (check(state)) return state;
    await wait(25);
  }
  throw Error('Timed out waiting for the Studio bridge');
}

browserTest('a browser Pet takes over without inheriting the Studio WAV and hands playback back on tab close',
  async (t, { page, context, origin }) => {
    const owner = (role, characterId) => waitForBridge(origin, state =>
      state.clients.some(client => client.primary && client.role === role && client.characterId === characterId));
    await page.goto(origin + '/?mode=pet&character=langcore');
    await page.locator('canvas').first().waitFor();
    await owner('pet', 'langcore');
    assert.equal(await page.locator('#voice-lab').count(), 0);

    const studio = await openLab(page, origin, '&note=studio-only#local-view');
    const character = existsSync(new URL('../../public/characters/sori/rig.json', import.meta.url)) ? 'sori' : 'langcore';
    if (character === 'sori') {
      await page.getByRole('button', { name: /Switch Character · LangCore/ }).click();
      await page.getByRole('dialog').getByRole('button', { name: 'Sori', exact: true }).click();
    }
    const before = await owner('studio', character);
    const uploads = [];
    context.on('request', request => {
      if (request.postDataBuffer()?.length) uploads.push(new URL(request.url()).pathname);
    });
    await studio.choose({ ...tone, name: 'studio-only.wav' });
    await studio.play(24000);
    // Observe the newly opened document before it can start any audio.
    await observeAudio(context);
    const preview = { name: 'Open Pet preview', exact: true };
    const [pet] = await Promise.all([
      context.waitForEvent('page'),
      studio.lab.getByRole('link', preview).click(),
    ]);
    pet.setDefaultTimeout(15_000);
    const petLab = await labControls(pet);
    const url = new URL(pet.url());
    assert.equal(url.origin + url.pathname + url.hash, origin + '/');
    assert.deepEqual([...url.searchParams].sort(), [['character', character], ['mode', 'pet'], ['voiceLab', '1']]);
    assert.deepEqual(await pet.evaluate(() => [document.referrer, window.opener === null]), ['', true]);
    assert.equal(await petLab.lab.getByRole('link', preview).count(), 0);
    assert.equal(await petLab.button('Close').count(), 0);
    await petLab.lab.getByText('No file selected', { exact: true }).filter({ visible: true }).waitFor();
    const during = await owner('pet', character);
    await studio.status(/^Playback interrupted/).waitFor();
    await page.waitForFunction(() => !window.audible(), null, { polling: 50 });
    assert.deepEqual(await pet.evaluate(() => [window.lastBufferRate, window.audible()]), [undefined, false]);
    await petLab.button('Test tone').click();
    await pet.waitForFunction(() => window.audible());
    assert.equal(await page.evaluate(() => window.audible()), false);
    await petLab.status(/^Finished/).waitFor();
    await pet.close();
    await page.bringToFront();
    const after = await owner('studio', character);
    assert.equal(after.primaryClientId, before.primaryClientId);
    assert.equal(await page.evaluate(() => window.audible()), false);
    await studio.play(24000);
    assert.deepEqual(uploads, []);
    t.diagnostic(JSON.stringify({ character, owners: [before, during, after].map(s => s.primaryClientId) }));
  });

for (const queued of [false, true]) {
  browserTest(`the new Studio defers local replay while a former primary has ${queued ? 'queued' : 'playing'} audio`,
    async (_, { page, context, origin }) => {
      const post = async (path, payload) => {
        const response = await fetch(origin + '/api/agent/' + path, { method: 'POST', body: JSON.stringify(payload) });
        assert.equal(response.status, 200);
        return response.json();
      };
      const until = check => waitForBridge(origin, check);
      await openLab(page, origin);
      await page.mouse.click(5, 5);
      await until(s => s.connectedClients === 1 && s.primaryClientId);
      // This explicitly addressed gesture outlasts its audio and survives
      // a primary-only interruption of the next clip.
      if (queued) {
        const short = pcm16ToWav(pcm.subarray(0, 2 * rate * 2), rate);
        await post('perform', {
          target: 'studio', requestId: 'gesture', durationSec: 45,
          speech: { audioBase64: short.toString('base64'), audioMime: 'audio/wav' },
        });
        await page.waitForFunction(() => window.audible());
      }
      const first = await post('perform', {
        target: queued ? 'primary' : 'studio',
        speech: { audioBase64: tone.buffer.toString('base64'), audioMime: 'audio/wav' },
      });
      if (queued) {
        await until(s => s.queueLength === 1);
        await page.waitForFunction(() => !window.audible());
      } else await page.waitForFunction(() => window.audible());

      const next = await context.newPage();
      const { button, status, choose, play } = await openLab(next, origin);
      await choose(tone);
      await until(s => s.connectedClients === 2 && s.primaryClientId && s.primaryClientId !== first.audioOwnerClientId);
      await button('Play').click();
      await status(/^Audio busy/).waitFor();
      assert.equal(await next.evaluate(() => window.audible()), false);
      if (queued) {
        await post('interrupt', { target: 'primary' });
        await until(s => s.queueLength === 0 && s.activeRequestId === 'gesture' && !s.hasPendingAudio);
      } else {
        // Starting a preview must not cut another Studio's explicit performance.
        assert.equal(await page.evaluate(() => window.audible()), true);
        await page.close();
        await until(s => s.connectedClients === 1 && s.activeRequestId === null);
      }
      await play(24000);
    });
}

browserTest('stopping while the bridge is stalled cancels the pending preview and a retry stays usable',
  async (_, { page, origin }) => {
    const { button, status, choose, play } = await openLab(page, origin);
    await choose(tone);
    const [request] = await Promise.all([
      page.waitForRequest(origin + '/api/agent/status'),
      button('Play').click(),
    ]);
    await Promise.all([
      page.waitForEvent('requestfailed', failed => failed === request),
      button('Stop playback').click(),
    ]);
    await status(/^Stopped/).waitFor();
    assert.equal(await page.evaluate(() => window.audible()), false);
    await play(24000);
  }, {
    middleware(req, _res, next) {
      // Hold only this optional read until the browser aborts it. The real
      // WebSocket bridge continues to elect a primary and deliver commands.
      if (req.url !== '/api/agent/status') next();
    },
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
