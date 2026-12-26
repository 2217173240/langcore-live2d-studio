import assert from 'node:assert/strict';
import { setTimeout as wait } from 'node:timers/promises';
import { pcm16ToWav } from '../../scripts/agent-gemini-live.mjs';
import { browserTest } from '../helpers/browser.mjs';

function tone(seconds, hz) {
  const rate = 24000;
  const samples = Buffer.alloc(seconds * rate * 2);
  for (let i = 0; i < samples.length / 2; i++) {
    samples.writeInt16LE(Math.round(12000 * Math.sin(2 * Math.PI * hz * i / rate)), 2 * i);
  }
  return pcm16ToWav(samples, rate);
}

// Read both real output graphs without connecting any extra sound to the device.
function observeOutput() {
  const taps = [];
  const connect = AudioNode.prototype.connect;
  AudioNode.prototype.connect = function (...args) {
    const result = connect.apply(this, args);
    if (this instanceof MediaElementAudioSourceNode) window.agentAudio = this.mediaElement;
    if (args[0] === this.context.destination) {
      const tap = this.context.createAnalyser();
      connect.call(this, tap);
      taps.push(tap);
    }
    return result;
  };
  const samples = new Float32Array(2048);
  window.outputRms = () => Math.max(0, ...taps.map(tap => {
    tap.getFloatTimeDomainData(samples);
    return Math.sqrt(samples.reduce((sum, value) => sum + value * value, 0) / samples.length);
  }));
}

browserTest('an explicit Studio performance cuts a playing Pet preview only when it carries audio',
  async (t, { page, context, origin }) => {
    await context.addInitScript(observeOutput);
    await page.goto(origin + '/?mode=manual&voiceLab=1');
    await page.getByTestId('outfit-accessories-toggle').waitFor();
    const [pet] = await Promise.all([
      context.waitForEvent('page'),
      page.getByRole('link', { name: 'Open Pet preview' }).click(),
    ]);
    const panel = pet.getByRole('complementary', { name: 'Offline voice lab' });
    await panel.locator('input[type=file]').setInputFiles({
      name: 'preview.wav', mimeType: 'audio/wav', buffer: tone(12, 610),
    });
    await panel.getByRole('button', { name: 'Play', exact: true }).click();
    await pet.waitForFunction(() => window.outputRms() > 0.1);
    const perform = async (requestId, payload) => {
      const response = await page.request.post(origin + '/api/agent/perform', {
        data: { target: 'studio', requestId, ...payload },
      });
      assert.ok(response.ok(), await response.text());
    };
    const done = async id => {
      const deadline = Date.now() + 8000;
      while (Date.now() < deadline) {
        const { lastEvent } = await (await fetch(origin + '/api/agent/status')).json();
        if (lastEvent?.requestId === id && lastEvent.event === 'done') return;
        await wait(25);
      }
      throw Error('Studio did not finish ' + id);
    };
    await perform('pose', { keyframes: [{ t: 0, params: { ParamAngleX: -15 } }, { t: 0.4, params: { ParamAngleX: 15 } }] });
    await done('pose');
    const before = await pet.evaluate(() => window.outputRms());
    assert.ok(before > 0.1);
    await perform('spoken', { speech: { audioBase64: tone(2, 330).toString('base64'), audioMime: 'audio/wav' } });
    // The old analyser retains a window of pre-cut samples. Check once the
    // actual new playhead has advanced past that window, even on a hidden tab.
    await page.waitForFunction(() => window.agentAudio?.currentTime > 0.15 && window.outputRms() > 0.1,
      null, { polling: 25 });
    const [studioRms, petRms] = await Promise.all([page, pet].map(tab => tab.evaluate(() => window.outputRms())));
    t.diagnostic(JSON.stringify({ before, studioRms, petRms }));
    assert.ok(studioRms > 0.1 && petRms < 0.001);
    await panel.getByRole('status').filter({ hasText: /^Playback interrupted/ }).waitFor();
    await done('spoken');
    await panel.getByRole('button', { name: 'Play', exact: true }).click();
    await pet.waitForFunction(() => window.outputRms() > 0.1);
  });
