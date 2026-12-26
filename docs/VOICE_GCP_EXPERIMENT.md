# GCP 第三阶段：真实官方 SDK + 本地 fake Gateway（2026-12-26）

**历史基础设施记录。** 用户最终要求只适配原生全双工，GCP 是网关协议并不能独立证明后端模型具备该能力，故不在当前四个原生 profile selector 中。以下独立实验及复现仍保留，不再作为活跃 provider 路径。

目的：确认第二阶段 [PCM 渲染 seam](VOICE_PCM_EXPERIMENT.md) 可以消费真实上游 SDK，而不是重造 Gateway 或把 fake provider 叫作模型 E2E。本轮与真实 Studio 页面、原 AgentDriver、WebAudio 相连；**Gateway 与模型输出均由测试合成**。没有真服务账号、模型请求、麦克风、摄像头、任务副作用、外部网络监听或付费。

## 已核实的上游边界

固定 [QwenAudio/qwen-audio-agent 399fda964338fa8fa3a683a3330bda230a79efca](https://github.com/QwenAudio/qwen-audio-agent/tree/399fda964338fa8fa3a683a3330bda230a79efca)，[package.json](https://raw.githubusercontent.com/QwenAudio/qwen-audio-agent/399fda964338fa8fa3a683a3330bda230a79efca/package.json) 声明包 2.3.0、Apache-2.0、公开子路径 `qwen-audio-agent/gateway-client-sdk`，导出 GatewayClient。[SDK 源码](https://raw.githubusercontent.com/QwenAudio/qwen-audio-agent/399fda964338fa8fa3a683a3330bda230a79efca/shared/gateway/client-sdk.mjs) 的导入闭包很小：协议、事件 schema、permission decisions 与 zod ^4.6.6。本机已安装 zod 4.6.7 与 esbuild 0.25.12，不安装整个包（整个包还包含本机语音/原生组件和构建脚本），不执行其 prepare/start。

[GCP 7.0](https://raw.githubusercontent.com/QwenAudio/qwen-audio-agent/399fda964338fa8fa3a683a3330bda230a79efca/docs/gateway-protocol.md) 描述会话握手与租约、任务、响应、媒体和回执的独立语义。[公开 SDK 契约](https://raw.githubusercontent.com/QwenAudio/qwen-audio-agent/399fda964338fa8fa3a683a3330bda230a79efca/docs/contract.md) 及[事件 schema](https://raw.githubusercontent.com/QwenAudio/qwen-audio-agent/399fda964338fa8fa3a683a3330bda230a79efca/shared/protocol/gateway-events.mjs) 明确 SDK `response.started`、`audio.delta`（audio / sampleRate / responseId）、`audio.done`、`playback.clear` 以及按 responseId 的 playback receipt。GCP 文档还使用 `response.output_audio.delta` / `.done` 等 Realtime 对齐形式；固定 SDK parser 对大部分语音事件转发通用 envelope，**本轮仅验证公开 SDK 事件表约定的形式，未声称真实服务器的 canonical wire aliases 已验证**。后续连接真实 Gateway 时需核对实际 profile/事件映射，不凭文件版本臆测。

[源代码](https://github.com/QwenAudio/qwen-audio-agent/blob/399fda964338fa8fa3a683a3330bda230a79efca/server/src/voice/realtime-input-runtime.mjs#L136-L148) 显示支持 `interruptionPlaysOut` 的 provider 的自动插话不会清已缓冲媒体，因此本地明确 hard cut 不能等待远端取消、VAD 或 generation terminal。另一方面，短附和/听者状态不该一律清声；本轮直接注入 soft 与 hard 信号验证行为，**未实现语义判别**。

## 最小接线

```text
官方 GatewayClient (临时源码 ESM bundle)
  ↔ WebSocket 同源 /__gcp-fixture（fake Gateway, GCP 7.0）
  → status / SDK event
      → gcp-pcm-adapter
          → 既有 pcm-playout + AgentDriver DEV tap
          → 真实 Studio / WebAudio digital observation
      → Task event projection（独立通道，不执行、不播报）
```

[gcp-pcm-adapter.mjs](../scripts/experiments/gcp-pcm-adapter.mjs) 是窄实验适配器：

- 只接受 session.ready 中单调 lease_generation；disconnected/replaced/occupied/revoked 等事件硬切本地、旧实例失去发声资格。GatewayClient 负责连接身份、握手、恢复与替换 socket，adapter 不复制它的协议层。测试旧 SDK 和 takeover 新 SDK 的握手/停止，**未对新 lease 实测续播/多设备原子接管**。
- `response.started` 打开候选响应，首次有效 `audio.delta` 才开始 PCM。仅支持 24 kHz mono PCM16LE；按 SDK responseId 绑定本地 generation/sequence，拒绝旧 ID、replayed media、乱入新响应、错误采样率。每 lease 保留至多 128 response IDs，达到上限 fail-closed，不淘汰旧 ID 导致复播。第二条并发响应不自动截第一条，本单 lane 实验拒绝而非自动排队；PCM 队列限额被拒时 hard cut，未实现网络背压重试或采样率转换。
- `audio.done` 封输入，不将其当播放完成。显式用户 hardCut 先同步调用现有 playout.cancel；`playback.clear` 同样硬切；`voice.state` / `response.interrupted` 不自动硬切。数字 started/cut/drain 观察通过现有实际 WebAudio 输出采样与源节点终态区分，不冒充物理音频回执。对零能量的真正音频，RMS 无法证明实际起播，adapter 不发布可听收据。
- 测试故意在**只连接本地 fake server** 的 client 上协商 `playback.receipts`，将上述数字观察映射为带 `fixture:'digital-only'` 的 SDK wire 消息，服务器以官方 schema 验证。它们仅用于合同测试，**绝不发给真实 Gateway**，不能代表用户已经听到或用来消费真实后台通知。生产前无物理验证先不协商 playback.receipts，避免伪确认。Task 事件只投影，无自动权限授予或任务取消。

## 测试结果

Mac arm64, Node 24.15.0，真实 Studio 浏览器入口 `/?mode=manual&char=langcore`，静音 Chrome。实际 SDK 走 WebSocket，fake Gateway 由现有测试 Vite HTTP 同源回环端口承载（仅 /__gcp-fixture），用上游 parser 校验握手、runtime command 与测试 receipt；不执行第三方 server。SDK bundle 799 KB，由固定 7 个源码/清单文件（含 LICENSE，约 104 KB）和已有 zod 打包，无 vendor 进 Git。

最终 opt-in 真实浏览器 **1/1**（测试 2.55 s，总 3.02 s）：

| 情形 | 观测 |
|---|---|
| Handshake / recovery | 实际 SDK 发 7.0.0 min/max、无 input.audio、input_enabled=false；lease=1，自动发 task.list，获 fake task.list.result。 |
| Backchannel/soft interruption | 注入 listening 和 response.interrupted 时，r1 的实际 PCM 流未 hard cut；task.running → task.completed 的合成结果展示，未提前发送 playback.ended，也无 task.cancel。 |
| 显式停止 | r1 已 done、仍排队 6 源；在 context clock 0.0587 s 同步清节点（即刻 RMS 仍有分析窗口历史 0.200），随后才让 SDK 发 response.cancel；0.1173 s 数字下游 RMS=0、queue=0、mouth=0。旧 responseId 的 delta 与重复 start 拒绝，无复活。此 58.7 ms 差值只是单次 muted browser analyser/帧观察，不是人耳停止延迟。 |
| 错误采样率 | 16 kHz PCM 拒绝，没有 started，fake-only cancelled；未悄悄当 24 kHz 播放。 |
| 输入封口与排空 | r2 audio.done 后有独立数字 started，在 context 0.8053 s 产生真实节点 drain 终态，0.864 s 下游 RMS=0 后才有 fake-only ended。 |
| clear 与租约 | r3 显式 playback.clear 切掉 6 源，0.976 s 数字归零。r4 正在播放时 fake takeover 以 4001 关闭旧 SDK，旧 SDK 实际 replaced 状态切 6 源，1.0827 s RMS/mouth/queue=0；新 SDK 协商 lease=2，旧 SDK 不通过新连接冒发 cancelled 回执。 |

测试总 receipt 顺序为 fixture-only：r1 started/cancelled、bad-rate cancelled、r2 started/ended、r3 started/cancelled、r4 started；旧 replaced 后没有其它回执。没有模型/声学与真实用户任务声明。上一步真实只读任务 + Studio/Pet 切换已单独验收，本轮 fake task 事件只验证 SDK 边界。

## 独立复现（只读临时源码，无安装）

准备 **显式** 的已有 Zod 4.6.7 包目录（含 package.json）和 esbuild 0.25.12 可执行文件路径；不从未核实目录自动发现，不运行 npm install 或 Qwen 包 lifecycle。安装缺少软件时退出，另行评估。以下需要读取固定 GitHub 公共原始文件；本地测试不联网。用完删除整个新建临时目录。

```sh
# 在 live2d-voice-dev worktree，先设置已有 ZOD_DIR 和 ESBUILD_BIN（绝对路径）
test -f "$ZOD_DIR/package.json"
test -x "$ESBUILD_BIN"
test "$(node -p "require(process.argv[1]).version" "$ZOD_DIR/package.json")" = 4.6.7
test "$("$ESBUILD_BIN" --version)" = 0.25.12
tmp=$(mktemp -d /tmp/live2d-gcp-sdk.XXXXXX)
mkdir -p "$tmp/shared/gateway" "$tmp/shared/protocol" "$tmp/node_modules"
for f in package.json LICENSE shared/gateway/client-sdk.mjs shared/protocol/gateway-client-protocol.mjs shared/protocol/gateway-events.mjs shared/protocol/realtime-events.mjs shared/permission-decisions.mjs; do
  curl --fail --silent --show-error --location --proto '=https' --proto-redir '=https' --max-time 20 \
    "https://raw.githubusercontent.com/QwenAudio/qwen-audio-agent/399fda964338fa8fa3a683a3330bda230a79efca/$f" -o "$tmp/$f" || exit 1
done
(cd "$tmp" && shasum -a 256 -c <<'SUMS'
d4b27b85ae20b4fce06be99f70fe02ca4ca3778692e70d78b78a82b591f6d534  package.json
1b53e5436e8d362c67ee40f717db5ddb658559067f2ba341baf12a86c714d383  LICENSE
82ece8de6b3a06a8fe610a7f88da02cb1793c3aa20071e78db837e048ad373ae  shared/gateway/client-sdk.mjs
e321750cad098d90e6129ea8355b1cd93f9bdaec076fcaab457edd1858ba8b1d  shared/protocol/gateway-client-protocol.mjs
5ced404314eb9a1ce5f3fdc64ee887c631e6fde0446c891ca9232b72bd294450  shared/protocol/gateway-events.mjs
f8fa168fa46257953a0070c18cbc67701d780c367cad40511650a05c913a156f  shared/protocol/realtime-events.mjs
4c1e399a3d58d94e0bebc04160834338648d771be2ec86c3b48ae9dfa478d21f  shared/permission-decisions.mjs
SUMS
) || exit 1
ln -s "$ZOD_DIR" "$tmp/node_modules/zod"
cat > "$tmp/entry.mjs" <<'JS'
export { GatewayClient } from 'qwen-audio-agent/gateway-client-sdk';
export { GatewayClientProtocolEvent, GatewayClientCapability, parseGatewayClientProtocolMessage, parseGatewayServerProtocolMessage } from 'qwen-audio-agent/gateway-client-protocol';
export { parseGatewayClientMessage, parseGatewayServerMessage } from 'qwen-audio-agent/gateway-events';
JS
"$ESBUILD_BIN" "$tmp/entry.mjs" --bundle --platform=browser --format=esm --outfile="$tmp/sdk-browser.mjs" || exit 1
QWEN_GCP_SDK_BUNDLE="$tmp/sdk-browser.mjs" REQUIRE_BROWSER_TESTS=1 BROWSER_TEST_PORT=5199 \
  node --test tests/experiments/gcpBrowser.test.mjs
# 确认退出浏览器测试后，再清理该次新建的 tmp 与临时依赖软链。
```

源码公开 Apache-2.0，上述固定 LICENSE 和源码均只保留在临时试验目录；没有提交/再分发第三方代码或 bundle，也不把本机依赖路径挂入默认应用。实验路径不进入 package 默认测试 glob/CI，不改生产代码或 npm 依赖。

**真实接入下一门槛**：用户显式批准某一模型的 API 资费/额度、真实语音传输和适当数据边界；先读取实际 Gateway negotiated capability、响应 alias/采样率，并在短会话用合成/知情同意语音测可听停声、AEC、中文背靠背/插话语义、后台任务受控工具权限、重连、可闻播放 receipt。SDK 还没有替代这些验证；不能把本轮合成 fixture 擅自升级为常驻语音服务。

## 独立复验

同日复核固定的 7 个源码/清单 SHA-256 均一致，并在新临时依赖软链、回环 fake Gateway 与无头 Studio 会话中重跑浏览器用例，1/1 通过（2.58 s 用例 / 3.00 s 总时长）。硬停前六个源在 context 0.0587 s 清除；0.1227 s 观察数字 RMS、queue、mouth 均为零。重复旧帧拒绝、自然 drain、clear、replaced 后归零，且 receipt 序列与第一次一致；没有 task.cancel，fake task.running/completed 与媒体回执保持独立。仍只证明本地 SDK 接线、数字播放和合成事件契约，真实服务 alias、可闻输出与后端任务必须另行验收。
