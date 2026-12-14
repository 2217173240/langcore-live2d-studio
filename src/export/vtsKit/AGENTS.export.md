# 给 AI 的说明

[English](#instructions-for-the-ai)

这个文件夹是 Banana Live2D Studio 导出的角色包。用户把它交给你，是要你把它变成 VTube Studio 能直接加载的 Live2D 模型。用用户说话的语言回复。

## 包里有什么

| 文件 | 用途 |
|---|---|
| `<角色>.psd` | 分层 PSD，一个部件一层，图层名就是部件 ID |
| `parts.json`、`parameters.json` | 部件表（位置、分组、是否默认隐藏、锚点）和参数表 |
| `expressions/*.exp3.json`、`reference/` | 工作室的表情和对照数据 |
| `get-vts-kit.py` | 引导脚本：解压转换工具到 `vts-kit/` |
| `PROMPT.md` | 另一条路线：在 Cubism Editor 里手工绑定时用的提示词 |

转换工具不在包里，它是单独的项目 [VTS conversion kit](https://github.com/BEIzzI-awa)（MIT 许可）。

## 怎么做

1. **确认能不能跑**。转换只能在 Windows 电脑上跑，需要 Python 3.9 或更新（`python --version`）。不是 Windows 就直接告诉用户：这个包里的 PSD 和 `PROMPT.md` 仍然可以拿去 Cubism Editor 手工绑定，自动转换做不了。
2. 请将转换工具 v0.1.0 的原始 ZIP 放在脚本旁，命名为 `vts-kit-0.1.0.zip`，然后运行：

   ```
   python get-vts-kit.py
   ```

   脚本只接受固定版本，会核对 SHA-256。校验不一致或下载失败时把报错原样告诉用户，不要换别的地址，不要跳过校验。
3. **读规则再动手**。完整读一遍 `vts-kit/AGENTS.md`，之后的每一步（检查并安装组件、转换、看检查图、放进 VTube Studio、怎么汇报、不能做的事）都按它来。

## 在读到 `vts-kit/AGENTS.md` 之前就要守的几条

- 不要用生成的图片冒充建模结果，不要修改 PSD 里的图层内容。
- 要下载东西、要往 VTube Studio 里放文件之前，先问用户。
- 没做的事不要说成做了。

---

# Instructions for the AI

This Banana Live2D Studio export contains a layered character. The user wants a model that VTube Studio can load. Reply in the user's language.

## Package contents

| File | Purpose |
|---|---|
| `<character>.psd` | Layered PSD with one layer per part and part IDs as layer names |
| `parts.json`, `parameters.json` | Part positions, groups, default visibility, anchors and parameters |
| `expressions/*.exp3.json`, `reference/` | Studio expressions and reference data |
| `get-vts-kit.py` | Unpacks the local conversion kit into `vts-kit/` |
| `PROMPT.md` | Instructions for manual rigging in Cubism Editor |

## Conversion steps

1. Automatic conversion requires Windows and Python 3.9 or later. Check `python --version`. On other systems, explain that automatic conversion is unavailable and point the user to the PSD and `PROMPT.md` for manual rigging.
2. Put the original v0.1.0 kit archive next to the helper as `vts-kit-0.1.0.zip`. Run `python get-vts-kit.py`.
3. The helper pins a specific release and verifies its SHA-256. If the download or checksum fails, stop and report the exact error. Never change the source or bypass verification.
4. Read all of `vts-kit/AGENTS.md` before continuing. Follow its instructions for dependency checks, installation, conversion, preview review, VTube Studio setup and reporting.

## Throughout the process

- Ask before downloading anything or placing files in VTube Studio.
- Preserve the artwork in the PSD. Never present a generated image as a rigged model.
- Report only the steps you completed.
