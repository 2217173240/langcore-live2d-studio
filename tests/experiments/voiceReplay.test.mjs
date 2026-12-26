import assert from 'node:assert/strict';
import { browserTest } from '../helpers/browser.mjs';

for (const [sampleRate, provider] of [[24000, 'openai-live'], [48000, 'moss']]) {
  browserTest(`${provider} replay preserves PCM and session identity, delegates only on approval and cuts queued audio`,
    async (t, { page, origin }) => {
      const requests = [];
      page.on('request', req => {
        if (new URL(req.url()).pathname.startsWith('/model/')) requests.push(req.url());
      });
      await page.goto(origin + '/__blank');
      const started = await page.evaluate(async sampleRate => {
        const { createVoiceReplay } = await import('/scripts/experiments/voice-replay.mjs');
        const { createLocalRigTask } = await import('/scripts/experiments/local-rig-task.mjs');
        const ctx = new AudioContext({ sampleRate });
        await ctx.resume();
        const events = [];
        const task = createLocalRigTask({ onEvent: e => events.push(e) });
        const open = () => createVoiceReplay(ctx, () => true, { sampleRate, onTask: task.onTask });
        // A signed square wave at half scale. Byte-swapping it would reduce
        // the actual output RMS to less than 0.01. Exercise a non-zero offset.
        const block = new Int16Array(sampleRate / 4 + 16).subarray(16);
        for (let i = 0; i < block.length; i++) block[i] = i % 128 < 64 ? -16384 : 16384;
        const clip = open();
        window.replay = { ctx, events, task, open, block, clip };
        const rejected = [clip.append(7, 0, block), clip.begin(0)];
        const began = clip.begin(7);
        rejected.push(clip.begin(8), clip.end(7), clip.append(6, 0, block), clip.append(7, 1, block),
          clip.append(7, 0, new Uint16Array(8)), clip.append(7, 0, new Int16Array()),
          clip.append(7, 0, new Int16Array(sampleRate / 4 + 1)));
        const first = clip.append(7, 0, block);
        rejected.push(clip.append(7, 0, block), clip.end(6));
        const last = clip.append(7, 1, block);
        const sealed = clip.end(7);
        rejected.push(clip.end(7), clip.append(7, 2, block));
        const out = clip.observe();
        return { began, rejected, sealed, out, seconds: last.end - first.end, events };
      }, sampleRate);
      assert.ok(started.began && started.sealed);
      assert.ok(started.rejected.every(value => value === false));
      assert.equal(started.out.activeGeneration, 7);
      assert.equal(started.out.sampleRate, sampleRate);
      assert.equal(started.out.sealed, true);
      assert.equal(started.out.terminal, null);
      assert.ok(Math.abs(started.seconds - 0.25) < 1e-6);
      assert.deepEqual(started.events.map(e => e.type), ['task-proposed']);
      assert.equal(started.events[0].proposal.provider, provider);
      assert.deepEqual(requests, []);
      await page.waitForFunction(() => {
        const frame = replay.clip.sample();
        return frame?.generation === 7 && frame.rms > 0.47 && frame.rms < 0.53;
      });
      // Approval can race the UI's next playback-status refresh.
      await page.waitForFunction(() => replay.clip.sample() === null);
      const stopped = await page.evaluate(async () => {
        const { open, events, task, clip, block, ctx } = replay;
        const expired = task.start(events[0].proposal) === null;
        const drained = clip.observe().terminal;
        clip.dispose();
        const declined = open();
        declined.begin(8);
        declined.append(8, 0, block);
        const previous = events.at(-1).proposal;
        declined.dispose();
        const next = open();
        next.begin(9);
        next.append(9, 0, block);
        const stale = task.start(previous) === null;
        const proposal = events.at(-1).proposal;
        const check = task.start(proposal);
        next.dispose();
        const cut = next.observe();
        const late = [next.append(9, 1, block), next.end(9), next.begin(10)];
        const outcome = await check?.done;
        await task.close();
        await ctx.close();
        return { expired, stale, drained, cut, late, sessionId: proposal.sessionId, outcome };
      });
      assert.ok(stopped.expired && stopped.stale);
      assert.equal(stopped.drained.kind, 'drained');
      assert.equal(stopped.drained.generation, 7);
      assert.equal(stopped.cut.terminal.kind, 'cut');
      assert.equal(stopped.cut.terminal.generation, 9);
      assert.equal(stopped.cut.queuedNodes, 0);
      assert.equal(stopped.cut.terminal.discardedNodes, 1);
      assert.deepEqual(stopped.late, [false, false, false]);
      assert.notEqual(stopped.sessionId, started.events[0].proposal.sessionId);
      assert.ok(stopped.outcome.accepted && stopped.outcome.result.textures > 0);
      assert.equal(requests.length, stopped.outcome.result.textures + 1);
      t.diagnostic(JSON.stringify({ provider, drained: stopped.drained, cut: stopped.cut.terminal, task: stopped.outcome }));
    });
}
