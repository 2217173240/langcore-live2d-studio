# MOSS-Live and the pinned CPM-o Desktop host

**Live compatibility remains unverified.** Keep voice, provider selection and task execution in CPM-o Desktop. The Banana stage follows the active client's player. It never needs MOSS credentials, an SDK runner or a second realtime connection.

The [public MOSS WebSocket reference](https://platform.moss.cn/docs/reference/moss-live/) identifies `moss-live-1.1` as stable and `moss-live-1.0` as an alias for 1.1 on `api.moss.cn`. The [pinned host](https://github.com/2217173240/CPM-o-Desktop/blob/156932f8790d90b445ed374a42436170db17ccaf534a4a068a2041c3102d3982/docs/frontend-providers.md) documents a Ruiyu endpoint. Its [URL builder](https://github.com/2217173240/CPM-o-Desktop/blob/156932f8790d90b445ed374a42436170db17ccaf534a4a068a2041c3102d3982/packages/core/src/plugins/o5-adapter/index.ts#L196-L202) preserves an explicit model query and otherwise defaults to 1.0. The public alias gives no assurance about a separate gateway.

| Contract | Public MOSS 1.1 | [Pinned CPM-o codec](https://github.com/2217173240/CPM-o-Desktop/blob/156932f8790d90b445ed374a42436170db17ccaf534a4a068a2041c3102d3982/packages/core/src/plugins/o5-adapter/moss-live.ts) |
| --- | --- | --- |
| Default audio | Tagged input uses `0x00` and 16 kHz mono PCM16. Output follows `response.audio.context` as untagged 48 kHz PCM16. | Matches this format. Sends 20 ms chunks and converts output to 24 kHz for the host. |
| Camera and screen | Negotiate video codecs and send encoded packets tagged `0x05` or `0x06`. | Sends JPEG with `0x01` or `0x02`. Leave video off for this combination. |
| Foreground tools | Function calls work separately from client delegation. The documented continuation follows confirmation of the function output. | Advertises tools such as `delegate_task`. Sends the result and continuation consecutively without waiting for confirmation. |
| Client delegation | Select `delegation.type=client` during attach, confirm mode, correlate created and cancelled events by delegation ID and track append acknowledgements. | Omits delegation at attach (public default `none`). Ignores those events. CPM-o's own Brain and MCP remain the task path. |
| Playback | In the default `client` mode, acknowledge fully played chunks, finish after audio done and queue drain, and report only elapsed time in the unfinished head chunk on stop. In `server` mode the server estimates progress at real-time speed and ignores client receipts. | [Explicitly requests `server`](https://github.com/2217173240/CPM-o-Desktop/blob/156932f8790d90b445ed374a42436170db17ccaf534a4a068a2041c3102d3982/packages/core/src/plugins/o5-adapter/moss-live.ts#L695-L701). The codec still emits receipts on binary decode, can finish on `response.ended`, and estimates stop time from accumulated delivered audio. These messages cannot establish what the user heard or how the separate Ruiyu gateway handles them. |

The [CPM-o client protocol](https://openbmb.cn/docs/en/applications/cpmo-desktop/development/client) has no arbitrary silent contact frame. [Wake perception](https://github.com/2217173240/CPM-o-Desktop/blob/156932f8790d90b445ed374a42436170db17ccaf534a4a068a2041c3102d3982/packages/admin-server/src/perception-feed.ts) accepts idle keyword audio. [Typed input](https://github.com/2217173240/CPM-o-Desktop/blob/156932f8790d90b445ed374a42436170db17ccaf534a4a068a2041c3102d3982/packages/protocol/src/interaction.ts#L157-L169) represents user speech in text form, and this codec drops `input.standalone`. Reading observations via Brain tools avoids impersonating a user or forcing speech. A tool result proves delivery to the caller. Model understanding requires separate evaluation.

## Offline verification

From the isolated host checkout after installing dependencies and building the packages, run the host tests and this probe.

```sh
pnpm --filter @cpmo/core exec vitest run test/moss-live.test.ts test/wire-dialect-frontend-providers.test.ts
node <<'JS'
const assert = require('node:assert/strict')
const { MossLiveCodec } = require('./packages/core/dist/plugins/o5-adapter/moss-live.js')
const codec = new MossLiveCodec()
assert.deepEqual(codec.onOpen(), [{ action: 'attach_session' }])
codec.encode({ type: 'session.init', system: { segments: [], tools: [] } })
codec.decode({ action: 'session_attached', data: { session_id: 's' } })
codec.drainFrames()
codec.decode({ action: 'session.updated', data: { error: '' } })
assert.equal(codec.drainFrames().find(f => f.action === 'media.configure').playback, 'server')
codec.decode({ action: 'media.configured', data: { error: '', playback: 'server' } })
codec.drainFrames()
const data = { run_id: 'r', turn_id: 't', chunk_id: 'c' }
codec.decode({ action: 'response.audio.context', data })
codec.decodeBinary(new Uint8Array(1920))
assert.equal(codec.drainFrames()[0].action, 'playback.chunk.completed')
codec.decode({ action: 'response.audio.stop', data })
assert.equal(codec.drainFrames()[0].played_audio_ms, 20)
JS
```

All 52 tests passed, including 29 MOSS tests with local WebSocket coverage. The probe confirmed a 20 ms receipt without a player. An isolated in-memory check of the [public SDK 0.1.0](https://www.npmjs.com/package/@mossai/mosslive/v/0.1.0) also verified client-mode validation, cancellation via abort, duplicate suppression and pending progress/result writes until matching acknowledgements. No provider was contacted. A live evaluation must separately check the actual endpoint's handshake, a complete tool round trip and interruption against the active player's clock.
