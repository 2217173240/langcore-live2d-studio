# Running Banana in CPM-o Desktop

This is an opt-in **private, local source build**. Use the existing CPM-o Desktop pet page, task permissions and full-duplex client. LCLive2D supplies a renderer and a restricted mode of its existing MCP driver. The Studio, mobile and standalone Pet entry points still work independently.

The [pinned renderer registry](https://github.com/OpenBMB/CPM-o-Desktop/pull/42) is available from the author's fork. No upstream merge is required. The earlier [standalone demo](https://github.com/2217173240/cpmo-banana-pet-demo/tree/2718973c4190819a265e8b162e792c4aed6c1b96) demonstrates the host interface. Use the scripts in **this repository** for the integrated version.

## Reproduce offline

Use Node 24 with native TypeScript stripping, pnpm and Git. The run here used Node 24.22.3, pnpm 11.25.0 and Linux Chromium. Use an isolated checkout of the host. The commands below start in the LCLive2D root on dev and assume a sibling directory named host. Skip the clone when the pinned host is already checked out.

```sh
git clone --branch pet-renderer-contract https://github.com/2217173240/CPM-o-Desktop.git ../host
git -C ../host checkout --detach 156932f8790d90b445ed374a42436170db17ccaf534a4a068a2041c3102d3982
pnpm install --frozen-lockfile --ignore-scripts
(
  cd ../host
  pnpm install --frozen-lockfile --ignore-scripts
  (cd packages/core/node_modules/better-sqlite3 && npm run install)
  pnpm -r --filter './packages/**' build
)
node --test --test-concurrency=1 tests/cpmo*.test.mjs
CHROME_PATH=/usr/bin/chromium node scripts/cpmo/verify.mjs ../host --record
```

The native SQLite install needs a matching prebuild or a working node-gyp toolchain. Omit `--record` to skip FFmpeg. Keep loopback ports 46792 and 46793 free. Use a clean shell without any live provider overrides. The test makes a temporary web build, initializes an isolated CPM-o database and config, opens the real `/pet` page, uses the browser role menu and drives the installed player. It removes the throwaway server data and build on exit. Inspect the printed private evaluation directory for `results.json`, an idle screenshot and optional silent MP4. The status overlay is added only for recording. Keep the entire directory private.

The server, Brain task loop, authorization queue, MCP discovery and stdio transport, browser sockets, Web Audio, animation and receipts run their production code. The O5 peer supplies a known waveform. The task model peer returns deterministic tool calls over HTTP. A silent MediaStream replaces hardware capture. The fixture answers only its own allowlisted one-time prompts in the disposable host. The peer uses the default deferred discovery path and checks that all seven body tools appear in the next Brain request. It neither configures an existing installation nor contacts a model provider.

The interruption check uses two clocks. At the local cut the player must freeze, and in-flight packets must leave that clock, the rendered mouth and the meter silent. The server's `session.state` acknowledgement marks the boundary on the ordered interaction socket. No more audio frames may arrive for the interrupted reply after that acknowledgement.

The reconnect check also returns a deliberate HTTP 503 on the first task snapshot after a missed cancellation. The stage keeps its last known state and retries on the existing refresh timer with exponential backoff capped at 30 seconds. A successful snapshot stops retries. The test requires the cancelled result on the same reconnected socket.

### Recorded offline run

Two successive sessions had one active input each and a peak of one simultaneous session. The fixture approved 12 prompts individually. In one rendered frame, two tasks were running while voice, gaze, expression and gesture were active. Interrupting playback after 4,775 ms of scheduled audio brought both RMS and mouth opening to zero. That figure measures played audio duration, not interruption latency. The first gesture returned `interrupted`, its replacement and the expression returned `done`, and the unrelated task completed across reconnect. The test also checked late audio rejection, terminal task replay protection and natural playback completion. The synthetic task peer does not implement foreground memory compression. Warnings about incomplete compression are expected in this test.

## Use a configured host

1. Run `node scripts/cpmo/build.mjs ../host`. Keep the printed web directory and MCP server object. This build omits test diagnostics. It checks the host revision and local source tree, verifies the original pack, notice and texture digests and builds a temporary copy of admin-web. The vended Cubism scripts absent from the public checkout are omitted there. Neither checkout is patched in place.
2. Start **one** CPM-o service with that directory. Close any other instance using the same files or ports. For an existing source installation keep its data, database and config paths. The host resolves `CPM_CONFIG_FILE` independently of `CPM_DATA_DIR`. A desktop release may use different paths. Back up data before changing versions. From the host root, with `CPM_WEB_DIST` set to the absolute printed path, run the following command.

```sh
CPM_BIND_HOST=127.0.0.1 ADMIN_PORT=46300 CPM_ALLOWED_HOSTS=127.0.0.1:46300 \
CPM_WEB_DIST="${CPM_WEB_DIST:?set the printed private dist path first}" \
node packages/admin-server/dist/index.js
```

3. Open the management page at `http://127.0.0.1:46300/`. Under Capabilities → MCP services add the printed entry as a one-element JSON array, retaining the name `body`. If server configuration is file-managed, append the object to the existing `mcp.servers` array and restart. Preserve other servers. Wait for `GET /api/v1/mcp/servers` to show the connected server and seven tools. Use the host refresh control if necessary. Keep the exact origin, including the port, in the printed MCP arguments. The driver itself listens on 127.0.0.1:46793.
4. Open `http://127.0.0.1:46300/pet`. While idle, right-click the current pet, choose **Character → 语核酱 · Yuhe-chan**. The status chip also opens the menu when visible. Select the host's already authorized native duplex provider and Brain configuration. Use the host's normal conversation, interruption, task correction, stop and approval controls. Starting a live session can use the microphone and provider quota.
5. When testing agent access, ask Brain to find `mcp_body_avatar_` tools, observe the current canvas, make a silent gesture and check its operation receipt. Default deferred MCP discovery uses `find_tools`. Approve the desired operations using the normal host policy. A model may choose not to call tools. To remove the integration, disable the body MCP entry, stop the service, restore its original web directory and discard the private temporary build.

## What crosses the boundary

| Primitive | Runtime path | Verified condition |
| --- | --- | --- |
| Observation | Host click classifier → canvas hit mask → timestamped, silent facts → `avatar_observe` | A drag produces no tap. The Brain's next model request contains touch region, UV, duration, view geometry, feedback and co-gaze. A changed view invalidates older gaze. |
| Floor | Existing `/ws/interaction` → interrupt gate → PcmPlayer → stage | One media owner at a time. The local clock counts played buffer intervals, excludes preroll and gaps, freezes on cut and advances generation before replacement audio. Only the active player can drive the mouth. |
| Embodiment | MCP → AgentDriverCore → AgentDriverEngine → HostRenderFrame → Banana | Physical input releases agent gaze. Speech, expression and gesture overlap. Speech interruption leaves motion intact. Operation IDs select a track for cancellation. |
| Action | Brain → existing management `/ws`, prompt store and task ledger → stage | The body reports progress, waits for permission and reacts to terminal status. Correct a running job via `POST /api/v1/delegations/:id/send`. Stopping a specific job via `POST /api/v1/delegations/:id/stop` aborts its in-flight request. A separate job continues through interruption and management reconnect. |

### When the agent can see an observation

Observation uses **pull**. The renderer publishes silent facts to its local driver. Brain must discover and call `avatar_observe` while the facts are fresh. The tool result then reaches the next model request **in that task**. No observation automatically enters the next voice turn or starts a task. A physical tap retains the host's normal configured conversation action. The offline test checks that the contact is absent before the tool call, arrives in a tool result, and sends neither typed speech nor a card action. Model initiative and understanding still need a live evaluation.

The pinned host has no supported silent event path from the pet to a model.

- [Interaction input](https://github.com/2217173240/CPM-o-Desktop/blob/156932f8790d90b445ed374a42436170db17ccaf534a4a068a2041c3102d3982/packages/protocol/src/interaction.ts#L277-L293) has 15 message types. Text represents typed user speech. The [perception socket](https://github.com/2217173240/CPM-o-Desktop/blob/156932f8790d90b445ed374a42436170db17ccaf534a4a068a2041c3102d3982/packages/admin-server/src/perception-feed.ts#L98-L130) accepts only idle keyword audio.
- Internal `event` and `sensor` tracks exist, but [the foreground subscriber](https://github.com/2217173240/CPM-o-Desktop/blob/156932f8790d90b445ed374a42436170db17ccaf534a4a068a2041c3102d3982/packages/core/src/plugins/interaction-bridge/index.ts#L2391-L2404) selects audio, video, image and text. [Brain's subscriber](https://github.com/2217173240/CPM-o-Desktop/blob/156932f8790d90b445ed374a42436170db17ccaf534a4a068a2041c3102d3982/packages/core/src/plugins/interaction-bridge/index.ts#L3576-L3599) retains only user and assistant text for context. The host's internal [task progress channel](https://github.com/2217173240/CPM-o-Desktop/blob/156932f8790d90b445ed374a42436170db17ccaf534a4a068a2041c3102d3982/packages/core/src/plugins/interaction-bridge/index.ts#L6075-L6096) can produce speech on some providers. The pinned MOSS adapter drops standalone input.

**Retention and permissions.** The driver coalesces by kind, expires observations at read time and clears its in-memory window on renderer disconnect. Authorized tasks share that one renderer window. A voice-session change alone may leave it connected. The [host MCP client](https://github.com/2217173240/CPM-o-Desktop/blob/156932f8790d90b445ed374a42436170db17ccaf534a4a068a2041c3102d3982/packages/core/src/plugins/mcp/index.ts#L657-L688) sends the tool name and arguments without task or voice-session identity. TTL cannot retract results already delivered. CPM-o can store a [tool log excerpt](https://github.com/2217173240/CPM-o-Desktop/blob/156932f8790d90b445ed374a42436170db17ccaf534a4a068a2041c3102d3982/packages/core/src/plugins/brain/index.ts#L2051-L2067) and [task event history](https://github.com/2217173240/CPM-o-Desktop/blob/156932f8790d90b445ed374a42436170db17ccaf534a4a068a2041c3102d3982/packages/core/src/plugins/brain/index.ts#L2701-L2727). Grant observation access only to tasks allowed to see that context.

### Body controls

The remaining tools are `avatar_get_capabilities`, `avatar_focus`, `avatar_set_state`, `avatar_perform`, `avatar_interrupt` and `avatar_get_operation`. Use the current environment's `viewRev` for focus in canvas CSS pixels. A focus receipt confirms acceptance until expiry, physical input or a view change. Use performance for timed expressions and gesture for simultaneous keyframes. Check the recipient's final status. Accepted work can still fail or be interrupted. This MCP profile cannot synthesize speech, play audio, record, select another role or stop a PA task. The host owns its normal permission policy and task controls.

The driver accepts one renderer from the specified loopback origin. Its HTTP control channel uses a per-process bearer and rejects browser origins. Loopback and browser origin filtering assume a trusted local machine. Do not proxy or expose either port. The body sends no raw audio, task text, screen data or transcripts. Keep the host responsible for its own data retention.

## Scope and licenses

The renderer is independent of the speech provider. The temporary build registers the adapter in the existing stage registry and adds narrow local hooks to the host's management feed and player. The hooks check exact source markers and fail on drift. The host fork stays Apache-only. The AGPL adapter, test code and private combined build stay separate from that fork. Packages contain data only. Browser scripts come from the local build.

Only the evaluation installer pins `src/characters/langcore/pack.json` and `public/model/` to their original bytes from `33aab0c`. The renderer discovers the installed rig and expressions at runtime. 语核酱 / Yuhe-chan by Misakago is [CC BY-NC-ND 4.0](../public/model/NOTICE.txt). Retain the notice. Keep all evaluation media, built assets and recordings private.

For MOSS-Live 1.1 versus the host's default 1.0 adapter see [the protocol comparison](CPMO_MOSS_COMPATIBILITY.md). A local playout measurement does not certify provider-side acknowledgement timing or sound at a physical speaker. Live model behavior, long-term PA memory, microphone and acoustic echo handling, keyword wake, native desktop window behavior and physical display scaling still require separate acceptance. No ASR/TTS cascade, new memory service or second agent loop is involved.

## Regression checks

Run the host checks in the pinned checkout. They exercise the official test peers, the keyword socket, the interrupt gate, the renderer contract and the task status mapper.

```sh
pnpm --filter @cpmo/admin-server exec vitest run test/perception-feed.test.ts test/e2e-real-chain.test.ts --minWorkers=1 --maxWorkers=1
pnpm --filter @cpmo/admin-web exec vitest run test/pet-status.test.ts test/interrupt-gate.test.ts test/voice-audio.test.ts test/pet-roles.test.ts test/pet-stage-registry.test.ts test/task-stop.test.ts --minWorkers=1 --maxWorkers=1
pnpm --filter @cpmo/core exec vitest run test/moss-live.test.ts test/wire-dialect-frontend-providers.test.ts
```

From the LCLive2D root, use the regular pack, build and test gates. Set `CHROME_PATH` for browser tests. On software rendering hosts run browser suites separately from compilation and recording.

```sh
pnpm run check:packs
pnpm test
pnpm run build
node scripts/check-perf-budget.mjs
node scripts/qa/check-physics.mjs
node --test --test-concurrency=1 tests/cpmo*.test.mjs tests/agentOperations.test.mjs tests/sameWindowDuplex.test.mjs
node --test --test-concurrency=1 tests/browser/agentCharacterSwitch.test.mjs tests/browser/petAgentSwitch.test.mjs tests/browser/higMaterialCss.test.mjs tests/browser/stageTouch.test.mjs
```

### Reproduce the standalone Studio to Pet PCM handoff

This separate development experiment uses `AgentDriverEngine.attachDevPcmSource`. The CPM-o body disables that entry point and follows its existing PcmPlayer. Run these tests on an idle machine. Omit `LC_PCM_COMPACT` for the normal 1440×960 viewport. The option selects 320×240 for software WebGL. It leaves the real renderer, 24 kHz and 48 kHz signals, timeouts and Web Audio clock intact.

```sh
export CHROME_PATH=/usr/bin/chromium
export LC_PCM_COMPACT=1
node --test --test-concurrency=1 tests/experiments/nativeRateBrowser.test.mjs tests/experiments/pcmBrowser.test.mjs
node --test --test-name-pattern='actual Studio PCM' tests/experiments/pcmBrowser.test.mjs
node --test --test-name-pattern='real Pet connection' tests/experiments/pcmBrowser.test.mjs
```

The first command runs the full pair of files. The next two isolate different timing conditions. Both launch the real Pet, require simultaneous nonzero RMS and mouth movement before transfer, reject overflow, require a cut **before** the last scheduled sample and check the old device is silent before playing on the new one. Both test task continuity, cancellation and natural drain.

* **Cold launch** starts a new browser page only after Studio is playing. It includes Vite module loading, browser traffic interception, React startup and the Pet WebSocket handshake in the time available to take over. There is no WebSocket interception in this case.
* **Connection control** loads the same page first and holds only its initial driver connection until Studio is playing. Playwright then connects to the real server and forwards traffic unchanged. This measures transfer with the page load removed from the audio window.

Read `PCM handoff` in the test output. The 1.5 s limit normally admits nine 160 ms blocks with a 35 ms lead. Generation 2 is open for more data. After its last scheduled sample it can still be active with zero queued nodes.

| Field | Measurement |
| --- | --- |
| `audioBudgetMs` | Audio left when the test observed both RMS and mouth movement |
| `upgradeMs` | Wall time from requesting the page or releasing its connection until the server's first Pet driver upgrade |
| `remainingMs` | Scheduled tail minus the actual cut time on the same AudioContext. A negative value means the handoff was too late to exercise queued cancellation. A positive node count alone may also include delayed end callbacks. |

To compare another revision, export it to a temporary directory with `git archive`. Copy the two PCM test files from the current checkout into that directory and use the same dependencies, Chromium executable and viewport. Run the two isolated cases sequentially. No model, desktop shell or hardware microphone is involved.

In isolated Linux Chromium probes with the same short burst and a fresh Pet page, the first server upgrade came 1,953 ms after requesting the page on `33aab0c` and 1,793 ms on `af2a10e`. Cuts came 525 ms and 446 ms after the respective tails. Both Studio instances yielded and reached zero RMS and mouth opening. The delay existed before CPM-o integration. These timings depend on load. The tests now wait for actual renderer samples before the first audio, admit the first pair of buffers together and capture onset inside the page to avoid racing an automation round trip against a 160 ms block. No stream is extended. The two independent sockets still carry separate role notifications. The test waits for observable silence and makes no cross-socket atomicity claim.

One five-case run on Chromium 156 with SwiftShader and `LC_PCM_COMPACT=1` passed four cases. The cold case observed 1,315 ms of audio remaining and reached the server after 1,466 ms. Studio cut an empty queue 145 ms after its tail. The connection control reached the server in 32 ms, dropped eight queued nodes with 1,257 ms remaining and completed the Pet stream. An isolated cold launch during diagnosis also succeeded with 204 ms remaining. Keep the cold assertion enabled. A fast connection alone cannot establish a cold-start latency guarantee.
