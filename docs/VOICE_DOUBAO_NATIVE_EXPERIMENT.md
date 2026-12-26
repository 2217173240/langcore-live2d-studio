# Doubao-Seed-Realtime native duplex offline experiment

**No commercial endpoint calls, credentials, mic, camera, or paid usage.**
This candidate is documented as a native multimodal full-duplex successor
to Seeduplex. Its continuously ingested microphone stream is distinct from
its provider-generated output-burst markers. Neither mere bidirectional
transport nor a tool callback alone qualifies a service as native duplex.

## Direct public protocol (2026-12-26 snapshot)

- Public model: Doubao-Seed-Realtime-1.0; `session.model = "1.3.0.0"`.
- Direct provider endpoint `wss://openspeech.bytedance.com/api/v3/realtime`,
  JSON text frames with `X-Api-Key` in a future authorized connector.
- `session.create` → `session.created` with `session.id`.
- Explicit voice selection is required. Input format `{type:"pcm",rate:16000}`
  implies 16-bit raw audio on input. Output must be explicitly configured as
  `{type:"pcm_s16le",rate:24000}`: output `pcm` is **32-bit**, not 16-bit.
- `input_audio_buffer.append` with Base64 `audio`, recommend 20 ms/640-byte
  PCM16 input at real-time cadence; do not stop this input because the model
  is speaking. If stopping mic uploads, official protocol requires
  `input_audio_mute.commit` / `input_audio_unmute.commit`. Optional force-commit
  is not a requirement of native duplex.
- The provider's exact client-state guidance is to use `response.created`
  (speaking), `response.canceled` (clear output synchronously), `response.done`
  (listening). ASR transcript events are **not** playback state or a cancellation
  policy. Output comes through `response.output_audio.delta` Base64 `delta`;
  `response.output_audio.done` only seals received media, not physical output.
  No assumed remote response ID on raw audio.
- `response.cancel` is an explicit client command; builder returns data but
  sends nothing. A local cut blocks media until the explicit provider boundary.
  The next `response.created` is accepted only after `canceled`/natural
  `done` and the prior generation has been cut or drained. In this one-lane
  experiment overlap is rejected. The codec assumes ordered, single direct WS
  delivery. Because raw chunks lack documented response identity, it cannot
  disambiguate illegal old packets arriving *after* a new provider speaking
  boundary. Reconnect with a fresh adapter and player if transport identity
  is uncertain. `response.canceled` always clears local queued audio, even
  if provider already returned to LISTENING, because its prior audio can be
  draining. No ASR event can reactivate the gate.
- Model supports audio/video; image/event processing is not in this codec.
  Official cap for video `2 FPS`; audio and image streams can be supplied
  independently on the same WS. Context aggregate (system/history/tool results)
  limited to 64K tokens per official reference.

```js
import { createDoubaoLivePcmAdapter, doubaoLiveStart } from '../scripts/experiments/doubao-live-pcm-adapter.mjs';
const config = doubaoLiveStart({voice:'zh_female_vv_jupiter_bigtts'});
// config is an offline wire object; no network.
const adapter = createDoubaoLivePcmAdapter({player});
adapter.event({type:'session.created',event_id:'s',session:{id:'synthetic'}});
adapter.event({type:'response.created',event_id:'r'});
// delta is 960 bytes encoded as Base64 = 20ms of 24k PCM16LE.
adapter.event({type:'response.output_audio.delta', delta: syntheticPcm});
adapter.event({type:'response.canceled',event_id:'stop'});
```

Deduplicate known event IDs; repeated valid identical PCM without ID is not
necessarily duplicate. No claim of audible playback. One physical connection
and fresh renderer per adapter, no automatic model/session retry.

## Task boundary

The native model's `response.function_call_arguments.done` can provide
`items:[{call_id,name,arguments}]`; project a batch to the application's own
authorization/executor. Results wire object:
`conversation.item.create:{items:[{call_id,role:"tool",content:[{type:"input_text",text:result}]}]}`.
The provider's integration guide says all batch results must be provided before
the model continues its final reply; **no verified native asynchronous
delegation protocol** comparable to GPT-Live/Qwen delegation. The codec does
not execute tools, send results, or treat media interruption as task cancellation.

## Tests

```sh
node --test tests/experiments/doubaoLiveAdapter.test.mjs
```

Synthetic PCM-only fixtures cover explicit type/sample-rate config, native
response state vs ASR, synchronous gate, late anonymous audio, duplicate IDs,
malformed PCM, digital drain versus provider done, and batched tool projection.

## Current commercial context and other candidates

Official public billing for Doubao-Seed-Realtime-1.0 voice is ¥0.20/min
(¥12/h); the published 100-minute prepaid resource bundle is ¥19.60.
Trial quota depends on console eligibility and may expire or transition to
paid use; no account or free entitlement was verified. RTC-managed product
may additionally charge RTC/tool resources and is not this direct codec.

Seeduplex 3.0 is the previous full-duplex voice-only provider version with
distinct direct endpoint `/api/v3/duplex/realtime/dialogue`,
model `1.2.6.1`; do not mix wire state examples between versions.
Legacy O2.0/SC2.0 and hybrid external LLM/TTS output are not equivalent
to this pure native mode.

StepAudio **3 Realtime** is a promising candidate: the model page explicitly
describes simultaneous speech, meaningful barge-in versus backchannels, and
continued conversation during backend work. Formal model ID
`stepaudio-3-realtime` (preview retires 2026-12-31), direct
`wss://api.stepfun.com/v1/realtime?model=stepaudio-3-realtime`, session price
¥0.65/min (¥39/h). The published generic wire API contains older model
examples, conflicting session.updated sample, VAD/commit/response semantics,
and doesn't specify the current GA model's precise PCM sample-rate contract
or asynchronous task lifecycle. Official preview cookbook uses 24 kHz as a
starting point but requires checking current session format. Model feature
claims alone do not validate a safe adapter, so no StepAudio codec is added.

MiniCPM-o 4.5 is another promising native duplex option. The official
2026-04-28 announcement identifies a hosted full-duplex API at
`https://api.modelbest.cn/minicpmo45/v1/` with free access **at announcement**,
no VAD required, and links `https://api.modelbest.cn/minicpmo45/docs`.
That reference was not accessible via the research service; no current
entitlement, hosted event schema, or limits verified. The open-source demo's
local `/ws/duplex/{session_id}` protocol and model's per-second
prefill/generate units establish technical capability, not identity of
hosted API. No hosted adapter added.

Sources:
- [Doubao-Seed-Realtime-1.0 direct reference](https://docs.volcengine.com/docs/doubao-voice/seedrealtime?lang=zh)
- [Doubao native full-duplex product overview](https://docs.volcengine.com/docs/doubao-voice/product-overview-13?lang=zh)
- [Access guide](https://docs.volcengine.com/docs/doubao-voice/access-must-read?lang=zh)
- [Billing](https://docs.volcengine.com/docs/doubao-voice/billing-instructions?lang=zh)
- [Seeduplex 3.0 voice-only reference](https://docs.volcengine.com/docs/doubao-voice/end-to-end-real-time-voice-full-duplex-version?lang=zh)
- [RTC pure vs hybrid orchestration](https://docs.volcengine.com/docs/real-time-communication/integrate-end-to-end-real-time-speech-llm?lang=zh)
- [StepAudio 3 model](https://platform.stepfun.com/docs/zh/guides/models/stepaudio-3-realtime), [event schema](https://platform.stepfun.com/docs/zh/api-reference/realtime/chat), [pricing](https://platform.stepfun.com/docs/zh/guides/pricing/details), [preview cookbook](https://platform.stepfun.com/cookbook/stepaudio-3-realtime)
- [OpenBMB MiniCPM-o 4.5 release](https://openbmb.cn/newsroom/minicpm-o-4-5-technical-report), [open-source duplex protocol](https://github.com/OpenBMB/MiniCPM-o-Demo/blob/main/docs/en/architecture/duplex.md)
