import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { WebSocketServer } from 'ws';
import { browserTest } from '../helpers/browser.mjs';
import { createDuplexSession } from '../../scripts/experiments/duplex-session.mjs';

const chunk = Buffer.alloc(2400 * 2); // 100ms
for (let i = 0; i < chunk.length / 2; i++) chunk.writeInt16LE(Math.round(14000 * Math.sin(2 * Math.PI * 240 * i / 24000)), i * 2);
const FORMAT = 'audio/pcm;rate=24000';
const pause = async (predicate) => {
  const deadline = Date.now() + 6000;
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error('Fixture timeout');
    await wait(10);
  }
};
for (const scenario of ['hard-stop', 'completion', 'cancelled-during-completion', 'bad-rate', 'overflow', 'deadline']) {
  browserTest('Duplex 1 fake WebSocket + real Studio PCM: ' + scenario, async (t, { page, origin, httpServer }) => {
    const server = new WebSocketServer({ noServer: true });
    const upgrade = (req, socket, head) => {
      if (req.url === '/__gemini-fixture') server.handleUpgrade(req, socket, head, ws => server.emit('connection', ws));
    };
    httpServer.on('upgrade', upgrade);
    const received = [];
    let owner, connections = 0;
    const send = value => owner.send(JSON.stringify(value));
    server.on('connection', ws => {
      owner = ws; connections++;
      ws.on('message', raw => {
        const msg = JSON.parse(raw.toString());
        received.push(msg);
        if (msg.event_type === 'interaction.create') {
          assert.equal(msg.model, 'gemini-live-duplex-1');
          assert.equal(msg.store, false);
          assert.equal(msg.generation_config.audio_config.input_stream, 'audio/pcm;rate=16000');
          assert.equal(msg.tools, undefined);
          send({ event_type: 'interaction.created', interaction_id: 'local-fake' });
        } else if (msg.event_type === 'input.audio.append') {
          const bytes = Buffer.from(msg.data, 'base64');
          assert.equal(bytes.length, 3200);
          assert.ok(bytes.every(b => b === 0));
        } else if (msg.event_type === 'interaction.cancel') {
          // Attempt to replay stale media after hard stop, before the ack.
          send({ event_type: 'output.audio.append', stream_id: 's', data: chunk.toString('base64') });
          if (scenario !== 'deadline') send({ event_type: 'interaction.cancelled' });
        } else if (msg.event_type === 'interaction.complete') {
          send({ event_type: scenario === 'cancelled-during-completion' ? 'interaction.cancelled' : 'interaction.completed' });
        } else assert.fail('Unexpected client event: ' + msg.event_type);
      });
    });
    const dir = await mkdtemp(join(tmpdir(), 'duplex-gemini-'));
    const file = join(dir, 'synthetic.txt');
    await writeFile(file, 'read-only fixture');
    let finishTask;
    const taskGate = new Promise(resolve => { finishTask = resolve; });
    const tasks = createDuplexSession({ avatar: {},
      runReadOnlyTask: async () => { await taskGate; return readFile(file, 'utf8'); } });
    t.after(async () => {
      finishTask();
      httpServer.off('upgrade', upgrade);
      for (const ws of server.clients) ws.terminate();
      server.close();
      await rm(dir, { recursive: true, force: true });
    });
    await page.goto(origin + '/?mode=manual&char=langcore');
    await page.locator('canvas').first().waitFor();
    await page.mouse.click(4, 4);
    await page.evaluate(async () => {
      const { AgentDriverEngine } = await import('/src/engine/agentDriver.ts');
      const { createPcmPlayout } = await import('/scripts/experiments/pcm-playout.mjs');
      const { startGeminiDuplexFixture } = await import('/scripts/experiments/gemini-duplex-fixture.mjs');
      const original = AgentDriverEngine.prototype.sample;
      AgentDriverEngine.prototype.sample = function (working, dt) {
        window.actual = this;
        const result = original.call(this, working, dt);
        window.mouth = working.ParamMouthOpenY;
        return result;
      };
      window.openFixture = async durationMs => {
        const player = window.actual.attachDevPcmSource((ctx, ownsOutput) =>
          createPcmPlayout(ctx, ownsOutput, { maxAheadSec: 0.25 }));
        await player.resume();
        const evidence = [];
        const runner = startGeminiDuplexFixture({ url: location.origin.replace('http:', 'ws:') + '/__gemini-fixture',
          player, durationMs, onEvidence: e => evidence.push(e) });
        window.fixture = { runner, player, evidence };
      };
    });
    await page.waitForFunction(() => window.actual);
    await page.evaluate(ms => window.openFixture(ms), scenario === 'deadline' ? 600 : 5000);
    await pause(() => received.some(e => e.event_type === 'input.audio.append'));
    const media = data => send({ event_type: 'output.audio.append', stream_id: 's', data: data ?? chunk.toString('base64') });
    const start = (format = FORMAT) => send({ event_type: 'output.audio.start', stream_id: 's', mime_type: format });
    const observe = () => page.evaluate(() => ({ ...window.fixture.runner.observe(), mouth: window.mouth,
      reason: window.fixture.runner.reason, ack: window.fixture.runner.ack, state: window.fixture.runner.state }));
    if (scenario === 'hard-stop') {
      start(); media(); media();
      await page.waitForFunction(() => window.fixture.runner.observe().rms > 0.05 && window.mouth > 0.05);
      const task = tasks.startTask({ fixture: true });
      send({ event_type: 'output.transcript.start', transcript_id: 'u', source: 'user' });
      send({ event_type: 'output.transcript.delta', transcript_id: 'u', transcription_type: 'final', text: 'mhm' });
      send({ event_type: 'output.transcript.stop', transcript_id: 'u' });
      // Same WS order: transcript then another media chunk. Wait to retain a
      // shallow buffer rather than scheduling >250ms of stale content.
      await page.waitForFunction(() => {
        const p = window.fixture.runner.observe();
        return p.nextStart - p.clock < 0.11 && p.rms > 0.05;
      });
      media();
      // A late third chunk can be queued during a silent gap. Observe real
      // output and cut it in the same browser turn, before the audio drains.
      const cut = await page.waitForFunction(() => {
        const { runner, player } = window.fixture;
        const before = runner.observe();
        if (before.nextSequence !== 3 || !before.queuedNodes || before.rms <= 0.05) return false;
        runner.hardStop();
        return { before, immediate: player.observe() };
      });
      const { before, immediate } = await cut.jsonValue();
      assert.ok(before.rms > 0.05);
      assert.equal(immediate.queuedNodes, 0);
      assert.equal(immediate.terminal.kind, 'cut');
      finishTask();
      assert.deepEqual(await task.done, { accepted: true, result: 'read-only fixture' });
      await page.waitForFunction(() => window.fixture.runner.state === 'closed' &&
        window.fixture.player.observe().rms < 0.001 && window.mouth < 0.001);
      const after = await observe();
      assert.equal(after.ack, 'interaction.cancelled');
      assert.ok(await page.evaluate(() => window.fixture.evidence.some(e => e.kind === 'late-ignored')));
      console.log('Gemini hard stop', JSON.stringify({before, immediate, after}));
    } else if (scenario === 'completion' || scenario === 'cancelled-during-completion') {
      start(); media(); media();
      send({ event_type: 'output.audio.stop', stream_id: 's' });
      const completion = await page.waitForFunction(() => {
        const { runner } = window.fixture;
        const sealed = runner.observe();
        if (!sealed.sealed || !sealed.queuedNodes || sealed.rms <= 0.05) return false;
        runner.complete();
        return sealed;
      });
      const sealed = await completion.jsonValue();
      assert.ok(sealed.queuedNodes > 0);
      await page.waitForFunction(() => window.fixture.runner.state === 'closed');
      const acked = await observe();
      const cancelled = scenario === 'cancelled-during-completion';
      assert.equal(acked.ack, cancelled ? 'interaction.cancelled' : 'interaction.completed');
      if (cancelled) {
        assert.equal(acked.queuedNodes, 0);
        assert.notEqual(acked.reason, 'complete');
      }
      await page.waitForFunction(() => window.fixture.player.observe().terminal &&
        window.fixture.player.observe().rms < 0.001 && window.mouth < 0.001);
      const final = await observe();
      assert.equal(final.terminal.kind, cancelled ? 'cut' : 'drained');
      console.log('Gemini completion', JSON.stringify({sealed, acked, final}));
    } else if (scenario === 'bad-rate') {
      start('audio/pcm;rate=16000');
      await page.waitForFunction(() => window.fixture.runner.state === 'closed');
      assert.equal((await observe()).reason, 'unsupported-stream');
      assert.equal((await observe()).queuedNodes, 0);
    } else if (scenario === 'overflow') {
      start(); media(); media(); media(); // 300ms burst > 250ms limit
      await page.waitForFunction(() => window.fixture.runner.state === 'closed');
      assert.equal((await observe()).reason, 'pcm-rejected');
      assert.equal((await observe()).queuedNodes, 0);
    } else {
      // No terminal acknowledgment from the fake server: local deadline
      // still closes, with no retry and no claim of confirmed server end.
      await page.waitForFunction(() => window.fixture.runner.state === 'closed');
      assert.equal((await observe()).ack, null);
      assert.equal((await observe()).reason, 'deadline');
    }
    assert.equal(connections, 1);
    assert.equal(received.filter(e => e.event_type === 'interaction.create').length, 1);
    assert.equal(received.filter(e => ['interaction.cancel', 'interaction.complete'].includes(e.event_type)).length, 1);
  }, { timeout: 30000 });
}
