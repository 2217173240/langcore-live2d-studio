# 全双工桌宠：架构选型与实验顺序（2026-12-26）

继承 [交接](VOICE_EXPERIMENT.md) 与 [四组对照](VOICE_EVALUATION.md)，不是替换它们。目标是让角色在用户与 AI 交谈时仍能执行任务、接受纠正和展示状态，而非仅将完整 TTS 片段送进播放器。下列是基于公开资料和当前代码边界的设计判断，并非模型或平台实测结论。

## 最重要的发现

**持续存在的角色 ≠ 持续收费的模型会话 ≠ 持续执行的 Agent。** 让 Studio/桌宠继续常驻、后台任务独立进行、语音会话按用户显式操作打开/挂起/关闭。用户说“别说了，继续做”和“别再做了”分别处理音频和工作；不要用全局 `interrupt` 把两者绑死。用户说“改成 B”时，先明确任务修订，不能让 A 的迟到结果覆盖 B。

现有 `server/agentDriverCore.ts`、`src/engine/agentDriver.ts`、Studio 与 PetApp 已有角色能力、演出队列、口型和单一主客户端路由；`/api/agent/perform` 接收有限音频/关键帧片段，现有 Gemini 示例是整轮拼接，不是连续音频接口。保留正常角色/文本/手动工作流，优先复用现有能力，只增加实际缺少的边界。

## 模型与复用路径

| 路径 | 有证据的能力 | 主要缺口/成本 | 决策 |
|---|---|---|---|
| [GPT-Live 1.2](https://developers.openai.com/api/docs/models/gpt-live-1.2) | 原生边听边说，语音/视频输入；Responses 或 client delegation；中文预置语音可用但质量未测 | Active $0.05/min；视频 $0.07/min；WebRTC standby $0.02/min；后台另计。Client delegation 事件只有元信息，任务须基于上下文与 transcript 构造。 | 第一商业模型候选；确认 API 余额与权限后进行短时语音实验。 |
| [Qwen Audio 3.1 Live](https://help.aliyun.com/zh/model-studio/qwen-audio-3-1-live) | 双工会话、客户端/托管后台任务、中文语音。配套开源 Gateway 可复用，见下。 | 北京 ¥0.003330/s（约 ¥11.99/h），新加坡 ¥0.005177/s，连接静默也计费；[定价页](https://help.aliyun.com/zh/model-studio/model-pricing)列符合条件的新用户试用（北京 36,000 秒/10 小时），账户和到期日必须核实。 | 具合格免费额度时优先作为中文模型对照。 |
| [Gemini Live Duplex 1](https://aistudio.google.com/docs/models/gemini-live-duplex-1) | 原生双工、异步工具、免费/付费层，Live Interactions（不是旧 BidiGenerateContent）。WebSocket 持续送 PCM，WebRTC 更简便。 | 英语优化、无跨 session 续接；付费 $0.09/min，后台 thinking 另计。官方不允许 always-on。免费层数据条件须核对。 | 可用公开合成对话作为短时对照，不用私有工作数据。 |
| [AmphionLive](https://github.com/AmphionTeam/AmphionLive) / [论文](https://arxiv.org/html/2612.13684) | Apache-2.0 harness、开源模型和数据，真实既有 ACP/Coding Agent 接入路径；Mac MLX 路线。 | 论文是研究结果，非桌宠 SLA；中文/旁人声音、取消边界仍有缺口。需实际内存峰值、功耗、RTF、音频 I/O 兼容。 | 本机低成本候选；先小权重和资源预算，不能把权重体积当作峰值内存。 |
| [Moshi](https://arxiv.org/abs/2410.00037)、[MiniCPM-o](https://github.com/OpenBMB/MiniCPM-o) | 可作为全双工建模、连续多模态对照。 | Moshi 英语为主，工具能力/硬件预算待证；MiniCPM-o 5.5 公开权重与价格未核实。 | 先不接入，不因发布声明扩张范围。 |

计费示例：GPT-Live 15 分钟 active=$0.75（不含后端），每天 active 8 小时=$24，全天 active=$72；即使全天 standby 理论也达到 $28.80。静音不等于停止计费。采用显式会话开关、会话时长预算和退出后断开连接，而非将计费藏在桌宠存在状态中。[官方成本文档](https://developers.openai.com/api/docs/guides/voice-latency-cost)。ChatGPT 订阅不能默认作为 API 额度，赠额须在 API 组织确认。[官方权益说明](https://help.openai.com/en/articles/20001626-api-credits-benefit-for-eligible-chatgpt-subscriptions)。

### 不重造 Agent 网关

优先研究 [Qwen-Audio-Agent](https://github.com/QwenAudio/qwen-audio-agent) 的可替换 Gateway Client Protocol；Apache-2.0 的[数字人示例](https://github.com/QwenAudio/qwen-audio-agent/blob/main/examples/digital-human/README.md)已将语音/工具/后台工作和头像渲染分开，并提供媒体回执、模拟头像与各供应商适配器。它比自己重造完整会话、任务、权限、路由和 transcript 子系统更有价值。验证 [GCP](https://raw.githubusercontent.com/QwenAudio/qwen-audio-agent/main/docs/gateway-protocol.md) 与[渲染契约](https://raw.githubusercontent.com/QwenAudio/qwen-audio-agent/main/examples/digital-human/docs/provider-contract.zh.md)，先以本机独立 sidecar + Studio adapter 形式试验，不加入默认依赖，不引入第二套桌面 UI，不自动给屏幕/辅助功能权限。先用 GCP 7.0 的 `session.hello`/`session.ready` 协商能力与租约；媒体不参与重连历史回放，实际完成与投递分开核对。确认当前版本的 GPT-Live 1.2 兼容性后再选择直接连接或网关；不能因为网关支持某版本的 GPT-Live 就推断全部型号支持。

[AmphionLive harness](https://arxiv.org/html/2612.13684) 更适合作为同一架构的本机 voice-provider 备选。论文报告的 80ms 是模型的交互决策粒度，不是用户可闻停声时延；其 9B 测试平均停声约 0.99s。用户真实停顿、旁人讲话等仍可能引发误反应。无需训练新模型。若小模型质量无法达到预设标准，不为省 API 成本盲目选更差方案。

## 接线契约（设计候选，不是已实现协议）

```
用户显式开启语音 -> 语音 Provider / Gateway -> 音频与言语事件
                                  |
                                  +--> 后台 Agent -----> verified task result
                                       任务 revision / permission / cancellation
                    主客户端租约 -> Studio / Pet PCM sink -> 口型/声音实际消费进度
                                  +--> 现有 Driver 的表情、眼神、动作/工作状态
```

- **可听媒体**：每个 response 有 generation 与顺序号，客户端持有排队/已渲染样本游标。只允许租约持有端播音。收到新会话/中断/更换主端时隔离旧媒体及回调。`endTurn` 只表示不会再发送，不等于扬声器已播完。取消尽可能立即在本地生效。不把已收到 PCM 当成听到了；[Web Audio](https://www.w3.org/TR/2021/REC-webaudio-20210617/) `getOutputTimestamp` 可帮助将处理时间映射到播放设备时间（数字验证不是实体声学证明）。口型用当前实际播放音频，聆听/无声/断流时收口，情绪、注视、工作状态等独立。
- **真实任务**：任务 ID、revision、授权范围和幂等键归于运行方。后台只读探索可尝试；有副作用的操作须验证最终输入、取得所需权限并在提交前再次核对 revision。取消后跟踪已在途的工作，到实际完成/取消/失败才记终态。停止说话不取消任务；明确取消不隐式回滚已执行动作。用户纠正时启动新 revision，旧迟到结果不得自动播报或覆盖，新请求可抵达但不会重复写。
- **完成与投递分别确认**：后台完成时用户可能正说话；结果先进入待投递状态，不能打断用户，重连/重复回执不重复执行。已实际播过的部分与生成文本分别记录，若不知是否已播放，不宣称用户已听到。模型自述不证明任务完成。[Qwen-Audio-Agent 技术报告](https://arxiv.org/html/2609.25195) 把这些状态分开；[Voice-Light](https://arxiv.org/html/2609.20995) 演示可逆播放抑制以及按客户端回执保留历史。
- **供应商隔离**：GPT-Live 使用 Live API 独立事件协议，[client delegation](https://developers.openai.com/api/docs/guides/live-delegation) 的 `session.delegation.created` 不是完整文字任务，不能直接执行 transcript delta；去重、授权、revision 在客户端/服务器应用层完成。官方 `fixture.play` 会抑制用户输入，不作为真实全双工重叠测试。不要借用 Realtime API 的取消事件，切换其他 Provider 也不要强行抽象不存在的能力。所有密钥仅可信本机后端，显式关闭麦克风、清播放队列并关闭会话；不暴露公网，不引入后台常开录音、摄像或桌面控制。

## 阶段验收（先证明机制再做效果）

1. **零 API 费用试验（本地整段音频基线已验证）**：复用现有 Driver / 主客户端；预制、确定的非私人 PCM，模拟后台只读任务，测试音频中断但任务继续、任务取消、revision 迟到、重连接管、口型归位。明确区分浏览器实际执行、数字媒体回执、实体音箱验证和纯协议单测。现阶段通过 5 项契约和 1 项真实浏览器场景，详见 [离线实验](VOICE_OFFLINE_EXPERIMENT.md)。若现有能力只支持整段播放，先验证边界并保留最小增量，不为通过测试重写渲染引擎。
2. **有资格且授权后的小样本真语音**：同一模型/语句/设备、同一音频路由条件，采集 6–12 对短场景。用户附和“嗯”、真打断、新任务、纠正（旧 A 不该执行）、任务完成撞上用户讲话、主动停止、旁人声音。同一句“好”使用两个不同会话语境，成对都正确才算通过。对双讲分别观察 false barge-in、语音可懂性、从用户起声到最后可闻旧样本、首个新声音、实际任务终态、重复执行数。按 [原有评测笔记](VOICE_EVALUATION.md) 的分母与反例，记录价格、首响应时延、任务成功率和失败类型。真实输出/麦克风回环需单独授权；不能用 Chrome 模拟证明麦克风声学体验或手机物理效果。
3. **本地模型 / 网关对照**：先单独可运行的最小 GCP/Provider adapter，用同一合成夹具，与 direct transport 比复杂度和维护成本。增加断网/重连，输入“打开 A……不，B”不得提前执行 A，任务完成时用户正在说话不得抢麦。使用 [Self-Listening](https://arxiv.org/html/2609.05592v1) 的 heard-prefix 思路：预生成至 10 但实际只播至 3 时询问“刚才第几项”，答案应锚定实际播放。禁止因验证困难把所有 Provider 强塞给同一事件；不做无收益的多供应商首发。

**产品化门槛**：不要先追求无限长会话或卖点截图。先证明开关、成本与权限可解释，一次任务只有一个可信终态，用户将语音关掉不影响普通 Studio 和后台合法工作。能从声学/实时模型切到更强的模型而不重写角色、状态和任务层，才有可持续性。

## 本轮实验进度索引

- [第一阶段：整段音频与后台任务](VOICE_OFFLINE_EXPERIMENT.md)；真实 Studio/Pet 浏览器和确定性只读任务。
- [第二阶段：增量 PCM 与本地硬停](VOICE_PCM_EXPERIMENT.md)；已验证数字媒体队列、口型和独立任务，不是声学测量。
- [第三阶段：官方 SDK 与 fake Gateway](VOICE_GCP_EXPERIMENT.md)；固定 Qwen 公开 SDK 实际握手、媒体事件、租约和数字回执，未接真实模型。后续需要明确模型授权/预算、输入传输与物理验收。
