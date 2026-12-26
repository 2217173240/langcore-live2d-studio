# MOSS Live + MiniMax Cascade: offline vendor codec trial

Final decision: native duplex only. MOSS is retained. MiniMax cascade implementation and tests were removed from the active dev tree; historical code and tests remain at commit 81fd58b as evaluation evidence.

Source review: 2026-12-26. This is an experimental protocol projection, **not a provider connection or an end-to-end evaluation**. No credentials, network calls, quota usage, speech capture, account actions or new dependencies. All tests use synthetic protocol frames. Existing Studio/production behavior and default CI are unchanged.

| Adapter | MOSS by 模思智能 | MiniMax |
|---|---|---|
| Mode | Native duplex | ASR→text/tools→TTS cascade only |
| Model | `moss-live-1.1` (`moss-live-1.1-2026-12-03` pinned) | `asr-1.0`, `MiniMax-M3.1-Flash` or `MiniMax-M4`, `speech-2.8-turbo`/HD |
| Transport | WebSocket JSON+raw binary | multipart HTTP, SSE text, TTS WebSocket |
| Output | mono PCM S16LE 48k default | requested mono PCM 24k; sample width/endianness must be independently confirmed |
| Audio identity | run/turn/chunk | one physical synthesis stream only |
| Interruption | explicit stop; local hard-cut fails closed | local emulation, no verified remote cancel |
| Tasks | native client delegation events | completed text tool call proposals |

## MOSS

Official docs: [realtime WS](https://platform.moss.cn/docs/reference/moss-live/), [scenarios](https://platform.moss.cn/docs/scenarios/moss-live/), [model](https://platform.moss.cn/docs/models/moss-live-1.1). Endpoint `wss://api.moss.cn/v1/realtime?model=moss-live-1.1`. The gateway must attach session, check actual delegation/session-only memory, update session without errors, then enable microphone; no network or transport implementation here. Without media.configure the protocol default is input 16k and output 48k. If the caller sends media.configure it must await media.configured before starting media; the codec does not send configuration commands. Nondefault media configuration is accepted only if output confirms PCM16, 48k, mono and s16le framing. No WebRTC, video, server delegation or simultaneous interpretation support in this codec.

`createMossPcmAdapter({player,onEvidence,onTask})` uses one adapter per physical socket, requires `player.sampleRate===48000`. `event` accepts already-parsed JSON or ArrayBuffer/Uint8Array. Bind the next binary frame to `response.audio.context`, preserve opaque remote IDs, reject stale and duplicate media; local generation is monotonically increasing for that player. Two concurrently playing run IDs are not mixed: fail closed instead. Explicit provider stop clears its active run; local user hard stop gates this connection permanently (reconnect with a new player/adapter if desired). Queue rejection and wire framing violation gate output rather than silently lose samples. Transcripts are replacement snapshots, not append-only text.

`response.audio.done` seals input; observe() only detects a **digital** drained player terminal. `chunk-queued`, `server-audio-done`, `digital-drained`, `receipt-required` are local evidence, not provider wire receipts. Production requires a receipt owner that can track full consumption for each provider chunk, and partial progress of only the current unacknowledged head chunk for stopped playback. No fabricated `playback.chunk.completed`, `playback.completed` or `playback.stopped` is emitted. Without that receipt owner, MOSS is not ready for an actual connected run.

Delegation receives `data.delegation.id` plus `data.owner_turn_id`, `data.event_id`, `data.objective`, etc., and only client-mode delegation is dispatched as a proposed task. `session.delegation.cancelled` identifies the task to stop; local speech cut alone does not cancel it. Network submission, task execution, authorization, rollback, result suppression and retries stay with the application. Valid progress callbacks must use explicit `in_progress`; final results use `completed`/`failed`. Provider cancellation is not transactional rollback. Tool calls are not wired through this minimal MOSS PCM codec. Retain session-owned task IDs; no personal long-term memory scope.

## MiniMax (historical comparison, excluded)

The following records the earlier cascade experiment; no MiniMax adapter or fallback remains in the active selector.

Official docs: [ASR](https://platform.minimax.io/docs/api-reference/speech-to-text), [text API](https://platform.minimax.io/docs/api-reference/text-openai-api), [TTS WS](https://platform.minimax.io/docs/api-reference/speech-t2a-websocket.md). URLs: POST `https://api.minimax.io/v1/speech_to_text`; POST `https://api.minimax.io/v1/chat/completions`; WS `wss://api.minimax.io/ws/v1/t2a_v2`. Auth and request execution not implemented. The published ASR accepts uploaded audio files, not raw microphone input; SSE only streams transcription result. `buildMiniMaxAsrForm` accepts only bounded PCM16 LE mono 16 kHz WAV with validated RIFF/chunk lengths, data and ≤500s duration, `createMiniMaxSseDecoder` consumes UTF-8 byte fragments, `createMiniMaxAsrProjection` accepts ordered delta events. The text projection handles one choice, retains reasoning, only emits completed valid JSON object tool-call proposals after `finish_reason=tool_calls`; actual approval, schema checking and execution remain application responsibilities. Rejected proposals are not executed. The caller must terminate on decoder/codec error and validate full stream completion.

`requireMiniMaxMode('cascade')` is explicit. `createMiniMaxPcmAdapter({player,pcm16leVerified,onEvidence})` accepts parsed `connected_success`, `task_started`, `task_continued`. Require 24k player. Request `task_start` with model, voice ID and `audio_setting: {sample_rate:24000,format:'pcm',channel:1}`. Provider hex is converted to PCM only if trusted caller explicitly established signed 16-bit LE (`pcm16leVerified`, false by default; true in synthetic fixtures only). Docs specify PCM but don't establish the byte-width/endian in this schema. Extra info format mismatch/error/invalid hex/queue overflow cuts immediately. One utterance per physical socket; `is_final` seals local input, not heard audio. `task_finish` drains vendor queue, not hard cancel. Local hard cut permanently gates that connection. Fresh synthesis requires a new socket/player; no claim of provider-side cancellation or avoided charges. Native full-duplex adapter is intentionally unsupported.

## Deterministic checks

```sh
node --test tests/experiments/mossAdapters.test.mjs
```

Four retained MOSS tests for ordered binary + 48 kHz configured format identity, stale/duplicate/orphan handling, stop/new run separation, generation vs response terminal, transcript/delegation identity. Four additional MiniMax cascade tests (PCM/hex, WAV/SSE, tool proposals) passed historically in 81fd58b and were removed. Fake player proves protocol decisions only; it does not prove acoustic playback, bilingual quality, latency, actual transport compatibility, or task cancellation across live provider calls. Real provider testing needs separate approval, account/region/rate/format verification and a receipt-capable renderer. Current [MOSS price](https://platform.moss.cn/docs/models/moss-live-1.1) and [MiniMax prices](https://platform.minimax.io/docs/pricing/overview.md) are paid API pricing; free credits not assumed.
