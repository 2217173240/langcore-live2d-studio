# 统一离线接线：provider registry 与真实 Studio 同一播放器切换

在 Studio 中直接体验 GPT-Live 与模思 MOSS 的[本地协议回放](VOICE_LAB.md)。其余适配器通过各自的离线测试验证。

## 用户目标与边界

仅统一适配原生全双工，当前包括 OpenAI GPT-Live、Gemini Duplex、千问 native Live、MOSS（模思智能）、豆包 Seed-Realtime 与 Haru native。用户明确不要工程拼凑的级联或回合式替代，避免 Studio/桌宠产品层直接依赖厂商。**截至本试验，只做离线适配，零外部推理费用**；不读取真实密钥、不连接远端模型、不接麦克风/摄像头、不启用真实工具执行，无自动付费/fallback 或默认 CI。

[综合技术方向](VOICE_VISION.md)、[Gemini](VOICE_GEMINI_EXPERIMENT.md)、[OpenAI/Qwen](VOICE_OPENAI_QWEN_FIXTURES.md)、[MOSS/MiniMax](VOICE_MOSS_MINIMAX_EXPERIMENT.md)、[Qwen GCP SDK](VOICE_GCP_EXPERIMENT.md)、[豆包](VOICE_DOUBAO_NATIVE_EXPERIMENT.md)、[Haru 与其他开放模型调查](VOICE_NATIVE_OPEN_MODELS.md) 记录分别核验到的公开文档/能力与限制。所有 provider fixtures 的模型输出皆为确定性合成信号，不代表真实语音模型的插话或任务能力。

## 统一入口，不统一语义

```js
import { createVoiceProviderHost, listVoiceProfiles } from './scripts/experiments/voice-provider-registry.mjs';
// existing AgentDriver DEV tap only; no new default renderer behavior.
const host = driver.attachDevPcmSource(createVoiceProviderHost);
await host.resume();
const { adapter, capabilities } = host.select('moss', { requiredMode: 'native-duplex' });
// fixture / trusted transport owner forwards documented MOSS wire events:
// adapter.event(eventOrBinary);
// explicit switch:
host.retire();
// Wait in caller until host.observe().output.rms<0.001 AND queuedNodes===0.
// Select again only after retirement is digitally silent.
// host.select('openai-live', {requiredMode:'native-duplex'});
// ...
host.dispose();
```

目前选择六个已研究且具备确定性离线接线的 native-duplex profile；后续应继续调查其他原生模型。新增 profile 只需独立 codec、公开协议证据、确定性 fixture 与 registry entry；registry 初始化强制拒绝非 native-duplex，不需改 Studio。未知 profile、已排除的 profile ID、要求不匹配的 mode 均在构造适配器前报错。Gemini 仅支持独立本机 fake WS 固定路径；无任何外部端点、账号、付费或隐式 provider fallback。其余适配器不拥有 socket，接受 caller 注入的事件，传输生命周期仍由 caller 管理。profile 各自保留标识符/插话/任务/receipt 的真实协议含义；共享的只是 PCM、宿主生命周期、播放 ownership、采样率及事实观察。

| profile | mode | ID/打断语义 | 输出 |
|---|---|---|---|
| openai-live | native-duplex | 连续无响应标识 / natural yield | 24 kHz PCM16LE |
| gemini-duplex | native-duplex | stream 非语义 turn / natural yield | 24 kHz PCM16LE |
| qwen-live | native-duplex | 连续时序 / natural yield | 24 kHz PCM16LE |
| moss | native-duplex | run + turn + chunk / explicit clear | **48 kHz PCM16LE** |
| doubao-seed-realtime | native-duplex | 无音频 response ID / 明确 provider speaking-cancel 边界 | 24 kHz PCM16LE（明确 pcm_s16le） |
| haru-native | native-duplex | Unix stream frame index / natural yield，硬停后整连接门控 | **48 kHz float32 LE → PCM16LE** |

宿主挂到同一原 AgentDriver 只一次。每次选中 profile 创建新 player，取消上一 player 的实际节点/增益、等待旧 analyser 数字清零，再释放旧 graph；过时 adapter 仍持有引用也不能复用已退休的 player，嘴型 generation 跨 profile 不复用。数字静音只是本地 output tap 的观测，不是人耳或端到端同步保证。退休后旧 provider 的 task proposal 不再转发；**此前已经被应用接受的 task 不会被语音层关闭或取消**，应用仍独立持有 task revision、请求权限及取消操作。宿主不发送模型要求的真实 playback receipts；MOSS receipt-required 仅标记缺少外部播放证明。effect 的完成由上层验证，不由 transcript/ACK 推断。

## 验收

```sh
REQUIRE_BROWSER_TESTS=1 BROWSER_TEST_PORT=5199 \
  node --test --test-concurrency=1 tests/experiments/providerRegistryBrowser.test.mjs \
  tests/experiments/nativeRateBrowser.test.mjs \
  tests/experiments/geminiDuplexBrowser.test.mjs \
  tests/experiments/pcmBrowser.test.mjs
node --test tests/experiments/nativeVendorAdapters.test.mjs \
  tests/experiments/mossAdapters.test.mjs \
  tests/experiments/doubaoLiveAdapter.test.mjs tests/experiments/haruNativeAdapter.test.mjs \
  tests/experiments/providerAudio.test.mjs tests/experiments/pcmGuard.test.mjs \
  tests/experiments/duplexSession.test.mjs
# Pinned actual Qwen SDK independent replay: see VOICE_GCP_EXPERIMENT.md.
```

真实入口 `/?mode=manual&char=langcore`，Chrome muted，同一个 AudioContext/AgentDriver 切换六个活跃 profile。OpenAI Live、Qwen Live、MOSS、豆包与 Haru 直接注入已核验 wire fixture；Gemini 用实际 loopback WebSocket fake server。Haru 是 6400帧/48k（约133ms）float32LE 原生二进制帧（分段输入模拟 Unix stream，不连接实际 Haru 进程），其他为合成200ms媒体；MOSS 9600帧/48k，其余4800帧/24k。每 profile 正 RMS 与实际 AgentDriver mouth；退休同步 queue=0，观察 digital RMS/mouth=0 方切下一 profile。

负例：拒绝未知、已排除的 `openai-realtime`、`minimax-cascade`、`qwen-gateway`、不匹配的 mode 和外部 Gemini 地址。旧 Qwen 连续流在 MOSS 已选中后不能重新发出声音；豆包退休后即使旧连接收到取消 ACK 与新的 response.created 仍不能在旧 player 发声；Haru 旧二进制帧也拒绝。旧 OpenAI task proposal 被宿主门控，已接受的独立读取真实临时文本任务继续完成。Gemini 单 fake WS 收到唯一 interaction.cancel、关 socket，未重连。GCP 实际 SDK 留作独立历史基础设施实验（七个固定 SHA-256 文件重新打包并独立回放1/1，临时文件清理），不纳入活跃原生 selector。

下一阶段应在明确授权、成本、隐私约束下选择一个真实模型短会话（合成/知情同意语音），只对有文档依据的功能逐项启用。真实开放麦 AEC、中文语义辨认、自然打断体验、音频抖动/背压、设备交接和 provider receipt 均需独立验收；当前 registry 未把能力表当作生产承诺。

## 历史七 profile 对照快照（2026-12-26，81fd58b）

以下复验属于先前评估范围，并非当前 selector 的功能数量。对照中的 MiniMax cascade、OpenAI Realtime turn-based 代码/测试已删除；Gateway 单独保留为历史 Phase 3。

集成复验后，再由不同执行过程独立运行 TypeScript `tsc --noEmit --incremental false`、上述 23 个 Node 合同和 8 个浏览器用例；均通过，无跳过（浏览器共约 15.99 秒）。原始 sandbox 阻止回环端口监听，明确授权的本地 loopback/无头浏览器模式重跑成功，未改变主机配置或对外暴露服务。七个 profile 逐一在同一 AudioContext 正数 RMS/口型后清零；MOSS 输出保持真实 48 kHz，其他 fixture 24 kHz。数字观察在切除节点以后约 48–53ms，非实际声学延迟。真实 SDK 单独复验见上文。此处不使用真实账户、密钥、模型、录音或付费额度。原始用户技术意图与所有阶段的入口见 [VOICE_VISION.md](VOICE_VISION.md)。

最终四 profile 已独立复验：TypeScript 无错误，17/17 Node 合同与 8/8 浏览器用例（14.95 s），无跳过，四个原生 profile 在同一 Studio 上依次实际播放并驱动口型、退休节点归零、旧连接事件无法重新发声。新的模型须经相同证据门槛后增补，不因供应商清单固定。

## 扩展探索（六个 native profile）

根据用户继续寻找其他原生全双工模型的要求，补入两种有公开协议证据和确定性 fixture 的候选：[豆包 Seed-Realtime](VOICE_DOUBAO_NATIVE_EXPERIMENT.md)（公开原生音频模型、direct JSON WS，仍须区分内部的批量 function call 与真正独立后台委派）；[Haru](VOICE_NATIVE_OPEN_MODELS.md)（本地 MLX 原生 app Unix-stream 类型帧，48k float32 显式转成现有 PCM renderer，未安装模型或启动本地推理）。二者仅通过协议层与同一 Studio 数字播放集成验收，不代表远端服务/本机模型实际运行，更不能由此得出性能、中文自然度或成本排名。

六 profile 首次集成复验 1/1，同一 Studio 约2.03s用例。豆包24k RMS .165、mouth .082；.3573s切除源→.4053s数字静音。Haru48k RMS .166、mouth .064；.4587s切除源→.5067s数字静音。旧 Qwen/豆包/Haru 事件不能复活，应用独立任务继续、无真实模型或本地推理进程。上述只是数字 WebAudio 时钟。

独立最终复验：TypeScript 无报错，27/27 Node 合同与 8/8 真实浏览器用例（15.51 s）全绿、无跳过。实际同一 Studio 依次选择六个原生 profile，Haru 的分段输入和浮点转换、豆包明确协议状态及实际 24/48k output 等接线均通过。Haru 上游源已按 [固定 commit 91b2450](https://github.com/higurashi-ai/Haru/blob/91b2450779f1afdf1a877d7e3ff08c519ab50995/haru_mlx/haru_mlx/native.py) 再核原始协议（wire contract 本身无版本）。上述复验没有启动真实 Haru 模型或连接任何实际厂商语音服务；资源、真实任务语义和人耳听感仍待后续授权测试。
