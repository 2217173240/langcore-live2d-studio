# Nano Banana 3 批量拆件模板 · Batch Split Template

`nb3-live2d-studio` Skill 的 Phase 1 默认先跑这一步：把母版或**已经画好的全身立绘**批量拆成 Live2D 起步部件，剩下的部件再按 47 件规范单件补。每张图调用 4 次 Nano Banana 3，最多得到 21 个角色部件和 1 张背景。先检查合成对照图，再继续补件。文件名对应本仓库的部件 ID。

2026-12-12 实测：17 张 AI 娘全身立绘（1152×2048 到 2144×3840，14 个角色），17 张全部跑完，每张 20–22 个部件，叠回原图的色差（角色范围内每通道平均，0–255）为 3.9–9.8，8 路并发约 30 分钟。

完整规则（四轮分工、裁切、自动配准、长鬓发处理、输出对照表、已知问题）见 [nb3-batch-split-template.md](../../.agents/skills/nb3-live2d-studio/references/nb3-batch-split-template.md)。

## 怎么用

```bash
python -m venv .venv
.venv/Scripts/python -m pip install -r scripts/nb3-batch-split/requirements.txt   # macOS/Linux: .venv/bin/python
export GEMINI_API_KEY=...        # PowerShell: $env:GEMINI_API_KEY="..."；不要提交到仓库
.venv/Scripts/python scripts/nb3-batch-split/batch_split.py <图片或文件夹> out/split --workers 8
```

- 传文件夹会递归处理里面所有 png/jpg/webp。`--only 名字1,名字2` 只跑指定的图，`--exclude 关键词` 跳过文件名里带这个词的图（比如 `turnaround` 跳过三视图）。
- 每轮结果缓存在 `out/split/<图名>/raw/<轮>/`。中途失败或想改规则后重组，直接重跑同一条命令，已成功的轮不会再花调用。
- 模型名默认 `gemini-nano-banana-3`，可用环境变量 `NB3_MODEL` 改。
- 提示词在 `prompts/p1_body.txt` … `p4_eyes.txt`，照着改就行；别写 `girl`、`skull`，会被内容过滤拦下。

## 第一次拆件怎么检查

1. 先用一张图试跑。脚本会把图像发送给模型服务，请确认素材可上传。密钥只在本地环境配置。已有透明分层可直接[检查并绑定](../../docs/FAQ_REMAKE.md)。
2. 打开输出目录里的 `compare.jpg`，重点对照发根、眉眼、颈部和肩膀。缺口应先补绘，再做大角度动作。
3. 左右分割基于第二轮整对眼睛的中心，在中间区域寻找有效像素最少的列。角色右侧 `_R` 对应画面左侧。若只输出一边，检查原图的另一侧是否为空或整侧透明度低于 16。背景始终写出。
4. 检查口型、闭眼和衣摆，按角色需要补件。生成角色包后运行 `npm run check:packs`，再到工作台测试转头和眨眼。

## 四轮分工

| 轮 | 输入 | 拆出来的层 |
|---|---|---|
| P1 全身 | 整张图 | 背景 · 后发（含尾巴、翅膀、背后的披风）· 身体 · 双臂和手持物 · 整个头 · 头饰 |
| P2 五官 | 按 P1 头部层裁正方形 | 脸底 · 眉毛 · 眼睛 · 鼻嘴 |
| P3 头发 | 同 P2 | 前发（含呆毛）· 两侧鬓发 |
| P4 眼睛 | 按 P2 眼睛层裁正方形 | 眼白 · 虹膜（完整圆，不带高光）· 高光 · 上睫毛 · 下睫毛 |

P1 → P2、P3 同时跑 → P4；不同的图之间完全并行。

## 两个必须做的后处理

1. **自动配准**：模型经常把某一层整体放大、挪位（实测 17 张里有 3 张的头部层被放大 2–3 倍），按它裁就会裁到身体上。脚本每轮都用 SIFT 特征点把每一层拉回原位，记录写进 `manifest.json`。
2. **长鬓发补全**：垂到胸前的鬓发、麻花辫会被头部裁切截断。脚本用 P1 头部层里框外的那一截，接到两侧鬓发层下面。

## 重绘（补画）规则

- **看得见的不重画**：每轮提示词开头都要求位置、比例、线条、颜色和原图一致，原图里看得见的部分不准重画、不准改画风。
- **被挡住的补完整**：后发补全被头、身体和手臂挡住的部分，身体补出被头发、手臂和手里拿的东西挡住的脖子、肩膀和躯干，手臂补出被头发挡住的肩膀，脸底去掉五官和头发后把额头、太阳穴和脸颊补成干净皮肤，虹膜补成完整的圆（高光处补虹膜色），鬓发从发根补到发梢，眉毛和上睫毛补出被刘海挡住的部分。
- **建议但还没写进提示词、没实测**：切口两边略微重叠延长、不要平口（刘海和鬓发、头和脖子、手臂和身体，以及之后单件再拆的地方）；脖子往下巴里多补一段；脸底在鼻子和嘴的位置也补上皮肤（换嘴型时需要）；长期被盖住的区域可以涂阴影色；要保留的落影要明说“阴影本身就是要保留的部件”。需要时加进 `prompts/*.txt`，先拿 2–3 张图试。
- **验收**：叠回色差只量得到看得见的部分，补画错了它测不出来。要看 `contact.jpg` 里每个部件补画的地方（线断没断、颜色和花纹对不对、裁切边是不是一刀切），再看 `compare.jpg` 有没有东西丢了或变色。

详细见模板文档第 6 节。

## 输出

每张图 4 次调用共返回 21 层，整理成 **22 个文件 = 21 个角色部件 + 1 张背景**；空的部件文件不写出（所有像素透明度都低于 16 就算空，背景总会写出）：没有头饰少 1 个；拆左右的层两半分开判断，下睫毛只有一侧太淡少 1 个，下睫毛整层空了少 2 个。17 张实测每张 20–22 个文件，更少也可能。

```
out/split/<图名>/
  parts/        00_background … 15_headwear（_R = 角色右 = 画面左）
  reference/    没细拆的整个头、两只眼
  compare.jpg   左原图，右边所有部件叠回去
  contact.jpg   全部部件垫洋红底的总览
  manifest.json 裁切框、部件外接框、配准记录、叠回色差
```

这是起步件，不是完整的 47 件。耳朵、口型套件、闭眼、左右手臂分开等，还是按 [nb3-part-decomposition.md](../../.agents/skills/nb3-live2d-studio/references/nb3-part-decomposition.md) 单件拆。被挡住的部分是模型补画的，交给 `rigkit` 之前先看一遍 `compare.jpg`。拆分不改变原图授权：原图是非商用的，拆出来的部件也只能非商用。

## English

Default first step of the skill's Phase 1. Batch-split the master sheet or finished full-body character art into ~21 registered, full-canvas Live2D starter parts (22 files with the background) with four Nano Banana 3 calls per image (body → face ∥ hair → eyes). Every layer is snapped back with SIFT because the model often returns parts zoomed or shifted; long side locks are continued from the body pass. Set `GEMINI_API_KEY`, install `requirements.txt`, run `python scripts/nb3-batch-split/batch_split.py <image-or-folder> out/split`. Rules and the part-ID mapping: [nb3-batch-split-template.md](../../.agents/skills/nb3-live2d-studio/references/nb3-batch-split-template.md).
