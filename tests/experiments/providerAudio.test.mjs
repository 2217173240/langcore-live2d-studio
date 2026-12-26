import assert from 'node:assert/strict';
import test from 'node:test';
import { decodePcm16Le, PROVIDER_AUDIO_CAPABILITIES } from '../../scripts/experiments/provider-audio.mjs';
import { createGcpPcmAdapter } from '../../scripts/experiments/gcp-pcm-adapter.mjs';

test('shared PCM decode preserves signed LE and rejects malformed payloads', () => {
  const b = Buffer.from([0x00,0x80,0xff,0x7f,0xff,0xff,0x00,0x00]).toString('base64');
  assert.deepEqual([...decodePcm16Le(b)], [-32768,32767,-1,0]);
  for (const bad of ['', '!', 'AA==', 'A'.repeat(16004), null]) assert.equal(decodePcm16Le(bad), null);
  assert.equal(PROVIDER_AUDIO_CAPABILITIES.gcp.audioIdentity, 'response');
  assert.equal(PROVIDER_AUDIO_CAPABILITIES.geminiDuplex1.interruption, 'natural-yield');
});

test('GCP response id and exact 24k validation survive common decode extraction (contract only)', () => {
  const frames = [];
  let activeGeneration = null;
  const player = {
    observe: () => ({ activeGeneration, queuedNodes: 0, rms: 0 }),
    begin: gen => { activeGeneration = gen; return true; },
    append: (gen, seq, data) => { frames.push([gen, seq, [...data]]); return true; },
    cancel: () => { activeGeneration = null; },
  };
  const adapter = createGcpPcmAdapter({ player });
  assert.equal(adapter.status({ state: 'ready', event: { connection: { lease_generation: 1 } } }), true);
  assert.equal(adapter.event({ type: 'response.started', responseId: 'r' }), true);
  const delta = { type: 'audio.delta', responseId: 'r', sampleRate: 24000, audio: 'AID/fw==' };
  assert.equal(adapter.event(delta), true);
  assert.deepEqual(frames, [[1, 0, [-32768, 32767]]]);
  assert.equal(adapter.event({ ...delta, sampleRate: 16000 }), false);
  assert.equal(adapter.event(delta), false);
  assert.equal(frames.length, 1);
});
