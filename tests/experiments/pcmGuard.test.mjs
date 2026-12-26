import assert from 'node:assert/strict';
import test from 'node:test';
import { AgentDriverEngine } from '../../src/engine/agentDriver.ts';

test('PCM mouth tap cannot create an audio device outside an explicit Vite dev environment', () => {
  const engine = new AgentDriverEngine({
    role: 'studio',
    getCapabilities: () => ({
      role: 'studio', characterId: 'langcore', availableCharacters: ['langcore'],
      expressions: [], props: [], canRecord: false,
    }),
  });
  let created = false;
  try {
    assert.throws(() => engine.attachDevPcmSource(() => {
      created = true;
      throw new Error('unexpected');
    }), /PCM stream source is unavailable/);
    assert.equal(created, false);
  } finally {
    engine.dispose();
  }
});
