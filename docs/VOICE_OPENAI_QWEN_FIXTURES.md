# Native vendor wire fixtures: OpenAI and Qwen

**Offline-only experiment.** None of these modules opens a socket, looks up a credential,
executes a tool or selects a paid service. These codecs consume synthetic JSON objects;
the dedicated Node tests verify event interpretation, not provider acceptance, network latency,
speaker output, or model quality.

```sh
node --test tests/experiments/nativeVendorAdapters.test.mjs
```

## Shared boundary

The two retained native adapters accept `{player,onEvidence?,onTask?}` and expose
`event(msg[,metadata])`, `hardCut(reason)`, `observe()`, `ready`, `sessionId`.
Each codec instance owns a single connection and fresh 24 kHz local player.
A task projection is **not** a tool execution or task authorization. The caller
must keep its own task registry and scope it by physical connection/session and
task ID. Ignore old asynchronous callbacks after that connection is discarded.

For native duplex without response IDs, an explicit hard cut permanently gates
audio on the current connection: buffering/relabeling the next anonymous chunk
cannot prove it was generated after the cut. Independent task notifications can
still arrive before session closure. Reconnect with a fresh player and adapter;
never share or replay old anonymous audio. Natural conversational yield is not
an explicit digital cut. Acknowledgments are not playback or physical speaker
receipts. This deliberately does not implement network transport, model selection,
mic capture, server-side task cancellation, or a generic tool schema.

| Codec | Input / output raw mono PCM16LE | Audio identity | Explicit interruption |
|---|---|---|---|
| GPT-Live primary WS | 24 / 24 kHz | none on primary audio | local gate only |
| Qwen-Audio-Live native WS | 16 / 24 kHz | no response ID; session timeline | local gate only |

## GPT-Live primary WS

Public example model `gpt-live-1.2`. The primary connection starts at
`wss://api.openai.com/v1/live/sessions`, no model query. Client
`session.start` then server `session.started`; primary audio is
`session.input_audio.append.audio` and `session.output_audio.delta.delta`.
The latter has no documented response ID, event ID, or timestamp. Reflected
sideband media is a separate path with session-timeline ranges, not what
the listener actually heard. Do not play both paths.

Task notification `session.delegation.created` carries nested `delegation`
metadata (ID, target, type) and `offset_ms`, not a task prompt. The app
handles its own context/authorization. Client `session.thinking.append`,
`session.commentary.append` and `session.instructions.append` accept
`content` string plus required nullable `delegation_id`. Thinking context
is not directly spoken but is not a secrecy boundary. The server's matching
`*.appended` event acknowledges context injection, not speech. Session close is
a transport-level terminal and does not establish an answer/turn boundary.

Sources:
- [Primary WebSocket reference](https://developers.openai.com/api/reference/resources/live/primary-websocket)
- [Live delegation](https://developers.openai.com/api/docs/guides/live-delegation)
- [Sideband WebSocket reference](https://developers.openai.com/api/reference/resources/live/sideband-websocket)

## Qwen native Live WS

Official quickstart uses a workspace-specific
`wss://{WorkspaceId}.cn-beijing.maas.aliyuncs.com/api-ws/v1/live?model=qwen-audio-3.1-live`
service URL and a different frontend `session.update` model in its example,
`qwen-audio-4.0-realtime-preview`. The service selector and frontend model
are explicitly separate, so the fixture builder requires both strings and
selects neither by default. This documented example pair is not proof of
actual deployment/catalog availability or entitlement. The adapter checks
`session.created` → `session.updated` with native `duplex`/client delegation
before accepting PCM. It does not infer compatibility from a matching prefix.

Server `session.output_audio.delta` carries optional event ID and required
`start_ms/end_ms`, not playback clock or response ID. A session delegation can
be revised/supplemented with the same delegation ID but new event ID; never
deduplicate by task ID. Frontend completed tool calls are a distinct nested
`session.event` and receive `session.item.create` with function-call output.
Separate backend `response.event` is not a frontend call. Client
`session.instruction.append` (singular) acknowledges as
`session.instructions.appended` (plural). Qwen's commentary without
delegation ID means user text; the task-context builder deliberately refuses it.

Sources:
- [Qwen-Audio-Live guide](https://help.aliyun.com/zh/model-studio/qwen-audio-live)
- [Client events](https://help.aliyun.com/zh/model-studio/qwen-audio-live-client-events)
- [Server events](https://help.aliyun.com/zh/model-studio/qwen-audio-live-server-events)

## OpenAI Realtime GA (historical comparison, excluded)

Final decision: native duplex only. This turn-based codec and its two tests were removed from the active dev tree. Historical implementation/verification remains at commit 81fd58b; the following is a record of that comparison, not an available fallback.

Official conversational model example `gpt-realtime-2.1`, distinct URL
`wss://api.openai.com/v1/realtime?model=gpt-realtime-2.1`. This is GA
response/turn semantics, not the deprecated beta wire events and not GPT-Live.
The fixture configuration intentionally disables VAD and expects caller-owned
`input_audio_buffer.append`, `input_audio_buffer.commit` and `response.create`.
The historical decoder consumed `response.output_audio.delta` (not beta `response.audio.delta`),
`response.output_audio.done` and `response.done`; only a locally drained
generation is digital-drain evidence. New response IDs are distinct; late audio
from a cut response is rejected. Overlapping output or multiple output audio parts
are unsupported in this one-lane experiment, not silently mixed. An explicit
`response.cancel` and optional `conversation.item.truncate` builder takes
caller-supplied actual played duration, not received bytes; it sends nothing.
A speech_started VAD notification is advisory, not an implicit hard-cut policy.
`response.function_call_arguments.done` can be emitted for cancelled responses,
so the codec instead projects completed function-call items only; no tool is
automatically invoked.

Sources:
- [Realtime conversations](https://developers.openai.com/api/docs/guides/realtime-conversations)
- [Realtime client events](https://developers.openai.com/api/reference/resources/realtime/client-events)
- [Realtime server events](https://developers.openai.com/api/reference/resources/realtime/server-events)
