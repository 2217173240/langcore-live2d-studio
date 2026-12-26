# 实时语音与角色控制 · 探索交接

起点为 2217/main 的 [827020fa](https://github.com/2217173240/langcore-live2d-studio/commit/827020face813d496c218d5cdb2ab5410244c421)。当前仅有资料核对和代码阅读。尚未接入模型、采集麦克风、执行付费调用或验证端到端延迟。

## 想验证的一段对话

用户开启语音，问角色能否帮忙查一项信息。角色开始查询，用户插话纠正条件，角色停下说话，更新条件并继续工作。结果回来后只报告有效结果。关掉语音后，麦克风和播音都停止，普通 Studio 和桌宠仍可使用。

## 已核实的起点

- [GPT-Live 官方指南](https://developers.openai.com/api/docs/guides/live) 明确支持说话时继续听，并可把工作委派给后台。优先核对其开放范围、中文表现和费用。[客户端委派](https://developers.openai.com/api/docs/guides/live-delegation)可连接现有 Agent。客户端需保存任务进度，并区分停止当前发言和取消后台任务。可与 [Realtime 的打断处理](https://developers.openai.com/api/docs/guides/realtime-conversations)做对照。两套事件协议应分别核对。
- [Agent 驱动](AGENT_DRIVER_GUIDE.md) 已有动作、表情、角色能力和主客户端选择。[服务端](../server/agentDriverCore.ts) 可以在 Studio 与桌宠间指定接收者。现有 [Gemini 示例](../scripts/agent-gemini-live.mjs) 会聚合整轮音频再交付，不能直接证明连续双向对话成立。
- [Agent 播放](../src/engine/agentDriver.ts)、[主舞台](../src/hooks/useMainStageRenderLoop.ts)和[桌宠](../src/PetApp.tsx)都参与口型处理。先查清最终写入者和实际播放进度，再接连续音频，避免逐块调用整段演出接口。

## 建议的第一个实验

先用本地录音回放和可取消的只读任务验证一次打断。只允许一端播音，按实际播出的声音驱动嘴型。分别测“嗯”的附和、纠正条件、明确叫停，以及切换桌宠后旧结果迟到。记录首个可听音频、停止出声、嘴型复位、任务终态和重复执行次数。需要区分任务已收到、正在做和确实做完。不要把播放完成当成任务成功。

## 待读论文

已核读的四篇论文与实验边界保存在[语音对照实验笔记](VOICE_EVALUATION.md)。以下是继续查阅的入口。

- [Moshi](https://arxiv.org/abs/2410.00037)　对照双向音频流建模。
- [Full-Duplex-Bench](https://arxiv.org/abs/2503.04721) 与 [v1.5](https://arxiv.org/abs/2507.23159)　挑选轮次与重叠语音评测场景。
- [Full-Duplex-Bench v3](https://arxiv.org/abs/2604.04847)　关注人类口语中的改口对工具调用的影响。

以上为后续阅读入口，未做模型横评。保留旧的按键、文本与手动控制入口，实验不改变默认行为。

## 后续进展（2026-12-26）

以上保留为探索起点，不再代表当前 dev 状态。在独立 dev 分支已完成四阶段离线验证；历史 81fd58b 曾对照七个 profile。根据最终用户决策，只保留原生全双工：首批四个（GPT-Live、Gemini Duplex、Qwen native、MOSS），随后扩展豆包 Seed-Realtime 与 Haru，共六个具备公开协议 fixture；不再适配 MiniMax cascade、OpenAI Realtime 或 GCP gateway selector。GCP 独立试验与排除理由仍留档。后续从 [需求与探索账本](VOICE_VISION.md) 和 [统一适配与复验](VOICE_PROVIDER_REGISTRY.md) 继续。仍未连接真实语音模型、创建新密钥、采集麦克风或支付 API 费用。
