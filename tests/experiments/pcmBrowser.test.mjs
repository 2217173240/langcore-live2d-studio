import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { browserTest } from '../helpers/browser.mjs';
import { createDuplexSession } from '../../scripts/experiments/duplex-session.mjs';

async function openRenderer(page, origin, role) {
  await page.goto(origin + (role === 'pet' ? '/?mode=pet&character=langcore' : '/?mode=manual&char=langcore'));
  await page.locator('canvas').first().waitFor();
  await page.mouse.click(4, 4);
  await page.evaluate(async () => {
    const { AgentDriverEngine } = await import('/src/engine/agentDriver.ts');
    const { createPcmPlayout } = await import('/scripts/experiments/pcm-playout.mjs');
    window.mouthFrame = { open: 0, frames: 0 };
    const old = AgentDriverEngine.prototype.sample;
    AgentDriverEngine.prototype.sample = function (working, dt) {
      window.actualDriver = this;
      const result = old.call(this, working, dt);
      window.mouthFrame = { open: working.ParamMouthOpenY, frames: window.mouthFrame.frames + 1 };
      return result;
    };
    window.attachPcm = () => {
      window.pcm = window.actualDriver.attachDevPcmSource((ctx, ownsOutput) => {
        window.pcmContext = ctx;
        return createPcmPlayout(ctx, ownsOutput);
      });
      return window.pcm.resume();
    };
    // Local synthetic single-tone fixture, phase is continuous across 160 ms blocks.
    window.chunk = (g, seq) => {
      const pcm = new Int16Array(3840);
      for (let i = 0; i < pcm.length; i++) {
        pcm[i] = Math.round(14000 * Math.sin(2 * Math.PI * 240 * (seq * pcm.length + i) / 24000));
      }
      return window.pcm.append(g, seq, pcm);
    };
  });
  await page.waitForFunction(() => window.actualDriver);
  await page.evaluate(() => window.attachPcm());
}

const observe = page => page.evaluate(() => ({ ...window.pcm.observe(), mouth: window.mouthFrame }));
const append = (page, g, q) => page.evaluate(([g, q]) => window.chunk(g, q), [g, q]);
const begin = (page, g) => page.evaluate(g => window.pcm.begin(g), g);
const end = (page, g) => page.evaluate(g => window.pcm.end(g), g);

async function silence(page, oldGeneration) {
  // The analyser can retain one window of samples after disconnection. Observe
  // actual downstream samples and the next real render frames, not HTTP status.
  await page.waitForFunction(g => {
    const o = window.pcm.observe();
    return o.terminal?.generation === g && o.activeGeneration === null &&
      o.queuedNodes === 0 && o.rms < 0.001 && window.mouthFrame.open < 0.001;
  }, oldGeneration);
  return observe(page);
}

async function clockAt(page, time) {
  await page.waitForFunction(t => window.pcm.observe().clock >= t, time);
}

browserTest('a hidden Pet keeps playing PCM and samples current energy on its first visible frame', async (_, { page, origin }) => {
  await page.goto(origin + '/__blank');
  await page.mouse.click(10, 10);
  await page.evaluate(async () => {
    const { AgentDriverEngine } = await import('/src/engine/agentDriver.ts');
    const { createDefaultParams } = await import('/src/types/live2d.ts');
    const { createPcmPlayout } = await import('/scripts/experiments/pcm-playout.mjs');
    const driver = new AgentDriverEngine({
      role: 'pet',
      getCapabilities: () => ({
        role: 'pet', characterId: 'langcore', availableCharacters: ['langcore'],
        expressions: [], props: [], canRecord: false,
      }),
    });
    driver.connect();
    driver.setFrameLoopSuspended(true);
    window.pcm = driver.attachDevPcmSource(createPcmPlayout);
    await window.pcm.resume();
    window.resumeFrame = () => {
      const pose = createDefaultParams();
      driver.setFrameLoopSuspended(false);
      driver.sample(pose, 0.001);
      driver.setFrameLoopSuspended(true);
      return { ...window.pcm.observe(), open: pose.ParamMouthOpenY };
    };
    window.closePet = () => driver.dispose();
  });
  try {
    await page.waitForFunction(() => window.pcm.observe().owner);
    assert.equal(await begin(page, 1), true);
    const blocks = await page.evaluate(() => {
      const tone = Int16Array.from({ length: 4800 }, (_, i) => 14000 * Math.sin(2 * Math.PI * 240 * i / 24000));
      return [tone, tone, new Int16Array(4800), new Int16Array(4800)].map((block, i) =>
        window.pcm.append(1, i, block));
    });
    assert.ok(blocks.every(Boolean));
    await clockAt(page, blocks[0].start + 0.1);
    const loud = await page.evaluate(() => window.resumeFrame());
    await clockAt(page, blocks[2].start + 0.1);
    const quiet = await page.evaluate(() => window.resumeFrame());
    console.log('PCM first visible frames:', JSON.stringify({ loud, quiet }));
    assert.ok(loud.rms > 0.2 && loud.open > 0.8);
    assert.ok(quiet.rms < 0.001 && quiet.open < 0.001);
    assert.equal(quiet.activeGeneration, 1);
  } finally {
    await page.evaluate(() => window.closePet());
  }
});

browserTest('suspending the Studio audio device retires queued PCM before resume', async (_, { page, origin }) => {
  await openRenderer(page, origin, 'studio');
  await page.waitForFunction(() => window.pcm.observe().owner);
  assert.equal(await begin(page, 1), true);
  const blocks = await page.evaluate(() => Array.from({ length: 8 }, (_, i) => window.chunk(1, i)));
  assert.ok(blocks.every(Boolean));
  await page.waitForFunction(() => window.pcm.observe().rms > 0.1 && window.mouthFrame.open > 0.2);
  const playing = await observe(page);
  const frame = await page.evaluate(async () => {
    await window.pcmContext.suspend();
    return window.mouthFrame.frames;
  });
  await page.waitForFunction(n => window.mouthFrame.frames >= n + 2, frame);
  const suspended = await observe(page);
  await page.evaluate(() => window.pcm.resume());
  // Let real downstream analyser history age out while the old sequence would still be audible.
  await clockAt(page, suspended.clock + 0.12);
  const resumed = await observe(page);
  console.log('PCM device suspension:', JSON.stringify({ playing, suspended, resumed }));
  assert.equal(suspended.state, 'suspended');
  assert.equal(suspended.terminal?.kind, 'cut');
  assert.ok(suspended.terminal.discardedNodes > 0);
  assert.equal(suspended.queuedNodes, 0);
  assert.equal(suspended.activeGeneration, null);
  assert.equal(suspended.mouth.open, 0);
  assert.ok(resumed.clock < blocks.at(-1).end);
  assert.ok(resumed.rms < 0.001 && resumed.mouth.open < 0.001);
  assert.equal(await append(page, 1, 8), false);
  assert.equal(await end(page, 1), false);
  assert.equal(await begin(page, 1), false);
  assert.equal(await begin(page, 2), true);
  assert.ok(await append(page, 2, 0));
  assert.ok(await append(page, 2, 1));
  assert.equal(await end(page, 2), true);
  await page.waitForFunction(() => window.pcm.observe().rms > 0.1 && window.mouthFrame.open > 0.2);
  assert.equal((await silence(page, 2)).terminal.kind, 'drained');
});

browserTest('actual Studio PCM chunks play before done; local hard cut flushes old generation, task persists, Pet obtains next owner', async (_, { page, context, origin }) => {
  const temp = await mkdtemp(join(tmpdir(), 'pcm-readonly-'));
  const file = join(temp, 'result.txt');
  await writeFile(file, 'read-only');
  let owner = page;
  const heldRead = Promise.withResolvers();
  const cancelRead = Promise.withResolvers();
  const resultGate = Promise.withResolvers();
  const taskEvents = [];
  const session = createDuplexSession({
    avatar: {
      // Explicit local cut of the current renderer; no simulated model response or
      // server clear receipt is used in place of actual output observables.
      interrupt: () => owner.evaluate(() => window.pcm.cancel()),
    },
    onEvent: event => taskEvents.push(event),
    async runReadOnlyTask({ cancellable }, { signal }) {
      const result = await readFile(file, { encoding: 'utf8', signal });
      if (cancellable) {
        cancelRead.resolve();
        await wait(60_000, undefined, { signal });
      } else {
        heldRead.resolve(signal);
        await resultGate.promise;
      }
      return result;
    },
  });
  const notes = [];
  try {
    await openRenderer(page, origin, 'studio');
    await page.waitForFunction(() => window.pcm.observe().owner);
    assert.equal(await begin(page, 1), true);
    const first = await append(page, 1, 0);
    assert.ok(first);
    // Start before audio.done and before the entire response has arrived.
    // Send the next chunk while first is scheduled, and only later more chunks.
    const second = await append(page, 1, 1);
    assert.equal(second.start, first.end);
    await page.waitForFunction(() =>
      window.pcm.observe().clock > 0 && window.pcm.observe().rms > 0.1 &&
      window.mouthFrame.open > 0.2);
    const started = await observe(page);
    assert.equal(started.sealed, false);
    assert.equal(started.nextSequence, 2);
    const third = await append(page, 1, 2);
    assert.equal(third.start, second.end);
    assert.equal(await append(page, 1, 2), false); // duplicate
    assert.equal(await append(page, 1, 4), false); // out of order
    const scheduled = [first, second, third];
    const positive = [];
    for (let i = 3; i <= 6; i++) {
      const next = await append(page, 1, i);
      assert.equal(next.start, scheduled.at(-1).end);
      scheduled.push(next);
      // Sample the real graph across earlier, contiguous block boundaries.
      if (i <= 5) {
        await clockAt(page, scheduled[i - 2].start + 0.06);
        const o = await observe(page);
        assert.ok(o.rms > 0.1, JSON.stringify(o));
        positive.push(o);
      }
    }
    assert.equal(await end(page, 1), true);
    const inputDone = await observe(page);
    assert.ok(inputDone.queuedNodes > 0 && inputDone.sealed);
    assert.equal(inputDone.activeGeneration, 1);
    const task = session.startTask({ cancellable: false });
    const signal = await heldRead.promise;
    const cutReceipt = await session.cutSpeech();
    assert.equal(cutReceipt.kind, 'cut');
    assert.equal(cutReceipt.generation, 1);
    assert.ok(cutReceipt.discardedNodes > 1);
    const stopped = await silence(page, 1);
    assert.equal(await append(page, 1, 7), false);
    assert.equal(await end(page, 1), false);
    assert.equal(await begin(page, 1), false);
    assert.equal(signal.aborted, false);
    resultGate.resolve();
    assert.deepEqual(await task.done, { accepted: true, result: 'read-only' });
    // Wait beyond where the old scheduled blocks would have played; ensure tail
    // doesn't reappear. This is a digital clock check, no microphone capture.
    await clockAt(page, scheduled.at(-1).end + 0.08);
    const retired = await observe(page);
    assert.ok(retired.rms < 0.001 && retired.queuedNodes === 0 && retired.mouth.open < 0.001);
    notes.push({ started, positive, inputDone, cutReceipt, stopped, retired });

    // New generation on current Studio, then actual primary handoff to Pet.
    assert.equal(await begin(page, 2), true);
    const nextBlocks = await page.evaluate(() => Array.from({ length: 12 }, (_, q) => window.chunk(2, q)));
    assert.ok(nextBlocks.slice(0, 8).every(Boolean));
    assert.ok(nextBlocks.some(block => block === false), 'bounded queue must reject an oversized burst');
    await page.waitForFunction(() => window.pcm.observe().rms > 0.1 && window.mouthFrame.open > 0.2);
    assert.equal((await observe(page)).activeGeneration, 2);

    const pet = await context.newPage();
    // Connect real Pet and wait for it to obtain the existing role:primary.
    await openRenderer(pet, origin, 'pet');
    await pet.waitForFunction(() => window.pcm.observe().owner);
    const former = await silence(page, 2);
    assert.equal(former.owner, false);
    assert.ok(former.terminal.discardedNodes > 0, JSON.stringify(former));
    // No new endpoint claims stopped before old renderer actually reports silence.
    owner = pet;
    assert.equal(await begin(page, 3), false);
    assert.equal(await append(page, 2, 8), false);
    assert.equal(await begin(pet, 3), true);
    const petBlocks = await pet.evaluate(() => Array.from({ length: 6 }, (_, q) => window.chunk(3, q)));
    assert.ok(petBlocks.every(Boolean), JSON.stringify({ petBlocks, observation: await observe(pet) }));
    await pet.waitForFunction(() => window.pcm.observe().rms > 0.1 && window.mouthFrame.open > 0.2);
    const current = await observe(pet);
    assert.equal(current.activeGeneration, 3);
    assert.equal((await observe(page)).rms < 0.001, true);
    assert.equal(await append(page, 2, 12), false);
    assert.equal(await append(pet, 2, 12), false);

    // Explicit task cancel is separate; Pet retains current playback.
    const task2 = session.startTask({ cancellable: true });
    await cancelRead.promise;
    assert.equal(session.cancelTask(), true);
    assert.deepEqual(await task2.done, { accepted: false });
    assert.equal((await observe(pet)).activeGeneration, 3);
    assert.equal(await end(pet, 3), true);
    const doneInput = await observe(pet);
    assert.equal(doneInput.sealed, true);
    assert.ok(doneInput.queuedNodes > 0);
    // Natural drain is distinct from hard-cut and input done.
    const drained = await silence(pet, 3);
    assert.equal(drained.terminal.kind, 'drained');
    assert.ok(drained.terminal.at >= petBlocks.at(-1).end - 0.01);
    assert.equal(taskEvents.filter(e => e.type === 'task-completed').length, 1);
    notes.push({ former, current, doneInput, drained });
    console.log('PCM stream browser observations:', JSON.stringify(notes));
  } finally {
    resultGate.resolve();
    await session.close();
    await rm(temp, { recursive: true, force: true });
  }
}, { timeout: 90000 });
