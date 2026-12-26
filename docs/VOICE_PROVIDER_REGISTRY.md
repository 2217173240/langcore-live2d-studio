# 统一离线接线：provider registry 与真实 Studio 同一播放器切换

## 用户目标与边界

统一适配 OpenAI、Gemini、千问、MOSS（模思智能）、MiniMax 的公开声音媒体接口，避免 Studio/桌宠产品层直接依赖厂商。**截至本试验，只做离线适配，零外部推理费用**；不读取真实密钥、不连接远端模型、不接麦克风/摄像头、不启用真实工具执行，无自动付费/fallback 或默认 CI。

[综合技术方向](VOICE_VISION.md)、[Gemini](VOICE_GEMINI_EXPERIMENT.md)、[OpenAI/Qwen](VOICE_OPENAI_QWEN_FIXTURES.md)、[MOSS/MiniMax](VOICE_MOSS_MINIMAX_EXPERIMENT.md)、[Qwen GCP SDK](VOICE_GCP_EXPERIMENT.md) 记录分别核验到的公开文档/能力与限制。所有 provider fixtures 的模型输出皆为确定性合成信号，不代表真实语音模型的插话或任务能力。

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

选择固定 profile；未识别 profile、要求不匹配的 mode、未验证 MiniMax PCM16LE 格式均在构造适配器前报错。Gemini 仅支持独立本机 fake WS 固定路径；无任何外部端点、账号、付费或隐式 provider fallback。其余适配器不拥有 socket，接受 caller 注入的事件，传输生命周期仍由 caller 管理。profile 各自保留标识符/插话/任务/receipt 的真实协议含义；共享的只是 PCM、宿主生命周期、播放 ownership、采样率及事实观察。

| profile | mode | ID/打断语义 | 输出 |
|---|---|---|---|
| openai-live | native-duplex | 连续无响应标识 / natural yield | 24 kHz PCM16LE |
| openai-realtime | realtime-turn | response / 明确局部清声 | 24 kHz PCM16LE |
| gemini-duplex | native-duplex | stream 非语义 turn / natural yield | 24 kHz PCM16LE |
| qwen-live | native-duplex | 连续时序 / natural yield | 24 kHz PCM16LE |
| qwen-gateway | gateway-mediates-model | response ID 和 lease / explicit clear | 24 kHz PCM16LE |
| moss | native-duplex | run + turn + chunk / explicit clear | **48 kHz PCM16LE** |
| minimax-cascade | cascade | 单次 TTS / 无 native duplex 保证 | 24 kHz PCM16LE（**仅 fixture 显式确认，真实编码待验证**） |

宿主挂到同一原 AgentDriver 只一次。每次选中 profile 创建新 player，取消上一 player 的实际节点/增益、等待旧 analyser 数字清零，再释放旧 graph；过时 adapter 仍持有引用也不能复用已退休的 player，嘴型 generation 跨 profile 不复用。数字静音只是本地 output tap 的观测，不是人耳或端到端同步保证。退休后旧 provider 的 task proposal 不再转发；**此前已经被应用接受的 task 不会被语音层关闭或取消**，应用仍独立持有 task revision、请求权限及取消操作。宿主不发送模型要求的真实 playback receipts；MOSS receipt-required 仅标记缺少外部播放证明。effect 的完成由上层验证，不由 transcript/ACK 推断。

## 验收

```sh
REQUIRE_BROWSER_TESTS=1 BROWSER_TEST_PORT=5199 \
  node --test --test-concurrency=1 tests/experiments/providerRegistryBrowser.test.mjs \
  tests/experiments/nativeRateBrowser.test.mjs \
  tests/experiments/geminiDuplexBrowser.test.mjs \
  tests/experiments/pcmBrowser.test.mjs
node --test tests/experiments/nativeVendorAdapters.test.mjs \
  tests/experiments/mossMiniMaxAdapters.test.mjs \
  tests/experiments/providerAudio.test.mjs tests/experiments/pcmGuard.test.mjs \
  tests/experiments/duplexSession.test.mjs
# Pinned actual Qwen SDK independent replay: see VOICE_GCP_EXPERIMENT.md.
```

真实入口 `/?mode=manual&char=langcore`，Chrome muted，同一个 AudioContext/AgentDriver 切换七个 profile。6种直接注入 wire 事件（OpenAI Live、Realtime、Qwen Live、Gateway、MOSS、MiniMax），Gemini 使用实际 loopback WebSocket fake server。合成200ms媒体；MOSS 9600帧/48k，其他4800帧/24k。每 profile 有正 RMS 和 real AgentDriver mouth 值，随明确退休同步 queue=0，再观察 digital RMS/mouth=0 方切下一 profile。七次硬停从数字时钟 .0587s、.1547s、.2507s、.3520s、.4533s、.5547s、.6507s 开始，静音观察在各自下一采样窗口约43–53ms 后。以上时间不是物理设备延迟；所有音频可听性、真实语义及服务端时钟仍未验证。

负例：未知 profile；将 Realtime 或 MiniMax cascade 要求成 native-duplex；MiniMax 未验证编码；Gemini 外部地址（在建 socket 前拒绝）。旧 Realtime response-capable adapter 在 MOSS 已选中后收到新响应及媒体也不能 begin/append 已退休播放器；OpenAI 旧连接后续 task proposal 被宿主门控，已接受的独立读取真实临时文本任务继续并完成。Gemini 单 fake WS 收到唯一 interaction.cancel、关 socket，未重连。通过旧方案固定 SHA-256 的七个 GCP SDK 公开文件从临时目录重新打包，独立回放 1/1（2.56s用例，2.99s总时长），全部校验匹配、临时文件已清理；共享解码与显式 rate guard 后 hard cut 后6个源清零，.112秒数字静音，fake receipt 序列不变。这验证的都是本地集成路径，不是远端兼容性证明。原生率专门浏览器试验和各协议单元契约见前述记录。

下一阶段应在明确授权、成本、隐私约束下选择一个真实模型短会话（合成/知情同意语音），只对有文档依据的功能逐项启用。真实开放麦 AEC、中文语义辨认、自然打断体验、音频抖动/背压、设备交接和 provider receipt 均需独立验收；当前 registry 未把能力表当作生产承诺。

## 独立整体验证（2026-12-26）

集成复验后，再由不同执行过程独立运行 TypeScript `tsc --noEmit --incremental false`、上述 23 个 Node 合同和 8 个浏览器用例；均通过，无跳过（浏览器共约 15.99 秒）。原始 sandbox 阻止回环端口监听，明确授权的本地 loopback/无头浏览器模式重跑成功，未改变主机配置或对外暴露服务。七个 profile 逐一在同一 AudioContext 正数 RMS/口型后清零；MOSS 输出保持真实 48 kHz，其他 fixture 24 kHz。数字观察在切除节点以后约 48–53ms，非实际声学延迟。真实 SDK 单独复验见上文。此处不使用真实账户、密钥、模型、录音或付费额度。原始用户技术意图与所有阶段的入口见 [VOICE_VISION.md](VOICE_VISION.md)。
