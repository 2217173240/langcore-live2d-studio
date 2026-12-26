import assert from 'node:assert/strict';
import { browserTest } from '../helpers/browser.mjs';

browserTest('an audio startup timeout still plays the spoken phrase from the beginning', async (_, { origin, page }) => {
  await page.goto(origin + '/__blank');
  const playback = await page.evaluate(async () => {
    const { AgentDriverEngine } = await import('/src/engine/agentDriver.ts');
    const { createDefaultParams } = await import('/src/types/live2d.ts');
    const { CHARACTER_PACKS } = await import('/src/characters/registry.ts');
    const pack = CHARACTER_PACKS[0];
    const engine = new AgentDriverEngine({
      role: 'studio',
      getCanvas: () => null,
      getCapabilities: () => ({
        role: 'studio', characterId: pack.id, availableCharacters: [pack.id],
        expressions: [], props: [], canRecord: false,
      }),
    });
    const nextFrame = () => new Promise(requestAnimationFrame);
    const until = async predicate => {
      const end = performance.now() + 15_000;
      while (performance.now() < end) {
        const state = await (await fetch('/api/agent/status')).json();
        if (predicate(state)) return state;
        await new Promise(resolve => setTimeout(resolve, 50));
      }
      throw new Error('Agent Driver did not acknowledge playback');
    };
    engine.connect();
    try {
      await until(state => state.clients.some(client => client.characterId === pack.id));
      const sample = () => {
        const frame = createDefaultParams();
        engine.sample(frame, 1 / 60);
        return frame.ParamMouthOpenY;
      };
      const speak = async (requestId, audioUrl) => {
        const response = await fetch('/api/agent/perform', { method: 'POST', body: JSON.stringify({
          requestId, mode: 'interrupt', speech: { text: 'banana banana', audioUrl },
        }) });
        if (!response.ok) throw new Error(await response.text());
        let before = 0;
        if (audioUrl) {
          const end = performance.now() + 750;
          while (performance.now() < end) {
            await nextFrame();
            before = Math.max(before, sample());
          }
          engine.setFrameLoopSuspended(true);
        }
        const { lastEvent } = await until(state => state.activeRequestId === requestId);
        engine.setFrameLoopSuspended(false);
        let opened = false;
        const end = performance.now() + 750;
        do {
          await nextFrame();
          opened ||= sample() > 0.05;
        } while (!opened && performance.now() < end);
        return { before, opened, detail: lastEvent.detail };
      };
      const delayed = await speak('delayed', '/stalled.wav');
      const plain = await speak('plain');
      return { plain, delayed };
    } finally {
      engine.dispose();
    }
  });
  assert.equal(playback.plain.opened, true);
  assert.match(playback.delayed.detail, /timed out/i);
  assert.equal(playback.delayed.before, 0);
  assert.equal(playback.delayed.opened, true);
}, {
  middleware(req, res, next) {
    if (req.url !== '/stalled.wav') return next();
    res.writeHead(200, { 'Content-Type': 'audio/wav' });
    res.flushHeaders();
  },
});
