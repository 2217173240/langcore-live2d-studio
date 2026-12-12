# 角色渲染基准

在候选仓库根目录执行，Node 24，先按锁文件安装依赖。脚本用候选仓库的 esbuild 对两版源码作相同的生产压缩。测试依赖为 Playwright 与其 Chromium，开发服务器和摄像头均不需要。

```sh
npm ci
npm install --no-save --package-lock=false playwright@1.62.1
npx playwright install chromium
node scripts/benchmark-live2d/run.mjs --quick --pack langcore --size 1280x720 --out smoke.json
node scripts/benchmark-live2d/run.mjs --base ../baseline --candidate . --parts 300 --size 1920x1080 --out paired.json
node scripts/benchmark-live2d/run.mjs --quick --live --parts all --size 1920x1080 --out all-live.json
```

已有独立依赖时，可把 `PLAYWRIGHT_ENTRY` 设为其 `playwright/index.mjs` 入口，将 `PLAYWRIGHT_BROWSERS_PATH` 指向已安装的浏览器缓存。每次使用全新结果文件，目录须存在。仅在回环地址提供本次加载的贴图。

- `--base` 省略时单测候选版。传入基线时，两侧共用基线的绑定、图层、默认参数和元音表。报告记录素材与编译产物哈希。测试经过修改的绑定时另做候选版单测。
- `--catalog` 可指定独立素材根目录。按原仓库布局放置 `src/characters/<id>/pack.json`、`public/characters/<id>/rig.json` 和图层。配合 `--pack <id>` 测单个高层数模型，原生与候选读取完全相同的输入。只在本地使用有权限的素材。
- `--pack` 精确选择一个包。也可用 `--parts 47|300|600|1000|all` 选取按顺序排列的不同角色，累计到指定部件数或全部加载。默认使用第一个包。多角色的独立 WebGL2 画布平铺于一个窗口，像素数之和等于指定尺寸。超过 12 个角色会显式设置 Chromium 的 `--max-active-webgl-contexts`。部件总数包括按原绑定隐藏的层。单个商业模型的容量需要用该模型另测。
- `--mode mixed` 默认包含头身、视线、单眨和双眨、口型、手臂与物理。可改为 `idle` 只运行物理与呼吸，或 `blink`、`static` 分别隔离眨眼、静态绘制。部分尾巴和道具效果依照渲染器自身的墙钟时间变化。
- 正式离线测量每版预热 120 帧，每轮固定步长 1/60 秒，运行 3,600 帧，按基线、候选交替 5 轮。每个上下文在结束时同步读回像素。时间包含输入应用、物理、变形、绘制提交和末帧 GPU 同步。首末完整像素摘要另计。报告离线吞吐、中位用时及范围。可用 `--frames` 和 `--pairs` 调整。快速检查 `--quick` 预热 30 帧，仅跑 120 帧、1 轮。
- `--live` 按浏览器实际回调间隔推进物理，记录回调频率、P95、P99 和原始间隔。此结果受主线程和刷新率限制。离线吞吐和回调频率均不能代表显示器实际呈现帧数或 OBS 编码成绩。
- 两种模式都先在独立页面运行 120 帧固定步长分析，记录绘制次数、索引数、顶点缓冲上传次数与字节、纹理绑定次数。每个计时轮使用全新页面，无计数包装。检查画布尺寸、每个角色的透明输出、混合动作前后像素变化及 WebGL 错误。跨版本画面是否等效需配合视觉回归确认。

- `--runtime` 以各自工作室的原生姿态对象传入相同控制轨迹。原版为 45 项普通对象，新版为兼容这 45 项的可复用缓冲，附加 5 项保持默认。报告记录输入字段数和是否启用缓冲。不传此项时，两版一律输入基线的普通对象，单独检查旧调用方的兼容路径。
- `--sync` 要求每帧、每个画布提交后同步读回中心像素，防止积压尚未完成的 GPU 工作。此模式包含读回开销。所有模式均以首帧开始至末帧 GPU 同步结束的总时间报告 `completedFramesPerSecond`，不能用只计算回调间隔的数字代替。
- `--live --uncapped` 关闭 Chromium 的帧率上限及 GPU 垂直同步，仅用于测绘制回调的余量。结果单独记录，不等于显示器实际刷新。计时轮按 AB、BA 交替启动。
- `--verify --base <旧仓库> --parts all --size 480x640` 用两套引擎依次载入相同的原版角色，按旧版参数定义逐项施加极值并复位。仅在独立验图页面固定效果时间，以覆盖尾部和眼睛闪光。各画面读取全部 RGBA、透明覆盖和 SHA-256。任一画面不同或 WebGL 报错即失败。此模式只做画面回归，不做计时。

正式比较须复核运行环境、实际工作量和输出画质。差异小于轮间波动时记录为无法区分。脚本只测渲染器和物理，完整 Studio、摄像头推理、OBS 和游戏同跑需单独验收。

## 源码与生产入口

各版本分别安装锁文件依赖并执行 `npm run build -- --manifest`。在同一 Node、TypeScript、zlib 环境运行当前脚本，保留两份 JSON 和版本号。文件名必须未被占用。

```sh
node scripts/benchmark-live2d/measure-code.mjs ../studio-base base-size.json
node scripts/benchmark-live2d/measure-code.mjs . candidate-size.json src/characters/loadRigManifest.ts src/hooks/useLazyRef.ts
```

- 统计核心 `src/App.tsx`、`src/engine/` 和末尾列出的迁移文件，同时独立统计整个 `src` 下 JS 和 TS 实现文件。测试、声明、图像与构建产物不计入源码。基线用相同脚本。重构改变代码位置时，应追加承接原逻辑的路径。
- 有效行按 TypeScript 语法树中实际包含非空标记的行去重。标记数包含标点、标识符、关键字、字面量等。删除空行和注释不会改善这些数字。代码量必须结合可读性和完整行为判断。
- `entry` 按 Vite 清单从 `index.html` 遍历静态 JS、CSS 依赖并去重。衡量实际首屏时还要核对浏览器按需发起的语言包、界面和模型请求。`all` 包括全部 JS 与 CSS 分包。两者均按每个文件 gzip 级别 9 压缩后求和，未计 HTTP 报头与图片。

## 功能复验

在仓库根目录依次运行。下列浏览器测试使用回环地址和独立的 Chromium 会话。先准备本页开头列出的 Playwright 环境。

```sh
npm test
npm run check:packs
npm run build -- --manifest
node tests/rigCycle.browser.mjs
node tests/webglRecovery.browser.mjs
node tests/studioMotion.browser.mjs
node tests/studioTools.browser.mjs
node tests/faceInference.browser.mjs
node tests/micCadence.browser.mjs
node tests/faceOcclusion.browser.mjs
node tests/layerChunks.browser.mjs
node tests/petReconnect.browser.mjs
node tests/sarRuntime.browser.mjs
```

- 换角测试循环两轮，并核对画布、纹理归属和释放。重新构建可选目录时，构建和测试进程都要使用相同的 `VITE_SHOW_DAFEIYU=1`。保留停用角色的原始设置。全量画面检查由上文的 `--verify --parts all` 覆盖。
- 设备恢复测试在主舞台、桌宠页面和 OBS 页面重建 WebGL。另测断网换角失败后返回、撤销与重做。
- 面部检查使用语核酱原图。固定姿态后只切换眼白、虹膜或口腔层的显隐，再逐像素比较。睁眼与开口保留可见性对照，完全闭合时不应看到被遮住的部件。面捕推理测试不申请摄像头权限。
- 麦克风口型测试用项目自带音频生成真实 Web Audio 流，支持在命令末尾传入一份本地语音 WAV。核对五档更新频率、无参数调用、暂停和停止，不启用设备。
- 大包测试让同一角色分别从原图和分片载入。首次显示隐藏部件时只生成一次缩放过滤层。缺失、截断或中途取消时，核对回退行为和纹理释放。
- 会话测试检查两端重连、实时表情、口型与停止采集命令。浏览器测试不包含实体设备、显示器呈现、OBS 编码或 VTube Studio 客户端。

## 比较口径

同时给出两版耗时中位数的比值和每一对同轮耗时比的最低值。保底目标按每一对同轮样本判断。单独列出首开、再次进入、命中清单缓存、重复提交静止姿态和持续运动。静止时可复用之前的画面，不能把跳过的绘制计为新输出帧。

`--parts` 组合多个真实角色，可能会超过指定部件数。测量单个数百层模型时，应以 `--catalog` 和 `--pack` 指定同一份授权素材。记录总层数、可见层数、网格顶点、遮罩和纹理数据量。不要将测试用私有原图写入仓库。

`--verify --cadence` 适用于单套含 128 个及以上部件的绑定。在各通道的静态极值检查之后，另测 25 个 8 毫秒时步及中间一次 17 毫秒的慢帧，核对像素、快速提交的当前帧限制、同步对象的创建和释放。这些时步用于功能检查，真实速度仍需单独测量。

`--live` 和 `--live --uncapped --sync` 回答的问题不同。前者记录可见页回调，后者每帧等待 GPU 读回并包含同步成本。直播交付还要单独核对合成滞后、编码跳帧、连续画面的重复率、时间戳与收尾退出。
