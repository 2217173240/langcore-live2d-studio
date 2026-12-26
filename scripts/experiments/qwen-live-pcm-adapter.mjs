// Native Alibaba Cloud Qwen-Audio-Live, distinct URL service selector and frontend model.
// https://help.aliyun.com/zh/model-studio/qwen-audio-live
// https://help.aliyun.com/zh/model-studio/qwen-audio-live-client-events
// https://help.aliyun.com/zh/model-studio/qwen-audio-live-server-events
import { pcmFormat } from './provider-audio.mjs';
import { createNativeLivePcmAdapter } from './native-live-pcm-adapter.mjs';

export const QWEN_LIVE_CAPABILITIES = Object.freeze({
  transport: 'qwen-live-websocket', mode: 'native-duplex',
  output: pcmFormat(24000), input: pcmFormat(16000), audioIdentity: 'none',
  interruption: 'natural-yield', taskCancel: 'client-owned', receipts: 'none',
});
// Offline only: caller supplies independently verified serviceModel & frontendModel.
// The documented URL selector and frontend quickstart model are different strings.
export function qwenLiveConfig({ serviceModel, frontendModel } = {}) {
  if (typeof serviceModel !== 'string' || !serviceModel ||
      typeof frontendModel !== 'string' || !frontendModel) throw new TypeError('Both model selectors required');
  return { serviceModel, update: { type: 'session.update', session: { model: frontendModel,
    modalities: ['text', 'audio'], turn_detection: { type: 'duplex' }, delegation: { type: 'client' } } } };
}
export function qwenLiveContext({ kind, content, delegationId, eventId }) {
  // No delegationId commentary = USER TEXT, not a broadcast or quiet note. Reject here.
  if (!['thinking', 'commentary', 'instruction'].includes(kind) || typeof content !== 'string' || !content ||
      typeof delegationId !== 'string' || !delegationId) throw new TypeError('Task delegation required');
  return { type: 'session.' + kind + '.append', delegation_id: delegationId, content,
    ...(eventId === undefined ? {} : { event_id: eventId }) };
}
export function qwenLiveToolResult(callId, output) {
  if (typeof callId !== 'string' || !callId || typeof output !== 'string') throw new TypeError('Invalid tool result');
  return { type: 'session.item.create', item: { type: 'function_call_output', call_id: callId, output } };
}
export function createQwenLivePcmAdapter(options) {
  return createNativeLivePcmAdapter(options, {
    provider: 'qwen-live', initialEvent: 'session.created', readyEvents: ['session.updated'], timedAudio: true,
    validateReady(s) {
      return s.turn_detection?.type === 'duplex' && s.delegation?.type === 'client' &&
        typeof s.model === 'string' && !!s.model;
    },
    getTask(v) {
      if (v.type === 'session.delegation.created' && typeof v.event_id === 'string' &&
          typeof v.delegation_id === 'string' && Number.isFinite(v.offset_ms) && v.offset_ms >= 0) {
        return { kind: 'delegation', delegationId: v.delegation_id, taskId: v.task_id, offsetMs: v.offset_ms,
          summary: v.summary, context: v.context, supplements: v.supplements };
      }
      if (v.type === 'session.event' && typeof v.event_id === 'string' && v.event?.type === 'response.output_item.added' &&
          v.event.item?.type === 'function_call' && v.event.item.status === 'completed' &&
          typeof v.event.item.name === 'string' && typeof v.event.item.call_id === 'string' &&
          typeof v.event.item.arguments === 'string') {
        return { kind: 'frontend-tool', callId: v.event.item.call_id, name: v.event.item.name, arguments: v.event.item.arguments };
      }
      return null;
    },
  });
}
