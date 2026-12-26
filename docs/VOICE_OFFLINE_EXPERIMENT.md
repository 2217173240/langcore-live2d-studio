# 全双工语音 Agent · 本地离线基线（dev 实验）

**结论：现有整段音频 Agent Driver 足以验证「任务与声音是独立的控制通道」，不足以证明持续全双工语音成立。** 本轮不修改 Studio/Pet 默认入口、玩家渲染器、桌宠 IPC、线上 CI、模型或计费接口，不下载模型，不采集麦克风，不发送用户数据。

## 最小接线 / 为什么不另造播放器

```text
语义事件（本轮手工注入） ──> 试验会话控制器
                                ├─ Speech permit / generation
                                │  └─ 已有 HTTP /api/agent/{perform,interrupt}
                                │       └─ AgentDriverCore → primary WS owner
                                │           └─ 实际 Studio 或 Pet 的 AgentDriverEngine
                                │               └─ HTMLAudioElement / WebAudio RMS / 口型
                                └─ Read-only task revision + AbortSignal
                                   └─ 本地任务 → 仅当前 revision 的有效终态
```

[scripts/experiments/duplex-session.mjs](../scripts/experiments/duplex-session.mjs) 是明确隔离的实验入口，不是新的运行时层。它只向回环地址发送一段本地 base64 WAV（每个 generation 最多一次，不把每个音频 delta 变成一次整段演出），复用现有 primary 路由与 interruption。语义指令由调用者确定，未实现 VAD、转写、语义判断或模型协议。

- `beginSpeech` 发放新 generation；`publishSpeech(generation, …)` 仅消费一次、废弃旧回调。待发送请求在真正发出前再次核对 generation；已经发出的 HTTP 请求与随后 interrupt 按顺序 dispatch。发送状态不明时不继续发新声音，需确认停止后重建实验会话。
- `cutSpeech` 只使旧声音失效，并发出 stop；不取消后台任务。`disableVoice` 还阻止新语音 token，后台任务可以完成；`enableVoice` 不复活旧 token。
- `startTask` / `reviseTask` / `cancelTask` 使用独立 revision 与 AbortSignal；改口合并修改字段，旧任务即使忽略 abort 且晚结束也不收录为成功。仅适用于只读、可重跑任务，不能把已提交副作用当作撤销。测试记录真实本地文件读回，未赋予模型任意文件/命令权限。
- `close` 是整个实验的 teardown（退休任务、停止输出），不同于只关语音。不自动把 task 完成播报为音频；上层需要按当前语义决策选择结果何时及如何呈现。
- `speech-dispatched` / `stop-dispatched` 是 HTTP dispatch 收据，不意味着已听到声音/已经静音。现有桥 `status.lastEvent` 不是可靠的每播放 generation 回执日志。真正交接要有持有者确认停声、过期 generation 丢弃、再开放新持有者；不能凭 `activeRequestId=null` 判定旧音频已停。本实验在真实浏览器中显式等待旧持有者的 media paused 再开始新持有者，不能声称 HTTP 协议已经具备跨连接原子所有权交接。实验独占空的本地测试桥，primary interrupt 可能取消其他 primary 任务，不能直接对正在使用的 Studio 实例运行。

## 如何复现（不进入默认 test / test:browser）

从独立 `live2d-voice-dev` worktree 执行。依赖应与该分支 lockfile 一致，可使用同版本已安装依赖；本次临时链接了邻近原仓库的 node_modules，测试 helper 使用新临时 Vite cache，未安装或改写其依赖。完成后移除临时链接而非邻近目录。默认包脚本的两个测试 glob 均不包含 `tests/experiments`，不扩大常规 CI。

```sh
node --test tests/experiments/duplexSession.test.mjs
# Chrome 可执行文件由现有 tests/helpers/browser.mjs 查找或 CHROME_PATH 指定
REQUIRE_BROWSER_TESTS=1 BROWSER_TEST_PORT=5198 node --test tests/experiments/duplexBrowser.test.mjs
```

第二条需要本机回环端口、临时无头 Chrome，不需要凭证、外网、物理音箱和麦克风；测试框架拒绝外部请求及摄像头/麦克风权限，audio muted。若 5198 已被占用，请改用空闲本机端口。

## 实测证据

2026-12-26，Mac arm64，Node 24.15.0，现有 Vite/Playwright helper + Chrome。最终独立路径契约测试 **5/5**，浏览器整合场景 **1/1**（实际 Studio/Pet Web 用户入口、原 Agent Driver、真实解码的合成 PCM/WAV）。浏览器观察包装仅调用原 HTMLMediaElement.play/pause 和原 AgentDriverEngine.sample，记录真实媒体位置与 driver 输出，不替换实现、不伪造收据。

| 试验 | 观察及分母 |
|---|---|
| 音频已经播放时读本地临时文件并完成 | 1 次日记读取在媒体播放且未暂停时返回有效结果；未使用固定睡眠来代替实际读。 |
| 关闭语音而保留工作 | 1 次：Studio AgentDriver.sample 口型从 0.885 到 0.049；真实 media paused；旧 generation 不可发布，任务不 abort 且结果返回。可显式重开语音。 |
| 改口 + 持有者切换 | 1 次：Studio 实际媒体播放到约 0.607 s；已有 Pet 接管 primary，cut 后 Studio 两段音频均 paused，旧嘴型回落到 0.055，再由 Pet 播放，嘴型 0.978。原只读任务晚返回未被收录；修改 name 后保留 format。 |
| 停任务不断声 | 1 次：任务实际读取后进入可取消等待，收到 abort、无有效终态，Pet 音频仍未 paused。 |
| 关闭整个实验 | Pet 媒体从约 0.265 s 停止，嘴型 0.055。共实际启动 5 个只读任务、接纳 3 个确定结果（1 个持续说话时完成、1 个关语音后完成、1 个新修订完成）；1 个旧修订晚返回丢弃、1 个合作式取消未接纳。 |
| 命令乱序/重复、能力边界 | 5 个契约测试：在前一 HTTP 请求未完成时保留 dispatch 顺序、废弃排队旧音频、拒绝重复 token；未知播放状态 fail-closed；任务 revision 独立；仅 loopback；disable 幂等与重新 enable 不复活过期 generation。 |

本次实际观测到从发出关闭语音指令到自动化轮询确认 media paused 约 9.5 ms。这是静音的本机浏览器控制观测单样本，**不能作为音箱、尾部缓冲或用户感知停止延迟**，也不是首包/首个可听音频延迟。嘴型采集点是原 driver 写入（物理与后续参数仲裁之前），不等于逐帧嘴唇像素或插件/TTS/麦克风同时开启条件的正确性。

## 接真正的 GPT-Live / 其它双工模型前仍需的验收

1. **PCM 流与停止回执。** 批量 clip 只是基线，不能当连续低延迟流。应建立单一实时输出租约（按 response generation 丢弃迟到 frame），用实际播放/排空/切断回执驱动 mouth envelope，不能每个短 chunk 走 perform。物理停声、旧缓冲消耗、异常重连、owner 确认的协议还未实现；现有非语音动作排队与实时语音相互不打断的仲裁也未实现。
2. **听者通道。** 麦克风/AEC、同时说话听取、短附和与真打断、旁人/背景误触、中文和上下文、设备切换均未测试。必须分开评价输入听懂、决定停声和真实输出停声。默认 Studio TTS 会在 AgentDriver 后再次写嘴型；Pet 中 AgentDriver 在远程 mouth frame 后写入，实时 lane 要明确最终 mouth writer/优先级，不能暗中改默认策略。
3. **任务安全。** 当前用只读临时文件完成实际任务，不是外部副作用或真实 Coding Agent；有副作用的命令需要权限范围、idempotency key、commit fence、已提交状态和日志，取消不能撤回 已执行操作。模型 delegation 生成的 task 意图不能直接被授予工具权限。
4. **收益判断。** 比较本基线的分段语音（已验证独立 revision + interruption）与未来真实 native duplex，复用 docs/VOICE_EVALUATION.md 的重叠语音、改口、实际 playback、任务终态四组方法，分开报告失败分母；不以本次 5+1 tests 证明产品双工已通过。

## 独立复验

同日，在同一隔离工作树、清理后的临时依赖链接与新无头浏览器会话中独立重跑上述两个命令，得到 5/5 + 1/1，无跳过。Studio driver 的口型参数观测为 0.851→0.049；切端后旧 Studio 所有声音 paused，Pet 播放时 0.914，整次实验关闭后 0.052。与首次的行为一致，不要求自然动画数值逐位相等。第二次浏览器整合耗时 3.76 秒，整个测试进程 4.34 秒。该复验证明的是数字媒体和动作接线，不是用户感知延迟或真实声学/模型双工效果。
