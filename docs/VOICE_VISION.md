# Live2D 常驻 Agent 与全双工语音：需求、探索日志与决策

**状态：独立 dev 实验分支，非生产功能。2026-12-26。** 本文维护需求、关键决策、可复现实验证据与未验证边界，避免以后换模型、换 Harness 或继续开发时从头解释。用户授权范围为独立 fork/dev 内的离线验证；不是主仓合并、真实 API 调用、长期录音或付费授权。仅记录技术想法与研究证据，不储存个人账户、对话原文、密钥、真实录音或付费信息。

**本地试用**　运行 `pnpm run dev:voice`，点击「试播提示音」即可体验口型、打断和可独立取消的角色资源检查。详见[离线实验室](VOICE_LAB.md)。

## 1. 初始想法与演进

- 起点：原项目已支持 Agent 操控皮套和桌宠。探索让虚拟形象像实时互动主播一样，既能被 AI 控制表情、口型和动作，又能在人说话时听取补充、回应、停顿、被打断，同时后台 Agent 正常执行任务。不要把它降级成简单的「录音结束 → ASR → LLM → TTS → 播放」流水线，原生全双工是待验证的能力而不是预先宣布的成果。
- 初始实践要求：广泛深入调查相关论文、公开 API 文档、现有最佳实践，比较后在独立 dev 分支实验；保留既有有效工程原则和真正验收证据，但不让既有实现限制设计。优先复用现有 Live2D 引擎与 AgentDriver，避免为单个语音服务重做整个 renderer 或架构。
- 12-26 第一轮：按具体证据从任务生命周期/播放器隔离，扩展到连续 PCM 播放、真实公共 Gateway SDK 的离线 fake-server 协议实验。始终用独立实验、可控输入以及真实 Studio 浏览器验证。
- 后续确认：实验现金预算为零，免费额度优先。因为未授权新建密钥或连接真实模型，目前只做离线适配；不使用用户真实语音、硬件麦克风、生产上下文或第三方付费调用。
- 12-26 晚再次明确：把技术想法和相关探索记录沉淀在 dev，设计松耦合的通用适配层，按当前各家实际 API 格式和能力适配 OpenAI、Gemini、MiniMax、千问、MOSS（模思智能的全双工语音，不是 Moonshot/Kimi）。不以统一接口强行把不同模型、协议和语义变成同一种机制。
- 12-26 晚进一步收敛：**只适配原生全双工，不做工程级联模拟或 turn-based 替代。** 首批四个活跃 profile 是 OpenAI GPT-Live、Gemini Duplex、Qwen native Live、MOSS native Live。MiniMax cascade 与 OpenAI Realtime 实验代码从活跃分支删除，保留 [81fd58b](https://github.com/2217173240/langcore-live2d-studio/commit/81fd58be) 和文字证据；Qwen GCP 作为 Phase 3 历史基础设施研究单独保留，不加入原生 selector。随后明确继续探索四家之外的其他原生全双工模型；名单按公开证据与可验收接线扩充，不做固定厂商白名单，也不添加未经核验的空适配。扩展探索验证 [豆包 Seed-Realtime](VOICE_DOUBAO_NATIVE_EXPERIMENT.md) 原生 JSON WS 和 [Haru](VOICE_NATIVE_OPEN_MODELS.md) 本地 MLX 原生 Unix socket 帧可适配同一 renderer，当前六个 profile（仍仅离线、未连接供应商或本地模型）。

## 2. 架构不变量：替换模型而不是切换整套应用

1. Agent 的任务、语音会话与渲染器生命周期是不同实体。停止说话不默认停止后台任务，取消任务也不等于关闭音频；旧会话晚到的音频、结果、撤销请求不得影响新会话。
2. 服务端“生成结束”“静音”“正在听”“收到中断”等事件不是用户实际听到了什么。持续声流与响应回合协议不同；只有文档明确的停止事件或明确的用户硬停才能按其语义处理。不要把 backchannel（例如“嗯”）一概当硬切。
3. 控制和媒体分别建模。明确本地播放 owner 与 generation，持有 bounded PCM 队列，失去 owner、失配、错误采样或超界时 fail closed；不得用发送队列为空证明物理听到了声音。既有 Studio/Pet WebAudio 和真实帧口型继续使用同一 seam。
4. 公共合同只统一可证明的下游事实：有效的 PCM、实际播放开始/停止/排空的**数字**观察、任务事件投影、显式能力描述。供应商负责具体 wire codec、session setup、采样率/身份及取消语义；不能人为合成不存在的远端响应 ID、假造协议回执或暗中切到另一个付费模型。
5. 服务端凭证与浏览器渲染隔离；未授权不创建 key、不把 key 放进前端、文件、日志、Git 或共享测试。生产环境必须额外审查处理真实用户语音的告知、同意、地域、隐私、计费、资源生命周期与 AEC。
6. Native full duplex、turn-based realtime、cascade（ASR + text/tools + TTS）不可混同。活跃选择器只接受有明确原生全双工接口的厂商；turn-based、cascade 与未证明后端原生能力的 Gateway 不作为候选或 fallback。独立基础设施实验保持历史价值。

## 3. 实验账本与证据链

| 里程碑 | 证据 | 对后续的含义 |
|---|---|---|
| 起始设计 | [VOICE_EXPERIMENT.md](VOICE_EXPERIMENT.md)、[VOICE_EVALUATION.md](VOICE_EVALUATION.md)、[VOICE_ARCHITECTURE_OPTIONS.md](VOICE_ARCHITECTURE_OPTIONS.md) | 用户想法、语音/任务状态、可复现的评估条件与模型/论文比较。 |
| Phase 1：任务和媒体/owner 隔离 | [VOICE_OFFLINE_EXPERIMENT.md](VOICE_OFFLINE_EXPERIMENT.md) | 真实 Studio/Pet、AgentDriver、预制音频和文件任务；5 合同 + 浏览器验证，不是实时模型。 |
| Phase 2：连续 PCM | [VOICE_PCM_EXPERIMENT.md](VOICE_PCM_EXPERIMENT.md) | 24 kHz 音频流、WebAudio 真实节点、数字 RMS/口型、硬切和 generation gate；done 与排空不同。 |
| Phase 3：公共 Gateway SDK | [VOICE_GCP_EXPERIMENT.md](VOICE_GCP_EXPERIMENT.md) | 实际 pinned SDK 对本地 fake Gateway 的握手/租约/语音控制；未向真实服务发送任何数字-only receipt。 |
| Phase 4：多 provider 离线适配 | [VOICE_GEMINI_EXPERIMENT.md](VOICE_GEMINI_EXPERIMENT.md)、[VOICE_OPENAI_QWEN_FIXTURES.md](VOICE_OPENAI_QWEN_FIXTURES.md)、[VOICE_MOSS_MINIMAX_EXPERIMENT.md](VOICE_MOSS_MINIMAX_EXPERIMENT.md)、[VOICE_PROVIDER_REGISTRY.md](VOICE_PROVIDER_REGISTRY.md) | 先证明 Gemini 连续声流不能被 GCP/Realtime turn 假设污染，共享最小播放/PCM seam，曾明确7个 profile 的能力差异、原生 24k/48k 播放和同一 Studio 上的切换验证（81fd58b 历史快照）；随后收敛四个原生 profile，移除级联/turn-based codec 并复验（aae627d2）；继续扩展两类有明确文档/代码证据的 native 模型，当前六个原生 profile。 |

测试代码始终 opt-in，运行真实 Studio/Pet browser 时明确 digital-only；协议模拟、原生 SDK、真实远端服务、真机声学四层证据不得混说。提交前保持默认 CI 未被改变、测试不要求联网或供应商密钥、无主分支/上游写入。

## 4. 后续统一验收计划

- Adapter contract tests：真实厂商公开 wire schema 的固定 fixture，测试 setup / 中断与静音 / 正常结束 / 过旧或乱序 / 错误采样率 / 错误 payload / 队列边界；报告 native/unsupported capability，不断言没有官方保证的语义。
- 渲染集成：真实 Studio 和 Pet，24k/48k native output、时长对齐、口型真实 downstream 数字取样、切断后图节点排空。跨厂商用同一 renderer seam，不引入 unrelated refactor。
- 用户后续授权真实服务后才做同条件的中文+英文合成语音（一段请求、backchannel、明确硬停），保持后台独立任务；比较可听首包延迟、误切率、可听停止、任务进展与晚结果。真实麦克风另授权，先明确 AEC、同意和数据保留。
- 不把离线测试当真实互动能力，不把模型的低层帧时长当端到端延迟。费用与免费额度须在每个实际账户验证，不因价格页面写“免费”就发请求。不再实现仅支持 cascade 或 turn-based 的对照适配，研究文字留档即可。
