> [!WARNING]
> **安全警示：慎防冒充官方的 Windows 安裝包。** 第三方發布的 `LangCore-Live2D-Studio-x64.7z` 及其中的 `LangCore-Live2D-Studio-x64.exe` 不是本專案發布的，疑似含有惡意軟體。請勿下載或執行。
>
> 請從 [官方 GitHub 倉庫](https://github.com/Misakago/langcore-live2d-studio)、[官方 Releases](https://github.com/Misakago/langcore-live2d-studio/releases) 或本文列出的網站取得專案。若已執行可疑程式，請將該裝置中斷網路連線，並使用可信賴的安全工具進行完整掃描。

<div align="center">

<p>
  <a href="../README.md">简体中文</a> ·
  <strong>繁體中文</strong> ·
  <a href="../README.en.md">English</a> ·
  <a href="./README.ja.md">日本語</a> ·
  <a href="./README.ko.md">한국어</a>
</p>

# LangCore Live2D Studio

<p align="center">
  <a href="https://deepmind.google/models/nano-banana/nano-banana-3/"><img src="./nano-banana.svg" alt="Nano Banana 3" width="64" height="64" /></a>
</p>

<p align="center">
  <a href="https://github.com/Misakago/langcore-live2d-studio/releases/latest"><img src="https://img.shields.io/github/v/release/Misakago/langcore-live2d-studio?style=for-the-badge&amp;label=Release&amp;color=7c3aed" alt="最新正式版本" /></a>
  <a href="https://langcore-live2d-studio.togetherconsider.workers.dev/"><img src="https://img.shields.io/badge/Live%20Demo-Try%20Now-2557D6?style=for-the-badge&amp;logo=cloudflare&amp;logoColor=white" alt="線上體驗" /></a>
  <a href="https://github.com/Misakago/langcore-live2d-studio/stargazers"><img src="https://img.shields.io/github/stars/Misakago/langcore-live2d-studio?style=for-the-badge&amp;label=Stars&amp;color=f59e0b" alt="GitHub Stars" /></a>
  <a href="../LICENSE"><img src="https://img.shields.io/badge/Code-AGPL--3.0--only-10b981?style=for-the-badge" alt="程式碼許可 AGPL-3.0-only" /></a>
</p>

<p align="center">
  <sub><a href="https://trendshift.io/repositories/404940">2026 年 12 月 10–11 日 JavaScript 日榜連續兩天第一 · 12 月 10 日全語言日榜第 6 名</a></sub>
</p>

一張設定圖，47 個圖層。開啟攝影機，試試轉頭、眨眼和微笑，讓語核醬跟著你動。

**[開啟語核醬公益站](https://langcore-live2d-studio.togetherconsider.workers.dev/)**　·　**[國內站](https://live2d.misakamikoto.tech/)**　·　[快速開始](#start-here)　·　[角色膠囊](#characters)　·　[創意工坊](#showcase)

**[QQ 交流群 · 1137322972](https://qm.qq.com/q/y1q9qcWsQa)**　·　**[Discord](https://discord.gg/8xuhXXWG8)**　·　[B 站](https://www.bilibili.com/video/BV1vgCez2Ekv/)　·　[X](https://x.com/misakagogogo/status/2130546112713179347)

<p align="center">
  <a href="https://langcore-live2d-studio.togetherconsider.workers.dev/?char=langcore&amp;mode=demo"><img src="./previews/studio-desktop.webp" alt="桌面版工作台 · 語核醬 · 角色選擇、表情切換與線框預覽" width="76.04%" /></a>
  <a href="https://langcore-live2d-studio.togetherconsider.workers.dev/?char=sori&amp;mode=demo"><img src="./previews/studio-mobile.webp" alt="行動裝置工作台 · 索莉 · 表情面板" width="21.96%" /></a>
</p>

[桌面版 GIF](./studio-desktop.gif) · [行動裝置 GIF](./studio-mobile.gif)

**[語核醬原始碼 ZIP](https://langcore-live2d-studio.togetherconsider.workers.dev/?download=source)**　·　[國內下載](https://live2d.misakamikoto.tech/?download=source)　·　[素材使用說明](https://langcore-live2d-studio.togetherconsider.workers.dev/downloads/README.txt)

<p align="center">
<a href="./langcore-design.jpg"><img src="./previews/langcore-design.webp" width="40.11%" alt="LangCore"></a>
<a href="https://qm.qq.com/q/y1q9qcWsQa"><img src="./previews/qq-group.webp" alt="QQ · 1137322972" width="19.40%" /></a>
</p>

[**QQ · 1137322972**](https://qm.qq.com/q/y1q9qcWsQa)　用 QQ 掃描右側二維碼，或點擊圖片加入交流群（支援客製）。

`WebGL2`　`Physics3`　`MediaPipe`　`ARKit 52`

[AGPL-3.0-only](../LICENSE) · [Artwork & credits](./ASSETS_LICENSE.md)

</div>

<a name="studio-preview-desktop--mobile"></a>

## 實機預覽 · 桌面版與行動裝置

桌面版點左上角頭像選角色，試試眨眼，再按 **W** 查看線框。手機端點底部的「表情」，可以邊切換口型邊看效果。

高畫質截圖 · [桌面版工作台](./studio-desktop.png)　/　[行動裝置工作台](./studio-mobile.png)　/　[工作台全景](./preview.png)

### 頭部轉動對比

同一組動作，左邊是原版，右邊是新版。留意轉頭時遠側眼睛的寬度，以及鼻尖和下顎的位置。 [@BEIzzI-awa · `#253`](https://github.com/Misakago/langcore-live2d-studio/pull/253)

<p align="center">
  <a href="./yuhe-head-comparison.webp"><img src="./yuhe-head-comparison.webp" alt="頭部轉動對比" width="100%" /></a>
</p>

<details>
<summary>桌寵模式 · 滑鼠跟隨</summary>

<p align="center">
  <a href="./desktop-pet-preview.png"><img src="./desktop-pet-preview.png" alt="桌寵模式 · Windows 無邊框透明浮動視窗，支援滑鼠穿透和等比縮放" width="71.3%" /></a>
  <a href="./desktop-pet.gif"><img src="./previews/desktop-pet.webp" alt="滑鼠跟隨 · 模擬指標輸入" width="26.7%" /></a>
</p>

桌寵模式 · Windows 無邊框透明浮動視窗，支援滑鼠穿透和等比縮放 · 滑鼠跟隨 · 模擬指標輸入

</details>

## 《IRIS · Silk》｜社群創作演示

https://github.com/user-attachments/assets/7b9a1ef7-35cb-4ea9-81a6-19f6e0a2acc9

56 秒 · 影片製作 [Young-skyyy](https://github.com/Young-skyyy) · 配樂 [しゃろう（Sharou）《しゅわしゅわハニーレモン350ml》](https://opentracks.com/bgm/detail/14621) · [完整署名與素材說明](https://github.com/Misakago/langcore-live2d-studio/issues/267#issuecomment-7687360149)

本片以語核醬為主角。運鏡、視線跟隨節奏、深藍壓印卡背和點雲均為展示客製，不代表工作台預設效果。臉部追蹤段使用預先錄製的動作資料回放。配樂經節選、拼接和淡入淡出，以 1.0368 倍速播放，保持原音高。[配樂使用授權](https://opentracks.com/help/articles/license/)

<a name="characters"></a>

## 角色膠囊

點選動圖，在 Studio 中試玩對應角色。若要顯示大肥魚，請在啟動開發伺服器或建置前設定 `VITE_SHOW_DAFEIYU=1`。 [作者署名與素材來源](../public/characters/CREDITS.md) · [CC BY-NC-ND 4.0](./ASSETS_LICENSE.md)

<p align="center">
  <a href="https://langcore-live2d-studio.togetherconsider.workers.dev/?char=langcore"><img src="./previews/langcore.webp" alt="語核醬" width="18.8%" /></a>
  <a href="https://langcore-live2d-studio.togetherconsider.workers.dev/?char=dafeiyu"><img src="./previews/dafeiyu.webp" alt="大肥魚" width="18.8%" /></a>
  <a href="https://langcore-live2d-studio.togetherconsider.workers.dev/?char=idunn"><img src="./previews/idunn.webp" alt="伊登" width="18.8%" /></a>
  <a href="https://langcore-live2d-studio.togetherconsider.workers.dev/?char=xiongmaoren"><img src="./previews/xiongmaoren.webp" alt="熊貓人" width="18.8%" /></a>
  <a href="https://langcore-live2d-studio.togetherconsider.workers.dev/?char=nukoruku"><img src="./previews/nukoruku.webp" alt="ぬこるく" width="18.8%" /></a>
  <a href="https://langcore-live2d-studio.togetherconsider.workers.dev/?char=lunahsin"><img src="./previews/lunahsin.webp" alt="Luna 2 · 狐仙" width="18.8%" /></a>
  <a href="https://langcore-live2d-studio.togetherconsider.workers.dev/?char=sori"><img src="./previews/sori.webp" alt="索莉" width="18.8%" /></a>
  <a href="https://langcore-live2d-studio.togetherconsider.workers.dev/?char=lana"><img src="./previews/lana.webp" alt="LanA" width="18.8%" /></a>
  <a href="https://langcore-live2d-studio.togetherconsider.workers.dev/?char=kuroha"><img src="./previews/kuroha.webp" alt="黑羽" width="18.8%" /></a>
  <a href="https://langcore-live2d-studio.togetherconsider.workers.dev/?char=yukishi"><img src="./previews/yukishi.webp" alt="雪汐" width="18.8%" /></a>
</p>

<details>
<summary>角色投稿與宣傳授權</summary>

透過[角色膠囊申請表](https://github.com/Misakago/langcore-live2d-studio/issues/new?template=05-capsule-slot.yml)提交完整人設、設定圖和原作者授權宣告，獲維護者批准後再開 PR。膠囊角色可署名用於非商業宣傳。商業推廣及其他商用須事先取得原作者書面授權。詳見[角色膠囊宣傳授權](./ASSETS_LICENSE.md#character-capsule-promotion--角色胶囊宣传授权)。

</details>

## AI 娘合集

點擊工作台頂部頭像，切換到「AI 娘合集」，即可選擇 17 套角色造型。選中角色後，可以在「表情」裡試試眨眼、星芒驚喜和不同口型。要直接開啟某套造型，在工作台地址後加上 `?char=ai-deepseek` 等角色引數。

<p align="center">
  <img src="./previews/ai-claude.webp" alt="Claude 娘" width="15%" />
  <img src="./previews/ai-deepseek.webp" alt="DeepSeek 娘" width="15%" />
  <img src="./previews/ai-gemini.webp" alt="Gemini 娘" width="15%" />
  <img src="./previews/ai-gpt.webp" alt="GPT 娘" width="15%" />
  <img src="./previews/ai-mimo.webp" alt="MiMo 娘" width="15%" />
  <img src="./previews/ai-llama-cozy.webp" alt="Llama 娘 · 插兜" width="15%" />
</p>

合集使用社群作者創作的擬人立繪。各角色沿用原作者的授權，詳見[署名與逐包授權](../public/characters/CREDITS.md#ai-娘合集--ai-girls-collection)。倉庫包含 [17 張原圖及離線還原完整圖層的說明](../artwork/ai-girls/README.md)。

<a name="quick-start"></a>

<a name="start-here"></a>

## 快速開始

1. **選角色**。點左上角的角色頭像切換，角色卡下方可查看原作者。手機在底欄開啟表情、臉部追蹤、說話、引數、圖層和物理面板，點同一項可收起。
2. **調畫面**。電腦上拖動畫面、滾輪縮放，手機用雙指縮放和平移，切到 **手動** 後也能單指拖動。雙擊舞臺或按 `0` 居中。按 `R` 重置引數，按 `Ctrl/⌘ + Z` 撤銷。點頂部的 **命令選單**，或按 `⌘K` / `Ctrl+K`，按分類瀏覽工具。在「全部」或「編輯」輸入引數名或 ID，按回車直達滑桿。
3. **試臉部追蹤或說話**。首次開啟攝影機或麥克風時按瀏覽器提示授權。隱私模式只隱藏攝影機預覽，裝置仍在採集。要停止採集，請關閉相應裝置。使用雲端朗讀前請核對介面網址，文字和 API 金鑰會傳送給選定的服務。
4. **儲存作品**。用 **快照** 儲存 PNG，用 **更多 → 匯出造型** 留下可再次匯入的編輯資料。分享連結能還原角色、視角和內建卡片樣式，本機上傳的圖片、音樂和配飾需另存。全息卡可以匯出離線 HTML，SAR 閃卡可以[匯出、發布與分享](./SAR_CARD_PUBLISHING.md)。
5. **提意見或求助**。點頂部的 **框選提意見**，在模型上拖框、寫下建議，複製圖文或下載標註圖。標註不會自動傳送。

### 本機執行

```bash
pnpm install
pnpm run dev
```

以下命令會將使用相對路徑的靜態網站建置到 `dist/`。透過本機 HTTP 伺服器開啟後，內建角色和臉部追蹤可離線使用。顯示線上人數需要對應的服務，載入遠端擴充套件和使用雲端朗讀需要網路連線。

```bash
pnpm run build
```

發布至自己的 Cloudflare Workers Static Assets 環境前，請依照[部署文件](./DEPLOYMENT.md)確認帳號、目標與驗證步驟。從本機發布須另行安裝 Wrangler CLI。

自行架設網站時，請在 `production` 環境中設定 `CLOUDFLARE_API_TOKEN`（Workers Scripts Edit）和 `CLOUDFLARE_ACCOUNT_ID`。將符合路徑條件的變更推送至 `main` 會觸發[部署工作流程](../.github/workflows/deploy.yml)，也可在 **Actions → Deploy Cloudflare Workers → Run workflow** 選擇 `main` 手動執行。發布前須通過該環境的保護規則。


## 製作角色

語核醬的 47 個圖層由 Nano Banana 3 從一張設定圖拆出。WebGL2 負責網格變形，MediaPipe 在本機追蹤 52 項面部訊號。

[Agent Skill](../.agents/skills/nb3-live2d-studio/SKILL.md) · [新角色適配清單](./CHARACTER_COMPATIBILITY_CHECKLIST.md) · [FAQ](./FAQ_REMAKE.md) · [繫結指南](./LIVE2D_BEST_PRACTICES.md) · [轉頭原理](./FACE_TURN.md) · [WebGL2](https://github.com/banana-live2d/banana-live2d-player/blob/main/src/engine/webglRenderer.ts) · [Physics3](https://github.com/banana-live2d/banana-live2d-player/blob/main/src/engine/physics.ts)

### [四輪拆件與檢查](../scripts/nb3-batch-split/README.md)

1. 準備一張正面全身立繪。已有對齊的透明分層時，可跳過生成步驟。
2. 身體 → 臉與頭髮並行 → 眼睛。最多生成 21 個角色部件和 1 張背景，空部件會跳過。
3. 首輪補齊遮擋區，臉後髮色與後頸暗部保持一致。先看 `rear_hair.png`，再看 `compare.jpg`，核對髮根、肩頸和眼睫毛。左右眼以整對眼睛的中心分界，角色右眼 `_R` 在畫面左側。每次替換部件後重新檢查轉頭效果。


**[SAR 閃卡](./SAR_CARD_PUBLISHING.md)** · 在閃卡庫選擇卡面與特效，在「使用中」儲存整卡。影片優先匯出 MP4，支援 VP9 的瀏覽器可回退到 WebM。繼續編輯或分享用 `.sarcard.json`。


<details>
<summary>核心特性</summary>

- **Nano Banana 3 47 層精細拆件**：每眼 7 層果凍眼結構（眼白 Stencil 遮色片、虹膜、雙層高光、星星眼、上下睫毛、雙眼皮、微笑閉眼）、6 層 AIUEO + VBridger 口腔、無耳臉模 + 反視差雙耳 + 高視差鼻尖、分層瀏海/側髮/後髮/呆毛、發光機械貓耳、獨立雙臂、百褶裙襬與垂墜飄帶。
- **零 SDK 自研 WebGL2 2.5D 引擎**（[`banana-live2d-player`](https://github.com/banana-live2d/banana-live2d-player)）：不依賴閉源 Cubism SDK；實現 4×4 三次貝塞爾曲面變形（FFD）、1D 貝塞爾路徑變形、`Body → Neck → Head` 統一前向運動學（大幅轉頭零頭頸錯位），以及地道二次元渲染約定（**透眉、透眼、動態瀏海額頭投影**）。
- **Physics3 耦合多段擺錘物理**（[`physics.ts`](https://github.com/banana-live2d/banana-live2d-player/blob/main/src/engine/physics.ts)）：12 組耦合擺錘實時驅動瀏海、兩段側髮/後髮、高彈呆毛、機械貓耳、2D 果凍眼高光晃動、外眼角睫毛微顫、百褶裙襬、機能飄帶、三段尾巴與頭飾吊墜。
- **純本機隱私臉部追蹤**（[`faceTracker.ts`](https://github.com/banana-live2d/banana-live2d-player/blob/main/src/engine/faceTracker.ts)）：離線打包 MediaPipe Face Landmarker（ARKit 52）+ 逐通道 One-Euro 自適應濾波 + 麥克風音訊口型 + **隱私模式**（預設開啟，隱藏攝影機畫面，僅渲染暗色面部捕捉點雲）。
- **單圖層獨立放大預覽**：點擊任意拆件縮圖即可在燈箱中 `50%–500%` 縮放平移、切換亮暗透明棋盤格底色，並支援單層 PNG 下載。
- **桌寵模式**。在 Windows 執行 `pnpm run dev`，點選工具列的「桌寵」即可開啟透明置頂視窗。支援拖曳、等比例縮放、切換滑鼠穿透（`Ctrl + 左鍵`）、系統匣選單、臉部追蹤及嘴型同步。可選擇內建角色與已安裝到專案原始碼的角色包。透過 ZIP、資料夾、本機頭像目錄或擴充套件儲存庫匯入的角色僅限在 Studio 中使用。
- **全端適配與 5 語言切換**：遵循 Material Design 3 + Apple HIG 毛玻璃設計規範，內建 **簡體中文 / 繁體中文 / English / 日本語 / 한국어** 一鍵切換、明暗雙主題、行動裝置多點觸控捏合縮放與非阻塞半高抽屜。

</details>

<details>
<summary>附帶可複用 Agent Skill（`nb3-live2d-studio`）</summary>

本倉庫內建了一套完整封裝、經過實戰驗證的 **Agent Skill**：[`.agents/skills/nb3-live2d-studio/SKILL.md`](../.agents/skills/nb3-live2d-studio/SKILL.md)。任何支援 Skill 的 AI Coding Agent（如 Antigravity、Claude Code、Cursor 等）都可以直接讀取它，將**任意一張角色設定圖**端到端復現為商用級 Web Live2D Studio：

- **主流程入口**：[`.agents/skills/nb3-live2d-studio/SKILL.md`](../.agents/skills/nb3-live2d-studio/SKILL.md) — 6 階段。使用者喜歡結果之後，可以建議一段 [創意工坊](https://github.com/Misakago/langcore-live2d-studio/discussions) 回覆。
- **5 份模組化技術參考（按需漸進式載入）**：
  - [`nb3-batch-split-template.md`](../.agents/skills/nb3-live2d-studio/references/nb3-batch-split-template.md) — 四輪批次拆件預設流程、裁剪與登記規範、部件 ID 對照表與已知限制。
  - [`nb3-part-decomposition.md`](../.agents/skills/nb3-live2d-studio/references/nb3-part-decomposition.md) — 商用 47 層拆件 `zIndex` 規範、Nano Banana 3 提示詞策略與 `pngjs` 畫素對齊提取。
  - [`webgl2-rig-physics-anime.md`](../.agents/skills/nb3-live2d-studio/references/webgl2-rig-physics-anime.md) — 零 SDK WebGL2 貝塞爾曲面變形、硬體 Stencil 遮色片、`Body → Neck → Head` 防頭頸錯位、防斜眼畸變與二次元透眉/透眼/瀏海投影。
  - [`studio-ui-tracking-mobile.md`](../.agents/skills/nb3-live2d-studio/references/studio-ui-tracking-mobile.md) — MD3 + Apple HIG 桌面/行動裝置雙工作台、純本機 MediaPipe ARKit 52 + One-Euro 濾波、隱私點雲模式與多點觸控互動。
  - [`packaging-qa-cloudflare.md`](../.agents/skills/nb3-live2d-studio/references/packaging-qa-cloudflare.md) — 零外部 CDN 靜態打包、Playwright WebGL 視覺驗收、演示錄屏與 Cloudflare Workers Static Assets 部署。

將 `.agents/skills/nb3-live2d-studio/` 複製到專案的 `.agents/skills/` 即可使用製作說明。若要執行批次拆件和 rigkit，請保留完整的 Studio 儲存庫，在儲存庫根目錄安裝所需的依賴套件並執行命令。

</details>

## 去中心化 GitHub 擴充套件與外掛體系（`?pkg=owner/repo`）

無需提 PR、無需 Fork 重新部署，任何公開 GitHub 倉庫都可以作為純前端擴充套件源，透過一條連結一鍵分享 **全量 Live2D 角色、自定義配飾、宣告式表情/動作/背景主題包，以及沙箱互動小外掛**：

- **官方三合一模板倉庫**：**[Misakago/langcore-live2d-package-template](https://github.com/Misakago/langcore-live2d-package-template)**（點擊 **Use this template** 即可建立自己的倉庫）

官方模板倉庫開箱內建完整 `langcore.json`（schema v1）示例：
1. **全量 Live2D 角色（`characters/`）**：47 層完整角色直接透過 jsDelivr / GitHub Raw 遠端載入，支援切換為主角或加入多角色舞臺。
2. **自定義配飾掛件（`assets/octocat-headband.png`）**：512×320 透明 RGBA 章魚貓頭飾，同時向後相容 `?accessories=owner/repo` 連結與本機 PNG 試戴。
3. **宣告式外掛（`plugins/cyber-vibes/`）**：零程式碼擴充套件自定義表情、迴圈動作時間軸與舞臺漸變背景主題（預設安全）。
4. **沙箱指令碼小外掛（`plugins/pomodoro-buddy/`）**：專注番茄鍾互動掛件，執行在禁止 `allow-same-origin` 且注入嚴格 CSP（`default-src 'none'`）的隔離 `iframe` 中，需使用者明確點擊「信任並執行」授權後透過受控 `postMessage` RPC 驅動角色。

SAR 立體閃卡（卡面、鐳射特效、整卡）也走同一套：在 `langcore.json` 的 `sarCards` 裡列出 `.sarcard.json` 檔案，再分享 `?pkg=owner/repo&sar=<卡片文件名>`。詳見 [docs/SAR_CARD_PUBLISHING.md](./SAR_CARD_PUBLISHING.md)。

> **第三方內容免責宣告**：第三方 GitHub 倉庫的角色、配飾與外掛均由各自作者託管與維護，本專案不對第三方倉庫內容負責；沙箱指令碼外掛絕不隨 URL 靜默執行，必須經使用者二次授權後執行。

<a name="community-workshop"></a>

<a name="showcase"></a>

## 創意工坊

點擊封面查看原作，展開下方列表查看作者與出處。 [社群討論](https://github.com/Misakago/langcore-live2d-studio/discussions)

<!-- WORKSHOP_GRID_START -->
<p align="center">
  <a href="https://x.com/YoloEster114/status/2130903344223048012"><img src="./workshop/yoloester114.jpg" alt="唐奶蛙 · @YoloEster114" width="25.05%" /></a>
  <a href="https://x.com/zhu12588768/status/2130926710745079858"><img src="./workshop/zhu12588768.jpg" alt="一張設定圖 · @zhu12588768" width="12.56%" /></a>
  <a href="https://x.com/bei351009016/status/2130868098966380893"><img src="./workshop/bei351009016.jpg" alt="本地 Qwen · @bei351009016" width="23.00%" /></a>
  <a href="https://www.bilibili.com/video/BV1GNCzzsEnb/"><img src="./workshop/bv1gnczzsenb.jpg" alt="製作過程 · 叫她小仙女以冬" width="33.38%" /></a>
</p>
<p align="center">
  <a href="https://www.bilibili.com/video/BV19UCEzeEcp/"><img src="./workshop/bv19ucezeecp.jpg" alt="直出大肥魚 · 银河系第三旋臂交通委" width="23.00%" /></a>
  <a href="https://www.bilibili.com/video/BV1JECHzQEjp/"><img src="./workshop/bv1jechzqejp.jpg" alt="雙子座 · Viderkiher1124" width="23.00%" /></a>
  <a href="https://github.com/Molinzzj/langcore-live2d-studio"><img src="./workshop/molinzzj-sunconure.jpg" alt="小太陽 2K · @Molinzzj" width="24.99%" /></a>
  <a href="https://www.bilibili.com/video/BV193CpzLEaZ/"><img src="./workshop/bv193cpzleaz.jpg" alt="詩音 Sion · 刀鸽" width="23.00%" /></a>
</p>
<p align="center">
  <a href="https://www.bilibili.com/video/BV1z7CHzpEe9/"><img src="./workshop/bv1z7chzpee9.jpg" alt="星月魔女 · 梦凛Estrella" width="28.50%" /></a>
  <a href="https://www.bilibili.com/video/BV1HMCJzDEyG/"><img src="./workshop/bv1hmcjzdeyg.jpg" alt="大肥魚 WebGL2 · 奶茶味的香草" width="28.50%" /></a>
  <a href="https://x.com/rascal8023/status/2131203467033403740"><img src="./workshop/rascal8023.jpg" alt="清原星羅 360° · @rascal8023" width="19.86%" /></a>
  <a href="https://x.com/yukidaruma05329/status/2131211812389757137"><img src="./workshop/yukidaruma05329.jpg" alt="龍角修女（行動版） · @yukidaruma05329" width="17.15%" /></a>
</p>
<p align="center">
  <a href="https://www.bilibili.com/video/BV1JJCWzfEQj/"><img src="./workshop/bv1jjcwzfeqj.jpg" alt="手繪精修 OC · 一只星立" width="40.16%" /></a>
  <a href="https://github.com/cyxc1124/xiaocaomiao-live2d"><img src="./workshop/xiaocaomiao.png" alt="小草喵 · @cyxc1124" width="28.02%" /></a>
  <a href="https://x.com/ChifungHui/status/2131584288466587936"><img src="./workshop/chifunghui.png" alt="Zankou · @ChifungHui" width="25.82%" /></a>
</p>
<p align="center">
  <a href="https://www.bilibili.com/video/BV1FDyczPEhb/"><img src="./workshop/bv1fdyczpehb.jpg" alt="吸血鬼小姐 Seria · 87 層 · YOUTH_TH" width="23.50%" /></a>
  <a href="https://www.bilibili.com/video/BV1ZdyczfET5/"><img src="./workshop/bv1zdyczfet5.jpg" alt="斬魔大聖 · 艾爾・阿吉芙 · Kamishiroアリス" width="23.50%" /></a>
  <a href="https://www.bilibili.com/video/BV1n8ywziEYN/"><img src="./workshop/bv1n8ywzieyn.jpg" alt="艾比希斯 · 三形態切換 · 冥花Lotus" width="23.50%" /></a>
  <a href="https://www.bilibili.com/video/BV1NZCxzrEx7/"><img src="./workshop/bv1nzcxzrex7.jpg" alt="米基哈基米 · Gemini 網頁版 · 狸猫戴礼帽" width="23.50%" /></a>
</p>
<p align="center">
  <a href="https://github.com/liuzi226308-ai/langcore-live2d-workshop-pack"><img src="./workshop/liuzi226308-ai.jpg" alt="四角色精選包 · @liuzi226308-ai" width="39.20%" /></a>
  <a href="https://github.com/zhuiyingzi/saki-Live2d"><img src="./workshop/saki-wireframe.jpg" alt="綾瀨沙季 · 48 層拆件紀錄 · @zhuiyingzi" width="24.93%" /></a>
  <a href="https://t.bilibili.com/1280860815074787381"><img src="./workshop/marisa1130-elysia.jpg" alt="愛莉希雅 · 42 層 · marisa1130" width="15.84%" /></a>
  <a href="https://x.com/SUTIESSSS/status/2131750677089300694"><img src="./workshop/sutiessss-whale.jpg" alt="小鯨魚 · 50 個部件 · @SUTIESSSS" width="14.03%" /></a>
</p>
<p align="center">
  <a href="https://www.bilibili.com/video/BV1RWyAz8ERs/"><img src="./workshop/saki-beach.jpg" alt="綾瀨沙季 · 盛夏海灘展示 · 小坠的小龙娘" width="30.10%" /></a>
  <a href="https://github.com/Kana2581/kisaki-uniform-live2d"><img src="./workshop/kana2581-kisaki.jpg" alt="Kisaki · 制服（33 層） · @Kana2581" width="17.31%" /></a>
  <a href="https://github.com/zhangsan-feng/shuangxian-live2d"><img src="./workshop/shuangxian.jpg" alt="霜弦 · 銀髮女劍士（59 層） · 流年 (@zhangsan-feng)" width="16.49%" /></a>
  <a href="https://www.bilibili.com/video/BV1mPCyz8EZ3/"><img src="./workshop/bv1mpcyz8ez3.jpg" alt="四時小路 Live2D 測試 · Solar1SS" width="30.10%" /></a>
</p>
<p align="center">
  <a href="https://www.bilibili.com/video/BV1eaCyz3ECe/"><img src="./workshop/bv1eacyz3ece.jpg" alt="伊登 · 閃亮登場 · 奶块余途" width="32.28%" /></a>
  <a href="https://x.com/qingshiyan/status/2132141546275561938"><img src="./workshop/qingshiyan-x-embed.jpg" alt="仙知的 Live2D 模型演示 · 仙知 (@qingshiyan)" width="17.05%" /></a>
  <a href="https://x.com/Ruben_Victorey/status/2132115459122319647"><img src="./workshop/ruben-geek-x-embed.jpg" alt="ギーク · 71 部件與手繪修復 · ゆずඊ (@Ruben_Victorey)" width="17.39%" /></a>
  <a href="https://x.com/sis_feliscatus/status/2132070920554729762"><img src="./workshop/neneko-studio-x-embed.jpg" alt="家貓ねねこ · 模型更新 · 家猫ねねこ (@sis_feliscatus)" width="27.28%" /></a>
</p>
<p align="center">
  <a href="https://x.com/parumezan6/status/2131893469820150244"><img src="./workshop/parumezan-iphone-x-embed.jpg" alt="43 部件 · iPhone 臉部捕捉 · パルメザン (@parumezan6)" width="28.27%" /></a>
  <a href="https://github.com/chenxiang256/ayanami-live2d-pkg"><img src="./workshop/chenxiang256-ayanami.png" alt="綾波零 · 粗花呢短外套（39 層） · @chenxiang256" width="22.62%" /></a>
  <a href="https://github.com/vivianhaydon/lily-live2d"><img src="./workshop/vivianhaydon-lily.png" alt="莉莉 · 柯基調酒師（38 層） · @vivianhaydon" width="12.01%" /></a>
  <a href="https://github.com/2217173240/nso-duo-live2d"><img src="./workshop/2217173240-nso-duo.jpg" alt="超天醬 &amp; 糖糖 · 雙形態（111 / 103 層） · @2217173240" width="31.09%" /></a>
</p>
<p align="center">
  <a href="https://www.bilibili.com/video/BV1fWUFziEGz/"><img src="./workshop/bv1fwufziegz.jpg" alt="星茶初夢 · 聖園未花 · -聖園ミカOfficial-" width="27.52%" /></a>
  <a href="https://www.bilibili.com/video/BV12oUPz8Eqv/"><img src="./workshop/bv12oupz8eqv.jpg" alt="鯨鯨 · Q 版鯨魚女僕（48 層） · Hidcote" width="34.94%" /></a>
  <a href="https://www.bilibili.com/video/BV1obUezcEGp/"><img src="./workshop/bv1obuezcegp.jpg" alt="做皮套最簡單的一集 · GPT 龍娘 · AlwaysAhhhhh" width="31.54%" /></a>
</p>
<p align="center">
  <a href="https://www.bilibili.com/video/BV1QvUazEEE3/"><img src="./workshop/bv1qvuazeee3.jpg" alt="相關參考 · Gemini 模型展示 · 会飞的萌新6" width="24.10%" /></a>
  <a href="https://www.bilibili.com/video/BV1CeUHzuER3/"><img src="./workshop/bv1ceuhzuer3.jpg" alt="梵·醺兒 · Live2D 模型展示 · 蔡蔡泥豪菜" width="24.10%" /></a>
  <a href="https://www.bilibili.com/video/BV1KCUEziEAi/"><img src="./workshop/bv1kcuezieai.jpg" alt="相關演示 ·「可是她不會動啊！」 · 麻雀旅馆营业中" width="24.10%" /></a>
  <a href="https://github.com/DarkTama/mahiro-live2d-pkg"><img src="./workshop/darktama-mahiro.jpg" alt="真尋 · 35 部件角色包 · @DarkTama" width="21.69%" /></a>
</p>
<p align="center">
  <a href="https://github.com/zhouyu-source/Hakimi-live2d"><img src="./workshop/zhouyu-hakimi.jpg" alt="哈基米 · Gemini 擬人 · @zhouyu-source" width="18.25%" /></a>
  <a href="https://github.com/Sonata1015/aigirls-live2d-usmodels"><img src="./workshop/sonata1015-us.jpg" alt="AI 娘 · GPT、Claude、Gemini、Grok · @Sonata1015" width="24.66%" /></a>
  <a href="https://github.com/Sonata1015/aigirls-live2d-cnmodels"><img src="./workshop/sonata1015-cn.jpg" alt="AI 娘 · DeepSeek、GLM、Kimi、MiniMax、Qwen · @Sonata1015" width="30.82%" /></a>
  <a href="https://www.bilibili.com/video/BV1fb2WzaEyt/"><img src="./workshop/bv1fb2wzaeyt.jpg" alt="三天 AI 速成 VTuber 皮套 · 很甜很甜的砂糖" width="20.28%" /></a>
</p>

<details>
<summary>作品與創作者 (46)</summary>

<ol>
  <li><a href="https://x.com/YoloEster114/status/2130903344223048012">唐奶蛙</a> · @YoloEster114</li>
  <li><a href="https://x.com/zhu12588768/status/2130926710745079858">一張設定圖</a> · @zhu12588768</li>
  <li><a href="https://x.com/bei351009016/status/2130868098966380893">本地 Qwen</a> · @bei351009016</li>
  <li><a href="https://www.bilibili.com/video/BV1GNCzzsEnb/">製作過程</a> · 叫她小仙女以冬</li>
  <li><a href="https://www.bilibili.com/video/BV19UCEzeEcp/">直出大肥魚</a> · 银河系第三旋臂交通委</li>
  <li><a href="https://www.bilibili.com/video/BV1JECHzQEjp/">雙子座</a> · Viderkiher1124</li>
  <li><a href="https://github.com/Molinzzj/langcore-live2d-studio">小太陽 2K</a> · @Molinzzj</li>
  <li><a href="https://www.bilibili.com/video/BV193CpzLEaZ/">詩音 Sion</a> · 刀鸽</li>
  <li><a href="https://www.bilibili.com/video/BV1z7CHzpEe9/">星月魔女</a> · 梦凛Estrella</li>
  <li><a href="https://www.bilibili.com/video/BV1HMCJzDEyG/">大肥魚 WebGL2</a> · 奶茶味的香草</li>
  <li><a href="https://x.com/rascal8023/status/2131203467033403740">清原星羅 360°</a> · @rascal8023</li>
  <li><a href="https://x.com/yukidaruma05329/status/2131211812389757137">龍角修女（行動版）</a> · @yukidaruma05329</li>
  <li><a href="https://www.bilibili.com/video/BV1JJCWzfEQj/">手繪精修 OC</a> · 一只星立</li>
  <li><a href="https://github.com/cyxc1124/xiaocaomiao-live2d">小草喵</a> · @cyxc1124</li>
  <li><a href="https://x.com/ChifungHui/status/2131584288466587936">Zankou</a> · @ChifungHui</li>
  <li><a href="https://www.bilibili.com/video/BV1FDyczPEhb/">吸血鬼小姐 Seria · 87 層</a> · YOUTH_TH</li>
  <li><a href="https://www.bilibili.com/video/BV1ZdyczfET5/">斬魔大聖 · 艾爾・阿吉芙</a> · Kamishiroアリス</li>
  <li><a href="https://www.bilibili.com/video/BV1n8ywziEYN/">艾比希斯 · 三形態切換</a> · 冥花Lotus</li>
  <li><a href="https://www.bilibili.com/video/BV1NZCxzrEx7/">米基哈基米 · Gemini 網頁版</a> · 狸猫戴礼帽</li>
  <li><a href="https://github.com/liuzi226308-ai/langcore-live2d-workshop-pack">四角色精選包</a> · @liuzi226308-ai</li>
  <li><a href="https://github.com/zhuiyingzi/saki-Live2d">綾瀨沙季 · 48 層拆件紀錄</a> · @zhuiyingzi</li>
  <li><a href="https://t.bilibili.com/1280860815074787381">愛莉希雅 · 42 層</a> · marisa1130</li>
  <li><a href="https://x.com/SUTIESSSS/status/2131750677089300694">小鯨魚 · 50 個部件</a> · @SUTIESSSS</li>
  <li><a href="https://www.bilibili.com/video/BV1RWyAz8ERs/">綾瀨沙季 · 盛夏海灘展示</a> · 小坠的小龙娘</li>
  <li><a href="https://github.com/Kana2581/kisaki-uniform-live2d">Kisaki · 制服（33 層）</a> · @Kana2581</li>
  <li><a href="https://github.com/zhangsan-feng/shuangxian-live2d">霜弦 · 銀髮女劍士（59 層）</a> · 流年 (@zhangsan-feng)</li>
  <li><a href="https://www.bilibili.com/video/BV1mPCyz8EZ3/">四時小路 Live2D 測試</a> · Solar1SS</li>
  <li><a href="https://www.bilibili.com/video/BV1eaCyz3ECe/">伊登 · 閃亮登場</a> · 奶块余途</li>
  <li><a href="https://x.com/qingshiyan/status/2132141546275561938">仙知的 Live2D 模型演示</a> · 仙知 (@qingshiyan)</li>
  <li><a href="https://x.com/Ruben_Victorey/status/2132115459122319647">ギーク · 71 部件與手繪修復</a> · ゆずඊ (@Ruben_Victorey)</li>
  <li><a href="https://x.com/sis_feliscatus/status/2132070920554729762">家貓ねねこ · 模型更新</a> · 家猫ねねこ (@sis_feliscatus)</li>
  <li><a href="https://x.com/parumezan6/status/2131893469820150244">43 部件 · iPhone 臉部捕捉</a> · パルメザン (@parumezan6)</li>
  <li><a href="https://github.com/chenxiang256/ayanami-live2d-pkg">綾波零 · 粗花呢短外套（39 層）</a> · @chenxiang256</li>
  <li><a href="https://github.com/vivianhaydon/lily-live2d">莉莉 · 柯基調酒師（38 層）</a> · @vivianhaydon</li>
  <li><a href="https://github.com/2217173240/nso-duo-live2d">超天醬 &amp; 糖糖 · 雙形態（111 / 103 層）</a> · @2217173240</li>
  <li><a href="https://www.bilibili.com/video/BV1fWUFziEGz/">星茶初夢 · 聖園未花</a> · -聖園ミカOfficial-</li>
  <li><a href="https://www.bilibili.com/video/BV12oUPz8Eqv/">鯨鯨 · Q 版鯨魚女僕（48 層）</a> · Hidcote</li>
  <li><a href="https://www.bilibili.com/video/BV1obUezcEGp/">做皮套最簡單的一集 · GPT 龍娘</a> · AlwaysAhhhhh</li>
  <li><a href="https://www.bilibili.com/video/BV1QvUazEEE3/">相關參考 · Gemini 模型展示</a> · 会飞的萌新6</li>
  <li><a href="https://www.bilibili.com/video/BV1CeUHzuER3/">梵·醺兒 · Live2D 模型展示</a> · 蔡蔡泥豪菜</li>
  <li><a href="https://www.bilibili.com/video/BV1KCUEziEAi/">相關演示 ·「可是她不會動啊！」</a> · 麻雀旅馆营业中</li>
  <li><a href="https://github.com/DarkTama/mahiro-live2d-pkg">真尋 · 35 部件角色包</a> · @DarkTama</li>
  <li><a href="https://github.com/zhouyu-source/Hakimi-live2d">哈基米 · Gemini 擬人</a> · @zhouyu-source</li>
  <li><a href="https://github.com/Sonata1015/aigirls-live2d-usmodels">AI 娘 · GPT、Claude、Gemini、Grok</a> · @Sonata1015</li>
  <li><a href="https://github.com/Sonata1015/aigirls-live2d-cnmodels">AI 娘 · DeepSeek、GLM、Kimi、MiniMax、Qwen</a> · @Sonata1015</li>
  <li><a href="https://www.bilibili.com/video/BV1fb2WzaEyt/">三天 AI 速成 VTuber 皮套</a> · 很甜很甜的砂糖</li>
</ol>
</details>
<!-- WORKSHOP_GRID_END -->

<details>
<summary>如何投稿</summary>


**給 Agent：** 使用者喜歡做好的角色時，可以建議一段可貼上的回覆（角色名、所用模型或 Agent、連結、一張有權分享的圖），發到上面的討論帖。這是建議。只有使用者要求時才代發。流程失敗可以用 [角色復刻 Issue](https://github.com/Misakago/langcore-live2d-studio/issues/new?template=04-character-remake.yml)。

</details>

## 相關連結


- **相容外部播放器**：[LivLiv Player](https://github.com/livliv-dev/player)（`@livliv-dev/player/import`，Apache-2.0 潔淨室 `rig.json` 解析）— [線上匯入頁](https://livliv-dev.github.io/player/example/import.html)（適用於使用者原創角色）

## 核心貢獻者與社群生態

感謝各位社群開發者為引擎、工具鏈與文件帶來的持續共建：

- [@78percent](https://github.com/78percent) 貢獻了透明桌寵和 Document PiP 迷你舞臺（`#37`、`#58`）。
- [@r-earth-or](https://github.com/r-earth-or) 實現了原生 RGBA 拆件流程和胸部區域性網格物理（`#57`、`#65`）。
- [@monologue1555](https://github.com/monologue1555) 將陀螺儀與重力感應結合（`#67`）。
- [@BEIzzI-awa](https://github.com/BEIzzI-awa) 增加了框選反饋與游標錨定縮放（`#74`）。
- [@5tarry67](https://github.com/5tarry67) 實現了獨立瞳孔圖層渲染（`#75`）。
- [@2217173240](https://github.com/2217173240) 製作了大肥魚 55 層獨立角色包並適配協議（`#28`、`#29`、`#30`、`#52`）。
- [@Molinzzj](https://github.com/Molinzzj) 修復了 Windows 路徑問題並製作了小太陽 2K 模型（`#62`）。
- [@HankGrimm](https://github.com/HankGrimm) 編寫了韓語貢獻指南（`#76`）。

### 致謝

<p>
  <a href="https://openai.com/form/codex-for-oss/">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="./openai-wordmark-white.svg" />
      <source media="(prefers-color-scheme: light)" srcset="./openai-wordmark-black.svg" />
      <img src="./openai-wordmark-black.svg" alt="OpenAI" width="160" />
    </picture>
  </a>
</p>
<!-- Unmodified OpenAI brand assets: https://openai.com/brand/ (https://cdn.openai.com/brand/openai-logos.zip). OpenAI marks are not covered by this project's license. -->

本專案維護者及核心貢獻者 [@Misakago](https://github.com/Misakago)、[@2217173240](https://github.com/2217173240) 和 [@BEIzzI-awa](https://github.com/BEIzzI-awa) 均已入選 OpenAI 的 [Codex for Open Source](https://openai.com/form/codex-for-oss/) 計劃。感謝 OpenAI 對開源維護工作的支援。

## 如何貢獻

**先開 Issue，獲維護者確認後再提交 PR。** 在 PR 正文中用 `Closes #编号` 關聯對應的 Issue。詳見[貢獻指南](../.github/CONTRIBUTING.md#中文)。

## 開源授權

請按[原創模型、完整匯出 ZIP、播放器和線上服務](./ASSETS_LICENSE.md#original-characters)核對交付內容與授權。

- **原始碼（`src/`、`scripts/`、`.agents/` 與工程配置）**採用 **[GNU AGPL-3.0](../LICENSE)**。分發建置產物時須按協議提供對應原始碼。修改版向遠端使用者提供網路互動時，須顯著提供免費取得該版本完整對應原始碼的入口。
- **角色立繪、拆分層模型與展示素材**預設採用 **[CC BY-NC-ND 4.0](./ASSETS_LICENSE.md)**。AI 娘合集的美術資產按各自角色目錄內的 [LICENSE.md](../public/characters/CREDITS.md#ai-娘合集--ai-girls-collection) 執行。
- **第三方依賴資產（`public/mediapipe/`）**：沿用上游 Apache-2.0 協議。
- **商標宣告**：本專案為獨立開源專案，與 Live2D Inc. 無關；Live2D 及 Cubism 為 Live2D Inc. 的註冊商標。
