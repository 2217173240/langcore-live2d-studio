// Native-duplex-only offline registry: explicit profile selection, never a provider fallback or
// connection factory for live endpoints. Vendor wire semantics stay in adapters.
import { createPcmPlayout } from './pcm-playout.mjs';
import { PROVIDER_AUDIO_CAPABILITIES } from './provider-audio.mjs';
import { startGeminiDuplexFixture } from './gemini-duplex-fixture.mjs';
import { OPENAI_LIVE_CAPABILITIES, createOpenAiLivePcmAdapter } from './openai-live-pcm-adapter.mjs';
import { QWEN_LIVE_CAPABILITIES, createQwenLivePcmAdapter } from './qwen-live-pcm-adapter.mjs';
import { MOSS_CAPABILITIES, createMossPcmAdapter } from './moss-pcm-adapter.mjs';
import { DOUBAO_LIVE_CAPABILITIES, createDoubaoLivePcmAdapter } from './doubao-live-pcm-adapter.mjs';
import { HARU_NATIVE_CAPABILITIES, createHaruNativePcmAdapter } from './haru-native-pcm-adapter.mjs';

// Add a documented native profile here only after a wire fixture and evidence review.
// Non-native modes cannot be registered even by an accidental future entry.
const profiles = new Map([
  ['gemini-duplex', { capabilities: PROVIDER_AUDIO_CAPABILITIES.geminiDuplex1,
    create: startGeminiDuplexFixture, maxAheadSec: 0.25, loopbackOnly: true }],
  ['openai-live', { capabilities: OPENAI_LIVE_CAPABILITIES, create: createOpenAiLivePcmAdapter }],
  ['qwen-live', { capabilities: QWEN_LIVE_CAPABILITIES, create: createQwenLivePcmAdapter }],
  ['moss', { capabilities: MOSS_CAPABILITIES, create: createMossPcmAdapter }],
  ['doubao-seed-realtime', { capabilities: DOUBAO_LIVE_CAPABILITIES, create: createDoubaoLivePcmAdapter }],
  ['haru-native', { capabilities: HARU_NATIVE_CAPABILITIES, create: createHaruNativePcmAdapter }],
]);
for (const [id, profile] of profiles) {
  if (profile.capabilities.mode !== 'native-duplex') throw new Error('Non-native voice profile: ' + id);
}

export function listVoiceProfiles() {
  return Array.from(profiles, ([id, p]) => ({ id, capabilities: p.capabilities }));
}

function requireProfile(id, requiredMode, options) {
  const profile = profiles.get(id);
  if (!profile) throw new RangeError('Unknown voice profile');
  if (requiredMode != null && profile.capabilities.mode !== requiredMode)
    throw new RangeError('Voice profile does not satisfy the required mode');
  if (profile.loopbackOnly) {
    const url = new URL(options.url);
    if (url.protocol !== 'ws:' || url.hostname !== '127.0.0.1' || url.pathname !== '/__gemini-fixture' ||
      url.username || url.password || url.search || url.hash) throw new Error('Gemini fixture is loopback only');
  }
  return profile;
}

// Attach exactly once using the existing DEV seam. Profile switches invalidate
// the old PCM player, not the application task controller. The old adapter
// cannot regain output even if its caller still holds a reference.
export function createVoiceProviderHost(ctx, ownsOutput) {
  let selected = null, retired = null;
  let mouthGeneration = 0, lastFrame = null;
  function cancel(reason = 'renderer-cancel') {
    if (!selected) return null;
    const { adapter, player } = selected;
    let receipt;
    try {
      if (adapter.hardCut) receipt = adapter.hardCut(reason);
      else if (adapter.hardStop) adapter.hardStop();
    } finally {
      receipt = player.cancel() ?? receipt;
    }
    return receipt;
  }
  // Task proposals from a retired provider are ignored. Already accepted
  // application tasks own their own cancellation/revision lifecycle.
  function retire() {
    if (!selected) return null;
    const current = selected;
    try { cancel('profile-retired'); }
    finally { selected = null; retired = current.player; lastFrame = null; }
    return retired.observe();
  }
  function select(id, { requiredMode, options = {}, onEvidence, onTask } = {}) {
    const profile = requireProfile(id, requiredMode, options);
    if (selected) throw new Error('Retire active profile first');
    if (retired) {
      const out = retired.observe();
      if (out.activeGeneration !== null || out.queuedNodes !== 0 || out.rms >= 0.001)
        throw new Error('Wait for retired profile digital silence');
      retired.dispose();
      retired = null;
    }
    const token = {};
    const player = createPcmPlayout(ctx, () => selected?.token === token && ownsOutput(), {
      sampleRate: profile.capabilities.output.rate,
      ...(profile.maxAheadSec === undefined ? {} : { maxAheadSec: profile.maxAheadSec }),
    });
    try {
      const adapter = profile.create({ ...options, player,
        onEvidence: e => { if (selected?.token === token) onEvidence?.(e); },
        onTask: e => { if (selected?.token === token) onTask?.(e); } });
      selected = { id, token, player, adapter };
      return { id, capabilities: profile.capabilities, adapter };
    } catch (error) {
      player.dispose();
      throw error;
    }
  }
  return {
    select, retire, cancel,
    resume: () => ctx.resume(),
    sample() {
      const frame = selected?.player.sample();
      if (!frame) { lastFrame = null; return null; }
      if (!lastFrame || lastFrame.local !== frame.generation || lastFrame.token !== selected.token) {
        lastFrame = { local: frame.generation, token: selected.token, generation: ++mouthGeneration };
      }
      return { generation: lastFrame.generation, rms: frame.rms };
    },
    observe() {
      return { id: selected?.id ?? null, output: selected?.adapter.observe() ?? retired?.observe() ?? null };
    },
    // Explicit teardown for this offline host. Driver cancel only gates audio;
    // app task cancellation is never implied by renderer disposal.
    dispose() {
      retire();
      retired?.dispose();
      retired = null;
    },
  };
}
