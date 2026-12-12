# 给 AI 的说明

这个文件夹是 LangCore Live2D Studio 导出的角色包。用户把它交给你，是要你把它变成 VTube Studio 能直接加载的 Live2D 模型。用用户说话的语言回复。

## 包里有什么

| 文件 | 用途 |
|---|---|
| `<角色>.psd` | 分层 PSD，一个部件一层，图层名就是部件 ID |
| `parts.json`、`parameters.json` | 部件表（位置、分组、是否默认隐藏、锚点）和参数表 |
| `expressions/*.exp3.json`、`reference/` | 工作室的表情和对照数据 |
| `gestures/*.motion3.json`、`reference/gestures.json` | 增强角色的 12 个动作、各语言名称、关键帧和持续时间 |
| `get-vts-kit.py` | 下载固定版本的转换工具到 `vts-kit/` |
| `bind-studio.py` | 用已有的 PSD2Live 3.8.2 生成可编辑工程和 VTS 候选模型 |
| `check-vts.mjs` | 使用 Node.js 18+ 读取当前导出包及转换报告，检查缺失输入和表情锁定 |
| `PROMPT.md` | 另一条路线：在 Cubism Editor 里手工绑定时用的提示词 |

转换工具不在包里，它是单独的项目 [langcore-vts-kit](https://github.com/BEIzzI-awa/langcore-vts-kit)（MIT 许可）。

## 怎么做

1. **选择路径**。已有 PSD2Live 3.8.2 时，可用下方的本地绑定流程。原版 vts-kit 自动安装流程仅支持 Windows。两条路径都需要 Python 3.9 或更新。也可以直接用包中的 PSD 和 `PROMPT.md` 在 Cubism Editor 手工绑定。
2. **取转换工具**。告诉用户接下来要从 GitHub 下载转换脚本（约 50 KB，地址写在 `get-vts-kit.py` 里），用户同意后在这个文件夹里运行：

   ```
   python get-vts-kit.py
   ```

   脚本只下载固定的一个版本，会核对 SHA-256。校验不一致或下载失败时把报错原样告诉用户，不要换别的地址，不要跳过校验。
3. **选择转换流程**。原版 Windows 路线请读完 `vts-kit/AGENTS.md`，按说明安装、转换、复查。已有 PSD2Live 时可以改用下方本地流程。
4. **核对本次转换**。安装前，在导出包根目录执行 `node check-vts.mjs vts-build/run-01`。将 run-01 换成本次生成的实际目录。需要核对源包时单独执行 `node check-vts.mjs --source`。手工绑定可传成品模型目录，供检查引用和表情。此时没有工具的 Core 探测数据，返回 2 并保留待验状态。

## 本地绑定

在解压目录中运行 `python3 bind-studio.py "/Applications/PSD2Live.app"`。请提供可信安装路径。已验证的组合为 Apple Silicon 和 [PSD2Live 3.8.2](https://github.com/tsunehimatoi/psd2live/releases/tag/v3.8.2)。脚本调用该程序自带的本机接口与固定版本 vts-kit，不下载依赖，也不安装模型。

每次生成独立的 `studio-build/run-NN/`。保留可编辑工程 `studio.psd2live`、`cmo3/`、转换损失报告和 `binding-report.json`。只有 `model/` 是整理后的 VTS 候选模型。使用 `node check-vts.mjs studio-build/run-01/model` 核对实际文件，另外核对 `tags.json` 中的猜测、`binding-report.json` 的缺项和目标程序的导出损失。请勿把原版工具的 install.py 用于本地流程。

本地流程按 `clipBy` 恢复裁剪，按 `grip.at` 尝试焊接接触点。面部精修针对具有标准眼口结构的增强角色。物理采用目标绑定工具生成的组，原生配置留作调校参考。检查下眼睑、脸颊、舌齿、灯效、相反方向摆臂和待机。测量焊点与原位置的偏差，确认不拉扯肩膀。此流程没有运行官方 Cubism Core 或 VTube Studio。

### 选择追踪预设

默认的 Webcam 配置使用 VTS 内置输入，左右眼分别追踪，关闭随机自动眨眼。普通摄像头用微笑同时带动两眼笑意，单侧笑眼需表情或进阶输入。嘴巴开合跟随面捕。启用并校准 VTS 麦克风后，五个元音可补充口型，O 和 U 分别驱动收口和嘟嘴。待机只保留轻微头身、手臂和耳灯变化。丢失面捕时换用独立循环，保留自然眨眼，收起嘴部。重获面捕由 VTS 接回，需在真机核对过渡。

选择进阶预设前，退出 VTS 并备份正在使用的 `.vtube.json`。从 `profiles/iPhone/` 或 `profiles/VBridger/` 复制同名文件替换 `model/` 下那一份。不要把多个预设放进模型目录。重开后校准，恢复时使用自己的备份或 `profiles/Webcam/`。完整替换会覆盖个性化配置。

- iPhone 增加 MouthX、CheekPuff 和 TongueOut，伸舌只作为抬舌的近似输入。
- VBridger 预设要求插件先注册 `LEyeSquint`、`REyeSquint`、`mouthSmileL`、`mouthSmileR`、`MouthFunnel`、`MouthPucker`、`MouthRollLower`、`MouthPressLipOpen`，并提供 `TongueOut`。配套设置名称区分大小写。下唇内卷近似咬唇，抿唇使用负半轴。输入缺失、方向不同或范围不符时，请校正映射或恢复标准预设。套件不含插件或第三方预设。
- 1–7 切换首组表情，8 清除。增强角色的第 8–16 个表情用右 Shift 和数字键盘 1–9，第 17–25 个用右 Ctrl 和数字键盘 1–9。五个动作依次使用 F13–F17，均为当前模型的快捷键。无对应按键时可在 VTS 热键页自行改绑。检查后台热键是否与游戏冲突。
- 增强角色另用右 Shift 和 F1–F12 依次播放工作室动作。绑定脚本把每个动作原样复制到 `model/gesture_<id>.motion3.json`。手工转换或使用原版工具后也需补齐这些模型引用和热键。动作仅控制头、身体、视线和双臂，首尾回正。检查播放期间的说话、眨眼及回到面捕时的过渡。
- 请按 `reference/expressions.json` 核对全部名称和文件。嘴角和腮红偏移以目标模型的实际默认值为基准。左右眼按表情开度相乘，跟踪到闭眼时保持闭合。增强绑定的眼睛可睁到 1.25。三套增强追踪配置把左右转头限制在工作室的 ±30°。超出追踪范围的手动转头需另行核对远侧耳根、头发和侧脸。

### 增强角色的两套表情

模型目录默认使用演出版。切换前退出 VTS，备份模型中的 `studio_*.exp3.json`。将 `profiles/Expressions/Tracking/` 内同名文件复制到模型目录覆盖。恢复时使用个人备份或 `profiles/Expressions/Performance/` 原始副本。不要把整个 profiles 目录放进 Live2DModels。两套表情沿用相同文件名和热键，无需换追踪配置。

- 演出版保留预设嘴型，大笑等开口偏移最多 0.90。叠加较大的追踪输入会达到上限。
- 面捕优先版保留眉眼、星芒、脸红和耳灯，释放嘴角、开口、唇形、鼓腮、舌齿等通道，便于手动对口型或跟随实时输入。逐个检查眨眼、开口、微笑和回正。
- 当前语核酱的脸底只有一层。导出绑定采用较轻的全脸暖色，仍与原生局部腮红有差异。

## 核对动作

PSD2Live 会禁用 PSD 的隐藏层。请保留全部素材层可见，预览图已按中性姿态合成。按 `parts.json` 中的 `role` 区分眼口替换层、道具和普通部件，`sourceVisible` 和 `sourceOpacity` 记录原生开关，`hidden` 供转换器生成手动开关。不要把眼口替换层绑到道具热键。

原有 35 项在 `reference/pose-checks.json`。另按 `reference/poses-1960.json` 的 `reset` 复位，再应用每项的绝对参数。先暂停物理、眨眼、追踪与待机。未映射的必要输入记为失败，不跳过。若目标仅重命名参数，可把 JSON 对象（原 ID 到新 ID）作为命令的第二个参数。复用同一目标、截断范围和无网格或透明度响应都需要处理。

`check-vts.mjs` 只读。返回 1 表示输入、文件或转换检查有问题。返回 0 仅代表请求的预检完成。请在实际模型中复核每个推断图层、遮罩、抓握和物理组。左右笑眼分别测试并叠加闭眼，收口与嘟嘴分别在开合为 0、0.4、0.8 时测试。核对表情开着时能否连续说话并复位。没有对照图或真机录像时保留待验，禁止用预检代替 VTS 实机结论。

## 在读到 `vts-kit/AGENTS.md` 之前就要守的几条

- 不要用生成的图片冒充建模结果，不要修改 PSD 里的图层内容。
- 要下载东西、要往 VTube Studio 里放文件之前，先问用户。
- 没做的事不要说成做了。

## 最后怎么汇报

给出实际模型目录、可编辑工程、追踪预设及热键表。分别列出文件核对、离线动作回放和 VTS 实机结果，说明缺项与转换损失。播放摆臂动作时检查手指是否出画。若左右空间不足，可先给每侧预留原始画布宽度的六分之一再复测。
