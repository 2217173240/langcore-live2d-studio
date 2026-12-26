# 第四阶段：Gemini Duplex 1 + 通用媒体边界（离线实验）

2026-12-26，目标是复用 Studio/Pet 原 AgentDriver 的 DEV PCM 接线，不绑定厂商，不通过真 API 试错。当前只进行 **离线适配，零外部推理费用**；不接麦克风、摄像头、账号密钥或真实任务工具，不提交用户数据。保留 dev 的探索记录，不进入 main 或默认 CI。

## 已核实协议和不同点

- [Gemini Live Duplex 1 model card / API surface](https://aistudio.google.com/docs/models/gemini-live-duplex-1)：原生全双工模型使用 Live Interactions v1beta，而非旧 BidiGenerateContent； 16 kHz PCM 输入、24 kHz PCM 输出，异步工具，必须 store=false，不能持续后台监听；另有 WebRTC。
- [Live Interactions wire events](https://aistudio.google.com/docs/live-api/live-interactions#wire-events)：WebSocket 可以直接 `interaction.create`，收到 `interaction.created` 后发 `input.audio.append`；媒体 `output.audio.start/append/stop`，与流相关的 mime_type、stream_id、base64 data；终结会话 `interaction.complete` / `interaction.cancel`，分别等待 completed/cancelled。流结束不等于语言轮次结束，服务端状态也不是播放器完成。
- [Duplex WebSocket guide](https://aistudio.google.com/docs/live-api/duplex#websocket-keepalive)：持续发送 100–500 ms 零 PCM 补足静音，浅播放缓冲约 250 ms。Duplex 1 不发 `output.interrupted`，不要根据本地 VAD 自动 hard cut。中文效果需要单测；文档建议真实客户端优先 WebRTC/AEC。连续媒体 stream_id 不能冒充被打断轮次的 response ID；转录和模型自然停声的时序不是可证明的旧 generation 边界。
- [Async tools](https://aistudio.google.com/docs/live-api/duplex#async-tools)：用户打断时工具仍运行，没有服务端工具取消事件，客户端负责权限和过时结果拦截。我们保留第一阶段独立的 task revision 机制，绝不从语音转录或音频停止推导任务取消。

## 通用适配层边界（阶段性，不是厂商兼容承诺）

初期评估 OpenAI、Gemini、MiniMax、MOSS（模思智能，**不是 Moonshot/Kimi**）与千问。最终仅保留 GPT-Live、Gemini Duplex、Qwen native Live、MOSS；MiniMax cascade 与 OpenAI Realtime 已从活跃适配移除；GCP 只作历史独立基础设施。先核验各家协议；文本 OpenAI-compatible、单向 TTS、级联 ASR+LLM+TTS、原生 duplex 是四种不同能力，不能因为端点名相似就声称全双工。

共享 [provider-audio.mjs](../scripts/experiments/provider-audio.mjs) 的编码规格和解码器，以及既有 [PCM playout](../scripts/experiments/pcm-playout.mjs) 接线：

| 层 | 责任 |
|---|---|
| Provider transport | 真实连接/断开/授权策略。当前 Gemini fixture 严格只允许 127.0.0.1 的固定路径，无真实 URL、凭据、重连或工具。GCP 使用公开 SDK。 |
| Provider adapter | 依据**已验证**协议识别 media begin/chunk/end/clear、生命周期、转录、工具请求；保持原 ID 和语义。只有具备可靠边界才创建新本地 generation；连续流的显式 hard-stop 可以 fail closed 结束本会话，不能重新贴标签放出旧内容。 |
| Capability descriptor | 当前两种已验证 fixture 区分 response、stream ID 和明确 clear、自然 yield；不能把媒体标识符自动解释为语义轮次。后续加入厂商时仅在官方证据支持下增加能力，未支持项一律标为未知。 |
| Generic PCM seam | `begin(localGeneration)`, `append(generation, sequence, Int16Array)`, `end(generation)`, `cancel()`, `observe()`。PCM16LE mono；默认24 kHz，显式配置16/24/48 kHz等经核验的 rate；其他格式先明确转换或拒绝，不能按错误速率播放。单 owner、队列限额及实际 WebAudio clock 是本地事实。 |
| Application/task controller | 独立 task ID/revision、权限、取消、迟到结果闸门；明确用户 hard stop、自然插话、任务取消是三类操作。 |

目前仅提取共享编码/能力描述及 renderer 的可选队列限额，没有制造万能事件框架。GCP 仍以其 responseId/lease 承担明确清声与旧数据隔离。Gemini fixture 仅接收一个 loopback session（没有重连）；声明流 ID 明确时验证 stream_id，缺失的 append/stop 只允许落在该单流上下文，不能检测相同连续流内部的旧样本。严格开始事件与单流是本试验的假设，不是声称真实 Gemini 事件顺序已验。显式用户停止先同步本地取消，再发送 interaction.cancel、拒绝所有迟到数据，再等待终端 ACK，最多 400ms 后本地 close，且整体截止不超过 10s（默认5s）。不等待无界服务端停止，也不声称 close 证明远端成功终结。自然语音插话不本地硬切；只测试了注入转录后仍能播放，未验证模型语义。队列超 250ms 直接结束试验，**这是防堆积的 abort，不是已解决服务器 2–3 秒提前生成的真实背压/抖动补偿**。

## 可重复执行

```sh
# 已有项目依赖和 Chrome；只在隔离 worktree 运行
REQUIRE_BROWSER_TESTS=1 BROWSER_TEST_PORT=5199 node --test tests/experiments/geminiDuplexBrowser.test.mjs
node --test tests/experiments/providerAudio.test.mjs tests/experiments/pcmGuard.test.mjs
```

浏览器是真实 Studio 入口 `/?mode=manual&char=langcore`，本地 Vite + muted Chrome；通过现有 DEV seam 挂到实际 AgentDriver 和 WebAudio。fixture 联机只走本地 WebSocket；输入为全零 PCM16LE，输出为合成 240 Hz 单频信号（不是语音），无真实 provider、权限工具、外部音频或麦克风。五个用例每个单独上下文、各一次连接，每次均核对创建、输入帧、终止指令数。

| 5/5 用例 | 复跑数字证据 |
|---|---|
| soft backchannel + hard stop + 独立 task | 同一 socket 注入用户 mhm 转录，随后第3块可播；RMS .300、mouth .732。clock .1493s 硬切 2 个实际源，queue=0；发送 cancel 后故意注入迟到样本并拒绝；.1973s RMS/mouth/queue 全零，ack=cancelled。硬停后既有 task controller 独立完成实际临时文本文件读取，不发送任何 task.cancel。 |
| media stop 与服务端完成不等于本地 drain | .0533s sealed，2源仍排队；.0693s 假服务已 completed、socket closed，但 RMS .250、mouth .190、2源尚在；.2453s 出现真实数字 drain，.2987s RMS/mouth 均为0。 |
| 错采样率 | 16k 输出被拒绝，不以24k播放。 |
| 浅队列上限 | 300ms burst 超出250ms上限，明确 fail closed，queue 清零。 |
| 截止/无 ACK | 600ms 总时限，fixture 不回终态；本地关闭，ack=null，不重试，未冒称远端完成。 |

这是单次数字时钟与 frame 取样，不是物理扬声器、真正可听延迟、GPU 实际 mouth 像素、真实模型插话判别或跨设备语音 E2E。后续要做可撤销权限和只读/异步任务的真实模型验证（仅经授权，明确数据边界与免费政策），对 Gemini 需额外验证具体 wire shape、连续媒体浅缓冲的策略（WebRTC 优先）、真实中文自然停声和工具结果策略。没有用户许可不得启动真实接入。

提取公共解码器后，Gemini 5/5、旧 PCM Studio/Pet 1/1 和 DEV guard 1/1 再通过；额外 2/2 纯契约测试覆盖 signed PCM LE 与既有 GCP rate/response 映射不变。本轮组合回放中 GCP SDK fixture 未执行：先前固定 bundle 临时目录已按约定清理（ENOENT，不是协议断言失败）。第三阶段独立 SDK 复验已记录；提取变更后真实 SDK 回放仍须重新准备固定 bundle。

## 通用原生采样率扩展

共享 `pcmFormat(rate)` 仅支持16/24/48kHz PCM16LE mono；新增 `decodePcm16LeBytes(Uint8Array)`，二进制数据最大24000字节，旧 base64 容量仍一致；适配器需检查自己的规格与 `player.sampleRate` 一致。播放器按**配置原生采样率**创建 AudioBuffer，不将48k帧冒充24k、不自己执行不透明的丢采样。AudioContext 内部必要的硬件 rate 转换由浏览器承担。该能力不是某一厂商真实连接验证。

`REQUIRE_BROWSER_TESTS=1 BROWSER_TEST_PORT=5199 node --test tests/experiments/nativeRateBrowser.test.mjs`：真实 Studio 48k 单声道 9600帧（200ms）段在实际 Web Audio 时钟 .035→.235s 调度；.0533s RMS .200、mouth .082；.240s 真实节点排空，.2827s RMS/mouth/queue均0。旧24k Studio/Pet 与 Gemini 5/5 再通过，合计7/7；共享契约+DEV guard合计4/4。独立厂商模块可声明自己的 mode、标识、自然 yield/明确 clear、任务与回执能力，不必向 Studio 增加厂商分支。
