# 连续 PCM 与本地硬停 · dev 第二阶段（2026-12-26）

## 证据先于架构

在 [Qwen-Audio-Agent 固定提交 399fda9 的客户端契约](https://raw.githubusercontent.com/QwenAudio/qwen-audio-agent/399fda964338fa8fa3a683a3330bda230a79efca/docs/contract.md) 中，公开 SDK 事件 `audio.delta` / `audio.done` / `playback.clear` 与任务、响应状态分开，输出块附采样率。GCP 7.0 线上协议将媒体命名为 `response.output_audio.delta` / `.done`，另有 playback receipt（[规范 §5.1、§5.6](https://raw.githubusercontent.com/QwenAudio/qwen-audio-agent/399fda964338fa8fa3a683a3330bda230a79efca/docs/gateway-protocol.md)）。[数字人 renderer 扩展契约](https://raw.githubusercontent.com/QwenAudio/qwen-audio-agent/399fda964338fa8fa3a683a3330bda230a79efca/examples/digital-human/docs/provider-contract.zh.md) 把输出开始、输入封口、真实媒体排空和取消分别建模，参考实现输入 PCM16LE / 24 kHz / mono。

**关键反例**：[runtime 源码 L136–148](https://github.com/QwenAudio/qwen-audio-agent/blob/399fda964338fa8fa3a683a3330bda230a79efca/server/src/voice/realtime-input-runtime.mjs#L136-L148) 在 provider 声明 `interruptionPlaysOut` 时有意不发播放清除。这不是缺失模型停止能力的充分证据，而是该实现的播放策略；不能把 provider interrupt/voice listening 当作用户显式要求停止本地声音已生效的证明。宿主要把真打断策略、主动硬停、后台任务取消分别处理。

本轮并未安装/调用 Qwen SDK 或模型；仅据这些公开契约设计本地可替换 seam，不复制上游代码或添加网关依赖。

## 最窄接线

- [实验播放器](../scripts/experiments/pcm-playout.mjs) 接收显式 generation、严格顺序号、24 kHz mono 的 `Int16Array`。每块使用现有 WebAudio 设备时钟安排 `AudioBufferSourceNode.start()`；输入按已排程结束位置连续追加而非拼满整轮，不使用 `/api/agent/perform` 逐块播放。每生产 generation 有独立 gain gate 与 analyser（不继承前一 generation 分析历史），并经过实际下游 AudioContext analyser → destination。最大排程前视 1.5 s、96 个源节点、单块最多 250 ms；拒绝超额并保留 sequence，调用者需自行背压，不能默默丢失音频。断粮时记录 gap，不为未收到样本伪造连续播放。
- [AgentDriverEngine](../src/engine/agentDriver.ts) 增加仅 Vite DEV 可显式调用的 `attachDevPcmSource`：重用现有 AgentDriver 的 AudioContext，原 Studio/Pet 的真实 `sample()` 帧进入相同的 RMS/口型包络表达和现有末端仲裁（不另造渲染器）。默认没有 source，不创建额外音频图、不添加 WebSocket 或 DOM listener、不改现有 clip 路径；DEV 记录已有 welcome / role:primary 回执。既有有限 clip 命令、interrupt、pause、连接丢失、dispose 会清理实验流。App 未增加 UI 或默认挂载，Node 非 DEV 测试证实不能创建该 source。
- 所有权从原 AgentDriver bridge 的 primary WS 事件来；旧端收到 role:primary=false 立即 cancel。用户硬停先同步切断本地 gain/源节点和旧 generation，之后才应处理远端协议。测试编排**明确等待 former owner 下游 RMS、mouth、队列均停止**才启动新 owner；现有 WS role 事件没有分布式原子交接 receipt，不能声称任意两个客户端自动做到跨连接零重叠。未来需全局 session/leaseGeneration/response ID 映射与可靠回执。
- `end(generation)` 只封输入；仍有节点就仍播放；`onended` 与无其他待播源共同判断数字排空。硬停会使 generation 失效，迟到块/重复/乱序/旧 generation 的 end 均不会复活；下一真实 AgentDriver 帧复位流口型。旧 owner 被取消后仍会拒绝新/旧 generation，即使模型或连接延迟。
- 后台复用第一阶段 [createDuplexSession](../scripts/experiments/duplex-session.mjs) 的 read-only revision/AbortSignal；显式本地 cut 只进入音频 lane，实证只读任务仍完成，显式 cancel 只退休任务。未增加第二种任务协议。

## 真实浏览器实验（不是模型 mock 的绿色回执）

Mac mini arm64，Node 24.15.0，现有 Vite/Playwright 无头 Chrome、静音输出、无麦克风与外部网络。实际打开 `/?mode=manual&char=langcore` 和 `/?mode=pet&character=langcore`；观察代码包装原 driver.sample 捕获真实实例/输出，不替换原方法或伪造时间。开发者显式 attach 后，从测试逐块送预制单音 PCM；观察真实 AudioContext.currentTime、post-gate RMS 与同一实际渲染器 AgentDriver mouth（物理、TTS、插件最终仲裁之前）。

最终独立运行 1/1 浏览器用例，4.64 s 场景 / 5.19 s 总时长。以下时间均为各自 AudioContext 的秒计时（两页面的时钟不能直接相减）。

| 步骤 | 观测（单次合成 PCM，非真实对话） |
|---|---|
| 增量响应，尚未 done | 7 × 160 ms；第 2 块到达时 context clock 0.160 s，尚未封口/尚未输入剩余 5 块，RMS 0.303、mouth 0.334，真实图已经播放。相邻块排程首尾吻合，时钟 0.341 / 0.512 / 0.656 s 三次跨块观测 RMS 0.304 / 0.303 / 0.304，无观测到的调度 gap。仅此证明增量排程和持续数字信号，不能保证任意网络抖动或毫秒级每个样本无缝。 |
| input done ≠ drained | clock 0.6613 s，响应封口但 4 个音频源仍待播放，计划结束 1.235 s。 |
| 主动 hard cut | 0.6613 s 切断旧 gain 和 4 源；0.7093 s 的下游 analyser RMS=0、queue=0、mouth=0（相差 48 ms 的数字观察；包含 analyser 历史窗口、帧与测试轮询）。此后旧块、旧 done、旧 begin 均拒绝，超过原缓冲截止至 1.3227 s 仍静音；实际文件读取产生的后台任务没有 abort，合法结果被接纳。 |
| burst 有界 / 主端交接 | Studio generation 2 过大 burst 被限流；原端仍有播放时 Pet 获原 bridge primary；Studio 在 1.824 s 收到角色变化后 cut 7 节点，1.904 s 观测 RMS/queue/mouth=0，former owner 拒旧块、新 generation；**等待真实旧端归零后**才启动 Pet generation 3。Pet context 0.1707 s 时 RMS 0.271、mouth 0.757，Studio 仍静音。 |
| 显式 stop task + 自然 drain | Pet 6 × 160 ms；实际读取本地文件后独立 task cancel（retired、结果不接纳），音频 generation 3 仍活跃。clock 0.1813 s 输入封口时还 6 源，预计结束 1.0963 s；最后的 ended 回调形成 drain 终态 1.0987 s，1.1467 s 观察 RMS 和 mouth 均 0。任务共 2 个：1 个跨语音 cut 成功、1 个显式取消。 |

**从旧整段基线到这一步的差别：** 第一阶段 WAV 必须完整得到后，经原 clip API 返回 dispatch，renderer 通过真实 HTMLMediaElement 播放/暂停确认；本轮 source 在响应未结束时已有连续 WebAudio 排程与口型，不依赖 HTTP 逐块往返。此前口型 cut 走普通 clip blend-out，轮询 media paused 后逐渐恢复；本次硬停明确归零新流嘴型。旧整段回归仍通过（单样本 media-paused 轮询确认约 18.5 ms，mouth 0.050 后继续正常复位）。两种测量观测量不同，不能用 18.5 与 48 ms 直接排序人耳停声延迟。

## 复现、隔离与下一门槛

```sh
# 独立 dev 工作树使用对应 lockfile 依赖；本次仅临时链接邻近已安装依赖
./node_modules/.bin/tsc --noEmit --incremental false
node --test tests/experiments/pcmGuard.test.mjs tests/experiments/duplexSession.test.mjs
# 两个浏览器测试应分别运行或在路径前设置 --test-concurrency=1，避免共享端口
REQUIRE_BROWSER_TESTS=1 BROWSER_TEST_PORT=5199 node --test tests/experiments/pcmBrowser.test.mjs
REQUIRE_BROWSER_TESTS=1 BROWSER_TEST_PORT=5198 node --test tests/experiments/duplexBrowser.test.mjs
node --test --test-name-pattern='AgentDriverEngine prevents|interrupt during startClip|audio element error|a clip ends with audio' tests/agentDriver.test.mjs
```

本机 TypeScript 检查通过；PCM 非 DEV 守卫 1/1、旧编排契约 5/5、两种真实 browser 各 1/1，相关既有 AgentDriver 测试 4/4。曾遇临时端口并发冲突，分端口复测后通过；不会把失败的合并运行写成绿色。新增测试位于 `tests/experiments/`，默认 test glob / CI 不包含；无新依赖、模型下载、API 调用、用户录音、推送和部署。

这还不是全双工产品：没有真输入/模型服务、语义 backchannel、AEC、真实扬声器排空确认、手机/Electron 设备差异、跨重连 PCM 序列恢复、供应商采样率转换或可靠的 heard-prefix/receipt 协议。也尚未测试普通 Studio TTS / 麦克风 / plugin 和流同时开启的最终嘴型仲裁；已有有限 clip 会抢占实验声道，不是在持续说话时独立演出复杂动作。保持无麦克风/默认离线边界，下一步需在限权授权且小预算条件下接 SDK 事件适配（明确采样率和 response/lease ID、背压、local hard cut 与模型 soft interrupt 区别），先测重叠语音和真设备，不应把这次浏览器的 48 ms 数字观测包装为人耳延迟。

## 独立复验

同日重新创建临时依赖链接及新无头浏览器，先运行 TypeScript noEmit，再运行 6 项契约/非 DEV 守卫与 1 项 PCM 浏览器用例，全部通过且无跳过。第二次 7 块流在第 2 块、未封口时 RMS=0.291、mouth=0.255；跨块三点 RMS=0.304/0.301/0.304；0.704 s 输入封口仍有 4 源，本地硬停切断它们，0.752 s 观察 RMS/queue/mouth=0，越过原排程 1.267 s 到 1.349 s 仍归零。接管后旧端无媒体，新端有实际数字输出；自然排空后 RMS/mouth 均为零。用例耗时 5.02 s，总 5.53 s。行为重现不等于用户耳边延迟、任何真实模型输出或物理 AEC 验收。
