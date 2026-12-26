// Public GPT-Live primary WebSocket wire codec (not Realtime GA).
// https://developers.openai.com/api/reference/resources/live/primary-websocket
import { pcmFormat } from './provider-audio.mjs';
import { createNativeLivePcmAdapter } from './native-live-pcm-adapter.mjs';

export const OPENAI_LIVE_CAPABILITIES = Object.freeze({
  transport: 'openai-live-primary-websocket', mode: 'native-duplex',
  output: pcmFormat(24000), input: pcmFormat(24000), audioIdentity: 'none',
  interruption: 'natural-yield', taskCancel: 'client-owned', receipts: 'none',
});
export function openAiLiveStart({ model = 'gpt-live-1.2', voice, instructions } = {}) {
  return { type: 'session.start', session: { model, ...(instructions === undefined ? {} : { instructions }),
    audio: { format: { type: 'audio/pcm', rate: 24000 }, ...(voice === undefined ? {} : { output: { voice } }) },
    delegation: { type: 'client' } } };
}
export function openAiLiveContext({ kind, content, delegationId = null, eventId }) {
  if (!['thinking', 'commentary', 'instructions'].includes(kind) || typeof content !== 'string' || !content ||
      (delegationId !== null && (typeof delegationId !== 'string' || !delegationId)))
    throw new TypeError('Invalid Live context');
  return { type: 'session.' + kind + '.append', delegation_id: delegationId, content,
    ...(eventId === undefined ? {} : { event_id: eventId }) };
}
export function createOpenAiLivePcmAdapter(options) {
  return createNativeLivePcmAdapter(options, {
    provider: 'openai-live', initialEvent: 'session.started', readyEvents: ['session.started'], timedAudio: false,
    validateReady(s) {
      // Abbreviated official ready fixture omits configuration; full responses
      // must not contradict the fixed startup contract.
      const format = s.audio?.format;
      return (!format || format.type === 'audio/pcm' && format.rate === 24000) &&
        (!s.delegation || s.delegation.type === 'client');
    },
    getTask(v) {
      if (v.type === 'session.delegation.created' && typeof v.event_id === 'string' &&
          typeof v.delegation?.id === 'string' && v.delegation.type === 'delegation' &&
          v.delegation.target === 'client' && Number.isFinite(v.offset_ms) && v.offset_ms >= 0) {
        return { kind: 'delegation', delegationId: v.delegation.id, offsetMs: v.offset_ms };
      }
      return null;
    },
  });
}
