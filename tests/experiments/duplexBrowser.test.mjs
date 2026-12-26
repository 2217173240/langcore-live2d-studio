import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { browserTest } from '../helpers/browser.mjs';
import { pcm16ToWav } from '../../scripts/agent-gemini-live.mjs';
import { createDuplexSession, createLocalAvatarBridge } from '../../scripts/experiments/duplex-session.mjs';

// Synthetic test signal (no mic, no external audio). Browser harness mutes output,
// but HTMLMediaElement still decodes and its real WebAudio analyser samples it.
const rate = 24000;
const pcm = Buffer.alloc(15 * rate * 2);
for (let i = 0; i < pcm.length / 2; i++) {
  pcm.writeInt16LE(Math.round(14000 * Math.sin(2 * Math.PI * 240 * i / rate)), i * 2);
}
const speech = { audioBase64: pcm16ToWav(pcm, rate).toString('base64') };

async function openRenderer(page, origin, role) {
  await page.addInitScript(() => {
    window.duplexAudio = [];
    const play = HTMLMediaElement.prototype.play;
    const pause = HTMLMediaElement.prototype.pause;
    HTMLMediaElement.prototype.play = function () {
      if (this instanceof HTMLAudioElement && !window.duplexAudio.some(x => x.el === this)) {
        window.duplexAudio.push({ el: this, stoppedAt: null });
      }
      return Reflect.apply(play, this, []);
    };
    HTMLMediaElement.prototype.pause = function () {
      const observation = window.duplexAudio.find(x => x.el === this);
      if (observation) observation.stoppedAt = this.currentTime;
      return Reflect.apply(pause, this, []);
    };
  });
  await page.goto(origin + (role === 'pet' ? '/?mode=pet&character=langcore' : '/?mode=manual&char=langcore'));
  await page.locator('canvas').first().waitFor();
  await page.mouse.click(4, 4); // headless renderer gesture for autoplay
  await page.evaluate(async () => {
    const { AgentDriverEngine } = await import('/src/engine/agentDriver.ts');
    const original = AgentDriverEngine.prototype.sample;
    window.duplexMouth = { samples: 0, open: 0 };
    // Instrument the REAL app's driver call without replacing its output.
    AgentDriverEngine.prototype.sample = function (working, dt) {
      const result = original.call(this, working, dt);
      window.duplexMouth.samples++;
      window.duplexMouth.open = working.ParamMouthOpenY;
      return result;
    };
  });
}

async function waitForSpeaking(page) {
  await page.waitForFunction(() =>
    window.duplexMouth.samples > 0 && window.duplexMouth.open > 0.2 &&
    window.duplexAudio.some(({ el }) => !el.paused && !el.ended && el.currentTime > 0.12));
}

async function waitForStopped(page, index) {
  await page.waitForFunction(index => {
    const observation = window.duplexAudio[index];
    return observation && observation.stoppedAt > 0 && observation.el.paused;
  }, index);
}

const media = page => page.evaluate(() => ({
  mouth: window.duplexMouth,
  audio: window.duplexAudio.map(({ el, stoppedAt }) => ({
    paused: el.paused, ended: el.ended, time: el.currentTime, stoppedAt,
  })),
}));

browserTest('an interrupt with no connected renderer cannot confirm dispatch', async (_, { origin }) => {
  const bridge = createLocalAvatarBridge(origin);
  await assert.rejects(bridge.interrupt('empty-renderer'), /primary/i);
});

browserTest('live Studio and Pet play on one owner while read-only work continues, revises and rejects late results', async (_, { page, context, origin }) => {
  const root = await mkdtemp(join(tmpdir(), 'duplex-readonly-'));
  await writeFile(join(root, 'daily.txt'), '日报');
  await writeFile(join(root, 'weekly.txt'), '周报');
  const gates = Array.from({ length: 5 }, () => ({
    read: Promise.withResolvers(), release: Promise.withResolvers(),
  }));
  let runCount = 0;
  const events = [];
  const observed = [];
  const session = createDuplexSession({
    avatar: createLocalAvatarBridge(origin),
    onEvent: event => events.push(event),
    async runReadOnlyTask({ name, format }, { signal }) {
      const index = runCount++;
      assert.ok(['daily', 'weekly'].includes(name));
      const text = await readFile(join(root, name + '.txt'), { encoding: 'utf8', signal });
      gates[index].read.resolve({ signal });
      if (index === 4) {
        // Cooperatively cancellable work after an actual local read.
        await wait(60_000, undefined, { signal });
      } else {
        // Model a noncooperative read that finishes after abort/revision. The
        // barrier controls its completion precisely, not the audio clock.
        await gates[index].release.promise;
      }
      return format + ':' + text;
    },
  });
  const status = async () => (await (await fetch(origin + '/api/agent/status')).json());
  async function primary(role) {
    const deadline = performance.now() + 10000;
    while (performance.now() < deadline) {
      const s = await status();
      const client = s.clients.find(c => c.primary && c.role === role && c.characterId === 'langcore');
      if (client) return client.clientId;
      await wait(25);
    }
    throw new Error('No connected ' + role + ' primary');
  }
  try {
    await openRenderer(page, origin, 'studio');
    const studioId = await primary('studio');
    const previous = createDuplexSession({ avatar: createLocalAvatarBridge(origin) });
    const late = previous.beginSpeech();
    await previous.close();
    const generation = session.beginSpeech();
    assert.equal(await session.publishSpeech(late, speech), false);
    const spoken1 = await session.publishSpeech(generation, speech);
    assert.equal(spoken1.audioOwnerClientId, studioId);
    await waitForSpeaking(page);
    observed.push({ phase: 'studio-speaking', ...(await media(page)) });

    // Complete actual filesystem work while the first output is already playing.
    const concurrent = session.startTask({ name: 'daily', format: '文本' });
    await gates[0].read.promise;
    gates[0].release.resolve();
    assert.deepEqual(await concurrent.done, { accepted: true, result: '文本:日报' });
    assert.equal((await media(page)).audio[0].paused, false);

    // Disabling voice must not retire work. No new response may play until
    // the user explicitly enables voice again.
    const first = session.startTask({ name: 'daily', format: '表格' });
    const firstRead = await gates[1].read.promise;
    const beforeCut = performance.now();
    await session.disableVoice();
    assert.throws(() => session.beginSpeech(), /voice disabled/i);
    assert.equal(await session.publishSpeech(generation, speech), false);
    await waitForStopped(page, 0);
    const stopObservationMs = performance.now() - beforeCut;
    await page.waitForFunction(() => window.duplexMouth.open < 0.06);
    assert.equal(firstRead.signal.aborted, false);
    gates[1].release.resolve();
    assert.deepEqual(await first.done, { accepted: true, result: '表格:日报' });
    observed.push({ phase: 'studio-cut', stopObservationMs, ...(await media(page)) });

    // The next old read starts before a primary handoff. Correction retires
    // both old speech and old read; the newly selected role owns new speech.
    session.enableVoice();
    const old = session.startTask({ name: 'daily', format: '表格' });
    const oldRead = await gates[2].read.promise;
    const obsoleteSpeech = session.beginSpeech();
    const spoken2 = await session.publishSpeech(obsoleteSpeech, speech);
    await waitForSpeaking(page);
    assert.equal(spoken2.audioOwnerClientId, studioId);
    const pet = await context.newPage();
    await openRenderer(pet, origin, 'pet');
    const petId = await primary('pet');
    // This verifies that the old owner had a real in-progress clip when the
    // new owner connected, not merely a fabricated active request in status.
    const beforeHandoffCut = await media(page);
    assert.equal(beforeHandoffCut.audio.length, 2);
    assert.equal(beforeHandoffCut.audio[1].paused, false);

    // No implicit task policy bundled with the media command. Revision merges
    // changed fields and uses a new task identity.
    const cutting = session.cutSpeech();
    const revised = session.reviseTask({ name: 'weekly' });
    await gates[3].read.promise;
    assert.equal(oldRead.signal.aborted, true);
    await cutting;
    await waitForStopped(page, 1);
    assert.equal(await session.publishSpeech(obsoleteSpeech, speech), false);
    gates[3].release.resolve();
    assert.deepEqual(await revised.done, { accepted: true, result: '表格:周报' });
    gates[2].release.resolve();
    assert.deepEqual(await old.done, { accepted: false });
    assert.equal(events.some(e => e.type === 'task-completed' && e.revision === old.revision), false);

    const spoken3 = await session.publishSpeech(session.beginSpeech(), speech);
    assert.equal(spoken3.audioOwnerClientId, petId);
    await waitForSpeaking(pet);
    await page.waitForFunction(() => window.duplexMouth.open < 0.06);
    const studioAfter = await media(page);
    const petAfter = await media(pet);
    assert.ok(studioAfter.audio.every(x => x.paused));
    assert.equal(petAfter.audio.length, 1);
    assert.equal(petAfter.audio[0].paused, false);
    observed.push({ phase: 'after-handoff', studio: studioAfter, pet: petAfter });

    // Opposite signal: cancel the work without cutting the output lane.
    const cancellable = session.startTask({ name: 'weekly', format: '文本' });
    const { signal } = await gates[4].read.promise;
    session.cancelTask();
    assert.equal(signal.aborted, true);
    assert.deepEqual(await cancellable.done, { accepted: false });
    assert.equal((await media(pet)).audio[0].paused, false);
    assert.equal(runCount, 5);
    assert.deepEqual(events.filter(e => e.type === 'task-completed').map(e => e.result),
      ['文本:日报', '表格:日报', '表格:周报']);
    assert.deepEqual(events.filter(e => e.type === 'speech-dispatched').map(e => e.receipt.audioOwnerClientId),
      [studioId, studioId, petId]);
    await session.close();
    await waitForStopped(pet, 0);
    await pet.waitForFunction(() => window.duplexMouth.open < 0.06);
    observed.push({ phase: 'closed', studio: await media(page), pet: await media(pet) });
    // Useful local evidence, not a physical speaker latency metric.
    console.log('Duplex browser observations:', JSON.stringify(observed));
  } finally {
    for (const gate of gates) gate.release.resolve();
    await session.close();
    await rm(root, { recursive: true, force: true });
  }
}, { timeout: 90000 });
