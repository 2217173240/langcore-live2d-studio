<div align="center">

<p>
  <a href="../README.md">English</a> ·
  <a href="./README.zh-CN.md">简体中文</a> ·
  <strong>日本語</strong> ·
  <a href="./README.ko.md">한국어</a>
</p>

# LangCore Live2D Studio（語核ちゃん）

<p>
  <a href="https://deepmind.google/models/nano-banana/nano-banana-3/">
    <img src="./nano-banana.svg" alt="Nano Banana 3" width="64" height="64" />
  </a>
</p>

<p>
  <a href="https://langcore-live2d-studio.togetherconsider.workers.dev"><img src="https://img.shields.io/badge/Live%20Demo-今すぐ試す-2557D6?style=for-the-badge&logo=cloudflare&logoColor=white" alt="Live Demo" /></a>
  <a href="https://github.com/Misakago/langcore-live2d-studio/stargazers"><img src="https://img.shields.io/github/stars/Misakago/langcore-live2d-studio?style=for-the-badge&color=f59e0b" alt="GitHub Stars" /></a>
  <a href="https://github.com/Misakago/langcore-live2d-studio/subscription"><img src="https://img.shields.io/github/watchers/Misakago/langcore-live2d-studio?style=for-the-badge&color=64748b" alt="Watch" /></a>
  <a href="https://github.com/Misakago/langcore-live2d-studio/issues"><img src="https://img.shields.io/github/issues/Misakago/langcore-live2d-studio?style=for-the-badge" alt="Issues" /></a>
  <a href="https://github.com/Misakago/langcore-live2d-studio/discussions/49"><img src="https://img.shields.io/badge/Workshop-Community%20remakes-ea580c?style=for-the-badge" alt="Workshop" /></a>
  <a href="https://github.com/Misakago/langcore-live2d-studio/discussions"><img src="https://img.shields.io/badge/Discussions-参加する-6366f1?style=for-the-badge&logo=github&logoColor=white" alt="Discussions" /></a>
  <a href="../.github/CONTRIBUTING.md"><img src="https://img.shields.io/badge/Contributing-Issue%20then%20PR-0e8a16?style=for-the-badge" alt="Contributing" /></a>
  <a href="../LICENSE"><img src="https://img.shields.io/badge/Code-AGPL--3.0-10b981?style=for-the-badge" alt="AGPL-3.0 License" /></a>
  <a href="./ASSETS_LICENSE.md"><img src="https://img.shields.io/badge/Assets-CC%20BY--NC--ND%204.0-f59e0b?style=for-the-badge" alt="Assets CC BY-NC-ND 4.0" /></a>
  <a href="../.agents/skills/nb3-live2d-studio/SKILL.md"><img src="https://img.shields.io/badge/Agent%20Skill-同梱-7c3aed?style=for-the-badge" alt="Agent Skill" /></a>
  <a href="https://www.bilibili.com/video/BV1vgCez2Ekv/"><img src="https://img.shields.io/badge/Bilibili-デモ-00A1D6?style=for-the-badge&logo=bilibili&logoColor=white" alt="Bilibili Demo" /></a>
  <a href="https://x.com/misakagogogo/status/2130546112713179347"><img src="https://img.shields.io/badge/X-紹介-111827?style=for-the-badge&logo=x&logoColor=white" alt="X Showcase" /></a>
  <a href="https://qm.qq.com/q/y1q9qcWsQa"><img src="https://img.shields.io/badge/QQ%E7%BE%A4-1137322972-12B7F5?style=for-the-badge" alt="QQ group 1137322972" /></a>
  <a href="https://discord.gg/8xuhXXWG8"><img src="https://img.shields.io/badge/Discord-Join-5865F2?style=for-the-badge&logo=discord&logoColor=white" alt="Discord" /></a>
</p>

<p>
  <a href="https://langcore-live2d-studio.togetherconsider.workers.dev">
    <img src="./demo-preview.gif" alt="LangCore Live2D Studio デモ — Physics3 と ARKit 52 顔認識" width="100%" />
  </a>
</p>

</div>

**Nano Banana 3** による高精度パーツ分けと、公式 SDK 不要の独自 **WebGL2** エンジンで構築されたブラウザ完結型 Live2D スタジオです。1 枚のキャラクター設定画から **47 枚のピクセル精度 RGBA レイヤー**へ分解し、Physics3 多段振り子物理とローカル ARKit 52 リアルタイム顔認識を実現しています。

- **ライブデモ（PC / モバイル対応）**：https://langcore-live2d-studio.togetherconsider.workers.dev
- **Bilibili デモ動画**：https://www.bilibili.com/video/BV1vgCez2Ekv/
- **X（Twitter）紹介ポスト**：https://x.com/misakagogogo/status/2130546112713179347
- **QQ グループ**：[langcore-live2d-studio交流群](https://qm.qq.com/q/y1q9qcWsQa)（1137322972）
- **Discord**：https://discord.gg/8xuhXXWG8
- **LangCore Tech（語核科技）/ Noumi について**：本作のキャラクターは **語核科技（LangCore Tech）** のマスコット「語核ちゃん」をもとに制作されています。AI エコシステムの詳細は [langcore.cn](https://langcore.cn/?s=misaka)（中国向け）または [noumi.ai](https://noumi.ai/?s=misaka)（グローバル向け）をご覧ください。

<p align="center">
  <a href="https://mp.weixin.qq.com/s/B-A4C9KAOdot0ZRJD1IBAA"><img src="./wechat-feature.jpg" alt="語核科技公式 WeChat インタビュー" width="64%" /></a>
  <a href="https://qm.qq.com/q/y1q9qcWsQa"><img src="./qq-group.png" alt="QQグループ langcore-live2d-studio交流群 のQRコード、1137322972" width="33%" /></a>
</p>

---

## キャラクター一覧

画像をクリックすると Studio でキャラクターを試せます。 [作者と出典](../public/characters/CREDITS.md) · [CC BY-NC-ND 4.0](./ASSETS_LICENSE.md)

<table>
  <tr>
    <td width="25%" align="center"><a href="https://langcore-live2d-studio.togetherconsider.workers.dev/?char=langcore"><img src="./capsules/langcore.gif" alt="語核ちゃん" width="100%" /><br/>語核ちゃん</a></td>
    <td width="25%" align="center"><a href="https://langcore-live2d-studio.togetherconsider.workers.dev/?char=dafeiyu"><img src="./capsules/dafeiyu.gif" alt="ディーシーちゃん" width="100%" /><br/>ディーシーちゃん</a></td>
    <td width="25%" align="center"><a href="https://langcore-live2d-studio.togetherconsider.workers.dev/?char=idunn"><img src="./capsules/idunn.gif" alt="イドゥン" width="100%" /><br/>イドゥン</a></td>
    <td width="25%" align="center"><a href="https://langcore-live2d-studio.togetherconsider.workers.dev/?char=xiongmaoren"><img src="./capsules/xiongmaoren.gif" alt="パンダマン" width="100%" /><br/>パンダマン</a></td>
  </tr>
  <tr>
    <td width="25%" align="center"><a href="https://langcore-live2d-studio.togetherconsider.workers.dev/?char=nukoruku"><img src="./capsules/nukoruku.gif" alt="ぬこるく" width="100%" /><br/>ぬこるく</a></td>
    <td width="25%" align="center"><a href="https://langcore-live2d-studio.togetherconsider.workers.dev/?char=lunahsin"><img src="./capsules/lunahsin.gif" alt="ルナ2・狐仙" width="100%" /><br/>ルナ2・狐仙</a></td>
    <td width="25%" align="center"><a href="https://langcore-live2d-studio.togetherconsider.workers.dev/?char=murasame"><img src="./capsules/murasame.gif" alt="匠姫村雨" width="100%" /><br/>匠姫村雨</a></td>
    <td width="25%" align="center"><a href="https://langcore-live2d-studio.togetherconsider.workers.dev/?char=sori"><img src="./capsules/sori.gif" alt="ソリ" width="100%" /><br/>ソリ</a></td>
  </tr>
  <tr>
    <td width="25%" align="center"><a href="https://langcore-live2d-studio.togetherconsider.workers.dev/?char=lana"><img src="./capsules/lana.gif" alt="LanA" width="100%" /><br/>LanA</a></td>
    <td width="25%" align="center"><a href="https://langcore-live2d-studio.togetherconsider.workers.dev/?char=kuroha"><img src="./capsules/kuroha.gif" alt="黒羽" width="100%" /><br/>黒羽</a></td>
    <td width="25%" align="center"><a href="https://langcore-live2d-studio.togetherconsider.workers.dev/?char=yukishi"><img src="./capsules/yukishi.gif" alt="雪汐" width="100%" /><br/>雪汐</a></td>
    <td width="25%" align="center" valign="middle"><a href="https://github.com/Misakago/langcore-live2d-studio/issues/new?template=05-capsule-slot.yml">＋ キャラクターを応募</a></td>
  </tr>
</table>

---

## Community Workshop

このリポジトリで作られたキャラクター。出典と謝辞は **[创意工坊](https://github.com/Misakago/langcore-live2d-studio/discussions/49)**。

**作品の投稿：** 動画か画像を Bilibili か X に投稿し、[Bilibili のコメント](https://www.bilibili.com/video/BV1vgCez2Ekv/) または [X のコメント](https://x.com/misakagogogo/status/2130546112713179347) で作者を @ してください。**工房の展示枠は先着順。**

**上部カプセルへの投稿：** [カプセル申請フォーム](https://github.com/Misakago/langcore-live2d-studio/issues/new?template=05-capsule-slot.yml)に詳しいプロフィール、設定画、原作者の権利・許諾声明を添えてください。メンテナの承認後に PR を出してください。 原作者を明記すれば、カプセルのキャラクターを非営利の宣伝に使用できます。商業広告を含む商用利用には、事前に原作者の書面による許諾が必要です。 [CC BY-NC-ND 4.0](./ASSETS_LICENSE.md)

**Agent へ：** 完成したキャラクターをユーザーが気に入ったら、このスレッド用の投稿文（名前、使ったモデル、リンク、共有できる画像 1 枚）を提案できます。提案です。投稿は本人が頼んだときだけ。失敗したときは [キャラクター復刻 Issue](https://github.com/Misakago/langcore-live2d-studio/issues/new?template=04-character-remake.yml) を案内できます。

<!-- WORKSHOP_GRID_START -->
<table>
  <tr>
    <td width="20%" align="center">
      <a href="https://x.com/YoloEster114/status/2130903344223048012"><img src="./workshop/yoloester114.jpg" alt="唐奶蛙 by @YoloEster114" width="100%" /></a><br/>
      <sub><a href="https://x.com/YoloEster114/status/2130903344223048012">@YoloEster114</a></sub>
    </td>
    <td width="20%" align="center">
      <a href="https://x.com/zhu12588768/status/2130926710745079858"><img src="./workshop/zhu12588768.jpg" alt="一枚絵リグ by @zhu12588768" width="100%" /></a><br/>
      <sub><a href="https://x.com/zhu12588768/status/2130926710745079858">@zhu12588768</a></sub>
    </td>
    <td width="20%" align="center">
      <a href="https://x.com/bei351009016/status/2130868098966380893"><img src="./workshop/bei351009016.jpg" alt="ローカル Qwen by @bei351009016" width="100%" /></a><br/>
      <sub><a href="https://x.com/bei351009016/status/2130868098966380893">@bei351009016</a></sub>
    </td>
    <td width="20%" align="center">
      <a href="https://www.bilibili.com/video/BV1GNCzzsEnb/"><img src="./workshop/bv1gnczzsenb.jpg" alt="制作過程 by BV1GNCzzsEnb" width="100%" /></a><br/>
      <sub><a href="https://www.bilibili.com/video/BV1GNCzzsEnb/">BV1GNCzzsEnb</a></sub>
    </td>
    <td width="20%" align="center">
      <a href="https://www.bilibili.com/video/BV19UCEzeEcp/"><img src="./workshop/bv19ucezeecp.jpg" alt="大肥魚 by 银河系第三旋臂交通委" width="100%" /></a><br/>
      <sub><a href="https://www.bilibili.com/video/BV19UCEzeEcp/">银河系第三旋臂交通委</a></sub>
    </td>
  </tr>
  <tr>
    <td width="20%" align="center">
      <a href="https://www.bilibili.com/video/BV1JECHzQEjp/"><img src="./workshop/bv1jechzqejp.jpg" alt="ふたご座 by Viderkiher1124" width="100%" /></a><br/>
      <sub><a href="https://www.bilibili.com/video/BV1JECHzQEjp/">Viderkiher1124</a></sub>
    </td>
    <td width="20%" align="center">
      <a href="https://www.bilibili.com/video/BV193CpzLEaZ/"><img src="./workshop/bv193cpzleaz.jpg" alt="詩音 Sion by 刀鸽" width="100%" /></a><br/>
      <sub><a href="https://www.bilibili.com/video/BV193CpzLEaZ/">刀鸽</a></sub>
    </td>
    <td width="20%" align="center">
      <a href="https://www.bilibili.com/video/BV1z7CHzpEe9/"><img src="./workshop/bv1z7chzpee9.jpg" alt="星月魔女 by 梦凛Estrella" width="100%" /></a><br/>
      <sub><a href="https://www.bilibili.com/video/BV1z7CHzpEe9/">梦凛Estrella</a></sub>
    </td>
    <td width="20%" align="center">
      <a href="https://www.bilibili.com/video/BV1HMCJzDEyG/"><img src="./workshop/bv1hmcjzdeyg.jpg" alt="大肥魚 WebGL2 by 奶茶味的香草" width="100%" /></a><br/>
      <sub><a href="https://www.bilibili.com/video/BV1HMCJzDEyG/">奶茶味的香草</a></sub>
    </td>
    <td width="20%" align="center">
      <a href="https://github.com/Molinzzj/langcore-live2d-studio"><img src="./workshop/molinzzj-sunconure.jpg" alt="サンコニュア 2K by @Molinzzj" width="100%" /></a><br/>
      <sub><a href="https://github.com/Molinzzj/langcore-live2d-studio">@Molinzzj</a></sub>
    </td>
  </tr>
  <tr>
    <td width="20%" align="center">
      <a href="https://x.com/rascal8023/status/2131203467033403740"><img src="./workshop/rascal8023.jpg" alt="清原星羅 360° by @rascal8023" width="100%" /></a><br/>
      <sub><a href="https://x.com/rascal8023/status/2131203467033403740">@rascal8023</a></sub>
    </td>
    <td width="20%" align="center">
      <a href="https://x.com/yukidaruma05329/status/2131211812389757137"><img src="./workshop/yukidaruma05329.jpg" alt="龍角シスター by @yukidaruma05329" width="100%" /></a><br/>
      <sub><a href="https://x.com/yukidaruma05329/status/2131211812389757137">@yukidaruma05329</a></sub>
    </td>
    <td width="20%" align="center">
      <a href="https://www.bilibili.com/video/BV1JJCWzfEQj/"><img src="./workshop/bv1jjcwzfeqj.jpg" alt="手描き仕上げ OC by 一只星立" width="100%" /></a><br/>
      <sub><a href="https://www.bilibili.com/video/BV1JJCWzfEQj/">一只星立</a></sub>
    </td>
    <td width="20%" align="center">
      <a href="https://github.com/cyxc1124/xiaocaomiao-live2d"><img src="./workshop/xiaocaomiao.png" alt="小草喵 by @cyxc1124" width="100%" /></a><br/>
      <sub><a href="https://github.com/cyxc1124/xiaocaomiao-live2d">@cyxc1124</a></sub>
    </td>
  </tr>
</table>
<!-- WORKSHOP_GRID_END -->

---

## GitHub 拡張パッケージ & プラグイン（`?pkg=owner/repo`）

任意の公開 GitHub リポジトリから **フル Live2D キャラクター・カスタムアクセサリー・宣言的プラグイン・サンドボックスウィジェット** を 100% クライアント側で読み込めます：

- **公式 3-in-1 テンプレート**: **[Misakago/langcore-live2d-package-template](https://github.com/Misakago/langcore-live2d-package-template)**
- **オンラインデモ**: https://langcore-live2d-studio.togetherconsider.workers.dev/?pkg=Misakago/langcore-live2d-package-template

> サードパーティ GitHub リポジトリのコンテンツは各作者が管理しており、本プロジェクトは責任を負いません。サンドボックススクリプトはユーザーの明示的な承認後にのみ実行されます。

---

## Studio プレビュー（PC・モバイル）

<table>
  <tr>
    <td width="77%" align="center" valign="top">
      <a href="https://langcore-live2d-studio.togetherconsider.workers.dev/?char=langcore&amp;mode=demo"><img src="./studio-desktop.gif" alt="PC 版 Studio · 語核ちゃん · キャラクター選択、表情切り替え、メッシュ表示" width="100%" /></a><br/>
      <strong>PC 版 Studio</strong><br/>
      <sub>語核ちゃん · キャラクター選択、表情切り替え、メッシュ表示 · <a href="./studio-desktop.png">原寸画像</a></sub>
    </td>
    <td width="23%" align="center" valign="top">
      <a href="https://langcore-live2d-studio.togetherconsider.workers.dev/?char=sori&amp;mode=demo"><img src="./studio-mobile.gif" alt="モバイル版 Studio · ソリ · 表情パネル" width="100%" /></a><br/>
      <strong>モバイル版 Studio</strong><br/>
      <sub>ソリ · 表情パネル · <a href="./studio-mobile.png">原寸画像</a></sub>
    </td>
  </tr>
  <tr>
    <td width="77%" align="center" valign="top">
      <a href="./desktop-pet-preview.png"><img src="./desktop-pet-preview.png" alt="デスクトップペット · Windows の透明な枠なしウィンドウ。クリック透過と縦横比を維持したサイズ変更に対応" width="100%" /></a><br/>
      <strong>デスクトップペット</strong><br/>
      <sub>Windows の透明な枠なしウィンドウ。クリック透過と縦横比を維持したサイズ変更に対応</sub>
    </td>
    <td width="23%" align="center" valign="top">
      <a href="./desktop-pet.gif"><img src="./desktop-pet.gif" alt="カーソル追従 · ポインター入力のシミュレーション" width="100%" /></a><br/>
      <strong>カーソル追従</strong><br/>
      <sub>ポインター入力のシミュレーション</sub>
    </td>
  </tr>
</table>

---

## 主な特徴

- **Nano Banana 3 による 47 レイヤー精密パーツ分け**：片目 7 層のぷるぷる瞳構造（白目ステンシルマスク・虹彩・二重ハイライト・星目・上下まつ毛・二重線・笑顔閉じ目）、6 層 AIUEO＋VBridger 口構造、耳なし顔ベース＋逆視差の耳＋高視差の鼻、多層ヘア、発光サイバー猫耳、独立した両腕、プリーツスカート、揺れるリボン。
- **ゼロ SDK の WebGL2 2.5D エンジン**（`src/engine/`）：クローズドな Cubism SDK を使わず、4×4 三次ベジェ曲面変形（FFD）、1D ベジェパス変形、統一された `Body → Neck → Head` 順運動学（首ズレ防止）、そしてアニメ特有の**透け眉・透けまつ毛・前髪ダイナミック影**を実装。
- **Physics3 連結多段振り子物理**（`src/engine/physics.ts`）：前髪、3 段横髪・後髪、アホ毛、猫耳、瞳ハイライトの 2D 揺れ、目尻まつ毛、スカート、リボンを 10 系統の連成振り子で自然に制御。
- **完全ローカル＆プライバシー配慮の顔認識**（`src/engine/faceTracker.ts`）：MediaPipe Face Landmarker（ARKit 52）をローカル同梱＋One-Euro 適応フィルタ＋音声リップシンク＋カメラ映像を隠して点群のみ表示する**プライバシーモード**（デフォルトで有効）搭載。
- **PC / モバイル完全対応＆ 5 言語 UI**：Material Design 3 ＋ Apple HIG のすりガラス UI、**简体中文 / 繁體中文 / English / 日本語 / 한국어** 切替、ライト/ダークテーマ、マルチタッチ操作に対応。
- **再利用可能な Agent Skill 同梱**：制作パイプライン全体を [`.agents/skills/nb3-live2d-studio/SKILL.md`](../.agents/skills/nb3-live2d-studio/SKILL.md) にパッケージ化しています。

---

## 再利用可能な Agent Skill（`nb3-live2d-studio`）

本リポジトリには、実戦検証済みの **Agent Skill**（[`.agents/skills/nb3-live2d-studio/SKILL.md`](../.agents/skills/nb3-live2d-studio/SKILL.md)）を同梱しています。Antigravity・Claude Code・Cursor などの AI エージェントに読み込ませることで、**任意のキャラクター設定画 1 枚**から同じ品質の Web Live2D Studio を再現できます。

- **メイン手順**：[`.agents/skills/nb3-live2d-studio/SKILL.md`](../.agents/skills/nb3-live2d-studio/SKILL.md) — 6 段階の制作パイプラインと品質ゲート。
- **リファレンス資料**：
  - [`nb3-part-decomposition.md`](../.agents/skills/nb3-live2d-studio/references/nb3-part-decomposition.md) — 47 パーツ階層設計・Nano Banana 3 拆層プロンプト・`pngjs` 抽出。
  - [`webgl2-rig-physics-anime.md`](../.agents/skills/nb3-live2d-studio/references/webgl2-rig-physics-anime.md) — ゼロ SDK WebGL2 ベジェ変形・ステンシルマスク・首ズレ／目の歪み防止・透け眉／透けまつ毛。
  - [`studio-ui-tracking-mobile.md`](../.agents/skills/nb3-live2d-studio/references/studio-ui-tracking-mobile.md) — MD3 + Apple HIG UI・ローカル ARKit 52 顔認識・プライバシーモード・モバイル最適化。
  - [`packaging-qa-cloudflare.md`](../.agents/skills/nb3-live2d-studio/references/packaging-qa-cloudflare.md) — 完全オフラインビルド・Playwright WebGL 視覚 QA・Cloudflare Workers デプロイ。

**使い方**：`.agents/skills/nb3-live2d-studio/` を自分のプロジェクトの `.agents/skills/`（または `~/.gemini/config/skills/`）にコピーし、キャラクター設定画を渡して `nb3-live2d-studio` に沿って制作するよう指示してください。

---

## クイックスタート

```bash
npm install
npm run dev
```

外部 CDN 依存ゼロの静的バンドルをビルド：

```bash
npm run build
```

Cloudflare Workers Static Assets へデプロイ：

```bash
npm run deploy
```

GitHub **Release** 公開時も `.github/workflows/deploy.yml` が自動デプロイする。Secrets: `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`。

---

## 関連リンク

- **語核科技（LangCore Tech）公式サイト**：https://langcore.cn/?s=misaka
- **語核科技 公式 WeChat 特集記事**：https://mp.weixin.qq.com/s/B-A4C9KAOdot0ZRJD1IBAA
- **Noumi（グローバル）**：https://noumi.ai/?s=misaka
- **オンラインデモ**：https://langcore-live2d-studio.togetherconsider.workers.dev
- **Discussions**：https://github.com/Misakago/langcore-live2d-studio/discussions
- **Issues**（PR の前に Issue が必要）：https://github.com/Misakago/langcore-live2d-studio/issues
- **Bilibili**：https://www.bilibili.com/video/BV1vgCez2Ekv/
- **X（Twitter）**：https://x.com/misakagogogo/status/2130546112713179347
- **QQ グループ**：[langcore-live2d-studio交流群](https://qm.qq.com/q/y1q9qcWsQa)（1137322972）
- **Discord**：https://discord.gg/8xuhXXWG8
- **Contributing**：[CONTRIBUTING.md](../.github/CONTRIBUTING.md) — `Fixes #N` のない PR は CI で失敗します。

---

## Studio UI — 偶然ではない

このリポジトリの Studio の情報設計・操作・文言は LangCore のオリジナルです。正規 UI：[デモ](https://langcore-live2d-studio.togetherconsider.workers.dev)。英文コピーは `Double-click slider to reset`。

<table>
<tr>
<th>本プロジェクト</th>
<th><a href="https://github.com/lobehub/lobehub-live2d-studio">LobeHub</a></th>
</tr>
<tr>
<td><img src="./studio-desktop.png" alt="LangCore Live2D Studio 原版 UI" /></td>
<td><img src="./compare-studio-lobehub.jpg" alt="lobehub/lobehub-live2d-studio" /></td>
</tr>
<tr>
<th>PixTV（商用）</th>
<th>Mixel（商用）</th>
</tr>
<tr>
<td><img src="./compare-studio-pixtv.jpg" alt="PixTV 商用ページ" /></td>
<td><img src="./compare-studio-mixel.jpg" alt="Mixel 商用ページ" /></td>
</tr>
</table>

[lobehub/lobehub-live2d-studio](https://github.com/lobehub/lobehub-live2d-studio) が暗色三欄（パラメータ / レイヤー / 物理、双击滑块可重置）。README / `NOTICE.md` は本リポジトリを「ライセンスファイルがないのでコードはコピーしていない」と書いている。誤りである。コードは [AGPL-3.0](../LICENSE)、アセットは [CC BY-NC-ND 4.0](./ASSETS_LICENSE.md)。その一文を直してほしい（[issue #1](https://github.com/lobehub/lobehub-live2d-studio/issues/1)）。

[PixTV — AI Live 2D](https://www.pixtv.ai/ai-live-2d) は **Pricing** 付き商用。三欄レイアウト、表情チップ、Parameters / Layers / Physics、**「Double-click a slider to reset it」**、smoothing **0.35** / gain **1.15**。

[Mixel Live2D Studio](https://mixel.games/tools/live2d) も商用（**Mixel Credits / AI Credits**）。Follow / Demo / Track / Manual を **Auto Show · Cursor · Face Track · Manual** にし、**60 FPS / レイヤー数** を載せている。MIT バッジを貼っても別 Studio ではない。

これは UI / UX / コピーの話である。このコードをネットワーク提供するなら [AGPL-3.0](../LICENSE)。キャラクター絵は [CC BY-NC-ND 4.0](./ASSETS_LICENSE.md) で商用 SaaS 不可。この Studio をラベルだけ変えて出すな。
