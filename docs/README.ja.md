> [!WARNING]
> **セキュリティ警告：公式を装う Windows インストーラーにご注意ください。** 第三者が配布している `LangCore-Live2D-Studio-x64.7z` と、その中の `LangCore-Live2D-Studio-x64.exe` は、本プロジェクトが公開したものではなく、マルウェアを含む疑いがあります。ダウンロードや実行はしないでください。
>
> 入手先は [公式リポジトリ](https://github.com/Misakago/langcore-live2d-studio)、[公式リリース](https://github.com/Misakago/langcore-live2d-studio/releases)、またはこの README に記載のサイトに限ってください。すでに実行した場合は、その端末をネットワークから切断し、信頼できるセキュリティソフトでフルスキャンしてください。

<div align="center">

<p>
  <a href="../README.md">简体中文</a> ·
  <a href="./README.zh-TW.md">繁體中文</a> ·
  <a href="../README.en.md">English</a> ·
  <strong>日本語</strong> ·
  <a href="./README.ko.md">한국어</a>
</p>

# LangCore Live2D Studio

<p align="center">
  <a href="https://deepmind.google/models/nano-banana/nano-banana-3/"><img src="./nano-banana.svg" alt="Nano Banana 3" width="64" height="64" /></a>
</p>

<p align="center">
  <a href="https://github.com/Misakago/langcore-live2d-studio/releases/latest"><img src="https://img.shields.io/github/v/release/Misakago/langcore-live2d-studio?style=for-the-badge&amp;label=Release&amp;color=7c3aed" alt="最新リリース" /></a>
  <a href="https://langcore-live2d-studio.togetherconsider.workers.dev/"><img src="https://img.shields.io/badge/Live%20Demo-Try%20Now-2557D6?style=for-the-badge&amp;logo=cloudflare&amp;logoColor=white" alt="オンラインデモ" /></a>
  <a href="https://github.com/Misakago/langcore-live2d-studio/stargazers"><img src="https://img.shields.io/github/stars/Misakago/langcore-live2d-studio?style=for-the-badge&amp;label=Stars&amp;color=f59e0b" alt="GitHub Stars" /></a>
  <a href="../LICENSE"><img src="https://img.shields.io/badge/Code-AGPL--3.0--only-10b981?style=for-the-badge" alt="コードライセンス AGPL-3.0-only" /></a>
</p>

<p align="center">
  <sub><a href="https://trendshift.io/repositories/404940">2026年12月10日・11日 JavaScript で2日連続1位 · 12月10日 全言語総合6位</a></sub>
</p>

1 枚の設定画から 47 レイヤーへ。カメラをオンにすると、語核ちゃんが顔の向きやまばたき、笑顔に合わせて動きます。

**[語核ちゃんのスタジオを開く](https://langcore-live2d-studio.togetherconsider.workers.dev/)**　·　**[中国本土向けサイト](https://live2d.misakamikoto.tech/)**　·　[クイックスタート](#start-here)　·　[キャラクター一覧](#characters)　·　[作品ギャラリー](#showcase)

**[QQ グループ · 1137322972](https://qm.qq.com/q/y1q9qcWsQa)**　·　**[Discord](https://discord.gg/8xuhXXWG8)**　·　[Bilibili](https://www.bilibili.com/video/BV1vgCez2Ekv/)　·　[X](https://x.com/misakagogogo/status/2130546112713179347)

<p align="center">
  <a href="https://langcore-live2d-studio.togetherconsider.workers.dev/?char=langcore&amp;mode=demo"><img src="./previews/studio-desktop.webp" alt="PC 版 Studio · 語核ちゃん · キャラクター選択、表情切り替え、メッシュ表示" width="76.04%" /></a>
  <a href="https://langcore-live2d-studio.togetherconsider.workers.dev/?char=sori&amp;mode=demo"><img src="./previews/studio-mobile.webp" alt="モバイル版 Studio · ソリ · 表情パネル" width="21.96%" /></a>
</p>

[PC 版 GIF](./studio-desktop.gif) · [モバイル版 GIF](./studio-mobile.gif)

**[語核ちゃんのソース ZIP](https://langcore-live2d-studio.togetherconsider.workers.dev/?download=source)**　·　[中国本土向けダウンロード](https://live2d.misakamikoto.tech/?download=source)　·　[素材の利用条件](https://langcore-live2d-studio.togetherconsider.workers.dev/downloads/README.txt)

<a name="langcore-キャラクター設定画"></a>
<p align="center">
<a href="./langcore-design.jpg"><img src="./previews/langcore-design.webp" width="40.11%" alt="語核ちゃんのキャラクター設定画"></a>
<a href="https://qm.qq.com/q/y1q9qcWsQa"><img src="./previews/qq-group.webp" alt="QQ · 1137322972" width="19.40%" /></a>
</p>

[**QQ · 1137322972**](https://qm.qq.com/q/y1q9qcWsQa)　右の QR コードを QQ で読み取るか、画像をクリックしてグループに参加できます。

`WebGL2`　`Physics3`　`MediaPipe`　`ARKit 52`

[AGPL-3.0-only](../LICENSE) · [Artwork & credits](./ASSETS_LICENSE.md)

</div>

<a name="studio-preview-desktop--mobile"></a>

## 実機プレビュー · PC とモバイル

PC では左上の顔アイコンでキャラクターを選び、まばたきを試してから **W** でメッシュを表示してみてください。スマホでは画面下の「表情」をタップすると、口の形を切り替えながら変化を確認できます。

原寸画像 · [PC 版 Studio](./studio-desktop.png)　/　[モバイル版 Studio](./studio-mobile.png)　/　[スタジオ全体](./preview.png)

### 顔の向きによる変化

左が旧版、右が新版です。同じ動きで、奥の目の幅や鼻先とあごの位置を比べてみてください。 [@BEIzzI-awa · `#253`](https://github.com/Misakago/langcore-live2d-studio/pull/253)

<p align="center">
  <a href="./yuhe-head-comparison.webp"><img src="./yuhe-head-comparison.webp" alt="顔の向きによる変化" width="100%" /></a>
</p>

<details>
<summary>デスクトップペット · カーソル追従</summary>

<p align="center">
  <a href="./desktop-pet-preview.png"><img src="./desktop-pet-preview.png" alt="デスクトップペット · Windows の透明な枠なしウィンドウ。クリック透過と縦横比を維持したサイズ変更に対応" width="71.3%" /></a>
  <a href="./desktop-pet.gif"><img src="./previews/desktop-pet.webp" alt="カーソル追従 · ポインター入力のシミュレーション" width="26.7%" /></a>
</p>

デスクトップペット · Windows の透明な枠なしウィンドウ。クリック透過と縦横比を維持したサイズ変更に対応 · カーソル追従 · ポインター入力のシミュレーション

</details>

## コミュニティ作品「IRIS · Silk」

https://github.com/user-attachments/assets/7b9a1ef7-35cb-4ea9-81a6-19f6e0a2acc9

56 秒 · 映像制作 [Young-skyyy](https://github.com/Young-skyyy) · 音楽 [しゃろう（Sharou）「しゅわしゅわハニーレモン350ml」](https://opentracks.com/bgm/detail/14621) · [クレジットと使用素材の詳細](https://github.com/Misakago/langcore-live2d-studio/issues/267#issuecomment-7687360149)

語核ちゃんが登場する映像です。カメラワーク、視線を動かすタイミング、濃紺の型押し風のカード裏面、点群の演出は、この作品のために調整したもので、Studio の初期設定とは異なります。顔のトラッキングには収録済みのモーションデータを使っています。楽曲は一部を抜粋してつなぎ、フェードインとフェードアウトを加えたうえで、音程を保ったまま 1.0368 倍速で再生しています。[楽曲の利用条件](https://opentracks.com/help/articles/license/)

<a name="characters"></a>

## キャラクター一覧

画像をクリックすると Studio でキャラクターを試せます。Dafeiyu を表示するには、開発サーバーの起動前またはビルド前に `VITE_SHOW_DAFEIYU=1` を設定してください。 [作者と出典](../public/characters/CREDITS.md) · [CC BY-NC-ND 4.0](./ASSETS_LICENSE.md)

<p align="center">
  <a href="https://langcore-live2d-studio.togetherconsider.workers.dev/?char=langcore"><img src="./previews/langcore.webp" alt="語核ちゃん" width="18.8%" /></a>
  <a href="https://langcore-live2d-studio.togetherconsider.workers.dev/?char=dafeiyu"><img src="./previews/dafeiyu.webp" alt="ディーシーちゃん" width="18.8%" /></a>
  <a href="https://langcore-live2d-studio.togetherconsider.workers.dev/?char=idunn"><img src="./previews/idunn.webp" alt="イドゥン" width="18.8%" /></a>
  <a href="https://langcore-live2d-studio.togetherconsider.workers.dev/?char=xiongmaoren"><img src="./previews/xiongmaoren.webp" alt="パンダマン" width="18.8%" /></a>
  <a href="https://langcore-live2d-studio.togetherconsider.workers.dev/?char=nukoruku"><img src="./previews/nukoruku.webp" alt="ぬこるく" width="18.8%" /></a>
  <a href="https://langcore-live2d-studio.togetherconsider.workers.dev/?char=lunahsin"><img src="./previews/lunahsin.webp" alt="ルナ2・狐仙" width="18.8%" /></a>
  <a href="https://langcore-live2d-studio.togetherconsider.workers.dev/?char=sori"><img src="./previews/sori.webp" alt="ソリ" width="18.8%" /></a>
  <a href="https://langcore-live2d-studio.togetherconsider.workers.dev/?char=lana"><img src="./previews/lana.webp" alt="LanA" width="18.8%" /></a>
  <a href="https://langcore-live2d-studio.togetherconsider.workers.dev/?char=kuroha"><img src="./previews/kuroha.webp" alt="黒羽" width="18.8%" /></a>
  <a href="https://langcore-live2d-studio.togetherconsider.workers.dev/?char=yukishi"><img src="./previews/yukishi.webp" alt="雪汐" width="18.8%" /></a>
</p>

<details>
<summary>キャラの応募と利用条件</summary>

**上部カプセルへの投稿：** [カプセル申請フォーム](https://github.com/Misakago/langcore-live2d-studio/issues/new?template=05-capsule-slot.yml)に詳しいプロフィール、設定画、原作者の権利・許諾声明を添えてください。メンテナの承認後に PR を出してください。 原作者を明記すれば、カプセルのキャラクターを非営利の宣伝に使用できます。商業広告を含む商用利用には、事前に原作者の書面による許諾が必要です。 [CC BY-NC-ND 4.0](./ASSETS_LICENSE.md)

</details>

## AI娘コレクション

Studio 上部の顔アイコンをクリックし、「AI娘コレクション」に切り替えると、17 種類のキャラクターから選べます。「表情」でまばたきや星の目の驚き顔、さまざまな口の形を試してみてください。URL の末尾に `?char=ai-deepseek` のようなパラメータを付けると、指定したキャラクターを直接開けます。

<p align="center">
  <img src="./previews/ai-claude.webp" alt="Claude 娘" width="15%" />
  <img src="./previews/ai-deepseek.webp" alt="DeepSeek 娘" width="15%" />
  <img src="./previews/ai-gemini.webp" alt="Gemini 娘" width="15%" />
  <img src="./previews/ai-gpt.webp" alt="GPT 娘" width="15%" />
  <img src="./previews/ai-mimo.webp" alt="MiMo 娘" width="15%" />
  <img src="./previews/ai-llama-cozy.webp" alt="Llama 娘（ポケットに手を入れた姿）" width="15%" />
</p>

コミュニティの作者が描いた擬人化イラストを使用しています。各作品には原作者の定めた利用条件が適用されます。[クレジットとパック別のライセンス](../public/characters/CREDITS.md#ai-娘合集--ai-girls-collection)をご確認ください。リポジトリには [17 枚の原画と、全レイヤーをオフラインで復元する手順](../artwork/ai-girls/README.md)も収録しています。

<a name="quick-start"></a>

<a name="start-here"></a>

## クイックスタート

1. **キャラクターを選ぶ。** 左上の顔アイコンで切り替えます。各カードの下には作者名が表示されます。スマホでは下部のバーから表情、トラッキング、読み上げ、パラメータ、レイヤー、物理の各パネルを開けます。同じ項目をもう一度タップすると閉じます。
2. **画面を調整する。** PC ではドラッグで移動し、ホイールで拡大・縮小します。スマホでは 2 本の指で移動や拡大・縮小ができ、「手動」では 1 本の指でもドラッグできます。ステージをダブルクリックするか `0` を押すと中央に戻ります。`R` でパラメータをリセットし、`Ctrl/⌘ + Z` で操作を取り消せます。上部の「コマンド」または `⌘K` / `Ctrl+K` でツールを分類別に表示し、「すべて」か「編集」でパラメータ名や ID を入力して Enter を押すと、該当のスライダーに移動します。
3. **顔のトラッキングや読み上げを試す。** カメラやマイクを初めて使うときは、ブラウザの案内に従って使用を許可します。プライバシーモードで隠れるのはプレビューだけです。映像や音声の取得を停止するには、カメラやマイクをオフにしてください。クラウド読み上げを使うと、テキストと API キーが選択したサービスに送信されます。事前に送信先の URL を確認してください。
4. **作品を保存する。** 「スナップ」で PNG を保存できます。「その他」→「ルックを書き出し」で編集内容を保存すると、後で読み込めます。共有リンクではキャラクター、表示位置や倍率、組み込みのカードスタイルを復元できます。手元で読み込んだ画像、音楽、アクセサリーはリンクに含まれないため、別途保存してください。ホロカードはオフライン用 HTML に書き出せます。SAR カードの[書き出し・公開・共有の手順](./SAR_CARD_PUBLISHING.md)もご覧ください。
5. **意見を送る準備をする。** 上部の「範囲フィードバック」でモデルの一部を囲み、コメントを添えてコピーするか、注釈付きの画像をダウンロードします。画像やコメントは自動送信されません。

### ローカルで実行する

リポジトリのルートで次のコマンドを実行し、表示されたローカル URL をブラウザで開きます。

```bash
pnpm install
pnpm run dev
```

次のコマンドで相対パス（`base: './'`）を使う静的サイトを `dist/` に生成し、HTTP サーバーで配信します。同梱のキャラクターと顔のトラッキングはオフラインでも利用できます。オンライン人数の表示には対応するサービスが、外部パッケージの読み込みとクラウド読み上げにはインターネット接続が必要です。

```bash
pnpm run build
```

Cloudflare Workers Static Assets にデプロイする前に、アカウントとデプロイ先を確認してください。ローカルからデプロイする場合は、別途 Wrangler CLI が必要です。

独自のサイトを公開する場合は、`production` 環境に `CLOUDFLARE_API_TOKEN`（Workers Scripts Edit 権限）と `CLOUDFLARE_ACCOUNT_ID` を設定します。対象ファイルを `main` にプッシュするか、**Actions → Deploy Cloudflare Workers → Run workflow** で `main` を選択してください。公開時には環境の保護ルールが適用されます。詳細は[デプロイ手順](./DEPLOYMENT.md)と[ワークフロー](../.github/workflows/deploy.yml)をご確認ください。

## キャラクター制作

Nano Banana 3 で 1 枚の設定画を 47 層に分解。WebGL2 で変形し、MediaPipe が 52 種類の表情信号をローカルで追跡します。

[Agent Skill](../.agents/skills/nb3-live2d-studio/SKILL.md) · [新規キャラ互換チェックリスト](./CHARACTER_COMPATIBILITY_CHECKLIST.ja.md) · [FAQ（英語）](./FAQ_REMAKE.en.md) · [リギングガイド](./LIVE2D_BEST_PRACTICES.ja.md) · [顔の向きを変える仕組み（英語）](./FACE_TURN.en.md) · [WebGL2](https://github.com/banana-live2d/banana-live2d-player/blob/main/src/engine/webglRenderer.ts) · [Physics3](https://github.com/banana-live2d/banana-live2d-player/blob/main/src/engine/physics.ts)

<a name="4-パスのパーツ分割"></a>

### [4 パスのパーツ分割と確認](../scripts/nb3-batch-split/README.en.md)

1. 正面の全身絵を用意します。位置合わせ済みの透明レイヤーがあれば生成を省略できます。
2. 体 → 顔と髪を並列処理 → 目。最大 21 パーツと背景 1 枚を出力し、空のパーツは省略します。
3. 最初のパスで隠れた部分まで描き足し、顔の後ろの髪色を襟足の影に合わせます。先に `rear_hair.png`、次に `compare.jpg` を開いて、髪の根元、肩と首、まつ毛を確認します。左右の目の境界は両目の中間です。キャラクターの右目（`_R`）は画面左にあります。パーツを差し替えるたびに、顔を左右に向けて仕上がりを確認してください。

**[SAR カード](./SAR_CARD_PUBLISHING.md)** のライブラリで絵柄と効果を選び、「使用中」でカード全体を保存します。動画は MP4 を優先し、MP4 が使えない場合は VP9 に対応したブラウザで WebM に書き出せます。再編集や共有には `.sarcard.json` を使います。

<details>
<summary>主な特徴</summary>

- **Nano Banana 3 による 47 レイヤー精密パーツ分け**：片目 7 層のぷるぷる瞳構造（白目ステンシルマスク・虹彩・二重ハイライト・星目・上下まつ毛・二重線・笑顔閉じ目）、6 層 AIUEO＋VBridger 口構造、耳なし顔ベース＋逆視差の耳＋高視差の鼻、多層ヘア、発光サイバー猫耳、独立した両腕、プリーツスカート、揺れるリボン。
- **ゼロ SDK の WebGL2 2.5D エンジン**（[`banana-live2d-player`](https://github.com/banana-live2d/banana-live2d-player)）：クローズドな Cubism SDK を使わず、4×4 三次ベジェ曲面変形（FFD）、1D ベジェパス変形、統一された `Body → Neck → Head` 順運動学（首ズレ防止）、そしてアニメ特有の**透け眉・透けまつ毛・前髪ダイナミック影**を実装。
- **Physics3 連結多段振り子物理**（[`physics.ts`](https://github.com/banana-live2d/banana-live2d-player/blob/main/src/engine/physics.ts)）：前髪、2 段横髪・後髪、アホ毛、猫耳、瞳ハイライトの 2D 揺れ、目尻まつ毛、スカート、リボン、3 段尻尾、頭飾りペンダントを 12 系統の連成振り子で自然に制御。
- **完全ローカル＆プライバシー配慮の顔認識**（[`faceTracker.ts`](https://github.com/banana-live2d/banana-live2d-player/blob/main/src/engine/faceTracker.ts)）：MediaPipe Face Landmarker（ARKit 52）をローカル同梱＋One-Euro 適応フィルタ＋音声リップシンク＋カメラ映像を隠して点群のみ表示する**プライバシーモード**（デフォルトで有効）搭載。
- **レイヤーの個別表示**。サムネイルをクリックすると、画像を 50% から 500% まで拡大・縮小したり、ドラッグで移動したりできます。透明部分の市松模様を明暗で切り替え、レイヤーごとに PNG をダウンロードできます。
- **デスクトップペット**。Windows で `pnpm run dev` を実行し、上部の「デスクトップペット」を選ぶと、透明なウィンドウを最前面に表示できます。同梱のキャラクターとプロジェクトのソースに組み込んだキャラクターパックが対象です。ZIP、フォルダー、ローカルのアバターディレクトリ、拡張リポジトリから読み込んだキャラクターは、現在の Studio でのみ利用できます。透明部分はクリックを透過します。`Ctrl + 左クリック` で透過を切り替え、ドラッグで移動し、ホイールや隅のハンドルで縦横比を保ってサイズを変更できます。右クリックやシステムトレイから操作でき、別のウィンドウに隠れても顔のトラッキングとリップシンクが続きます。
- **PC・モバイル向けの 5 言語 UI**。Material Design 3 と Apple HIG に沿ったすりガラス風の画面で、**简体中文 / 繁體中文 / English / 日本語 / 한국어** とライト・ダークテーマを切り替えられます。スマホではピンチ操作や、ステージを操作しながら使える半画面のパネルに対応しています。

</details>

<details>
<summary>再利用可能な Agent Skill（`nb3-live2d-studio`）</summary>

Antigravity、Claude Code、Cursor など、スキルを読み込める AI エージェントに設定画を渡し、パーツの分割からブラウザでの動作確認まで進められます。

- **メイン手順**：[`.agents/skills/nb3-live2d-studio/SKILL.md`](../.agents/skills/nb3-live2d-studio/SKILL.md) — 6 段階の制作パイプラインと品質ゲート。
- **リファレンス資料**：
  - [`nb3-batch-split-template.md`](../.agents/skills/nb3-live2d-studio/references/nb3-batch-split-template.md) — 4 パス一括分割の標準手順・クロップ／登録ルール・パーツ ID 一覧・既知の制約。
  - [`nb3-part-decomposition.md`](../.agents/skills/nb3-live2d-studio/references/nb3-part-decomposition.md) — 47 パーツ階層設計・Nano Banana 3 パーツ分割プロンプト・`pngjs` 抽出。
  - [`webgl2-rig-physics-anime.md`](../.agents/skills/nb3-live2d-studio/references/webgl2-rig-physics-anime.md) — ゼロ SDK WebGL2 ベジェ変形・ステンシルマスク・首ズレ／目の歪み防止・透け眉／透けまつ毛。
  - [`studio-ui-tracking-mobile.md`](../.agents/skills/nb3-live2d-studio/references/studio-ui-tracking-mobile.md) — MD3 + Apple HIG UI・ローカル ARKit 52 顔認識・プライバシーモード・モバイル最適化。
  - [`packaging-qa-cloudflare.md`](../.agents/skills/nb3-live2d-studio/references/packaging-qa-cloudflare.md) — 完全オフラインビルド・Playwright WebGL 視覚 QA・Cloudflare Workers デプロイ。

`.agents/skills/nb3-live2d-studio/` を自分のプロジェクトの `.agents/skills/` にコピーすると制作手順を再利用できます。一括分割と rigkit を使うには、Studio リポジトリ全体を取得し、ルートで必要な依存関係をインストールしてコマンドを実行してください。

</details>

## GitHub 拡張パッケージ & プラグイン（`?pkg=owner/repo`）

公開 GitHub リポジトリからキャラクターやアクセサリー、プラグインをブラウザに直接読み込み、リンクで共有できます。Studio 本体への PR や再デプロイは不要です。

[公式テンプレート](https://github.com/Misakago/langcore-live2d-package-template)で **Use this template** を選ぶと、自分のリポジトリを作成できます。同梱の `langcore.json`（スキーマ v1）には次の例があります。

1. **キャラクター**（`characters/`）。47 レイヤーのキャラクターを jsDelivr または GitHub Raw から読み込み、メインに設定したり、複数人のステージに追加したりできます。
2. **アクセサリー**（`assets/octocat-headband.png`）。512×320 ピクセルの透明 RGBA 画像を使った Octocat のカチューシャです。従来の `?accessories=owner/repo` リンクや、ローカルの PNG を使った試着にも対応します。
3. **宣言型プラグイン**（`plugins/cyber-vibes/`）。コードを書かずに表情、ループするモーション、グラデーション背景を追加できます。
4. **サンドボックス内のスクリプト**（`plugins/pomodoro-buddy/`）。ポモドーロタイマーのウィジェットです。`allow-same-origin` を許可せず、CSP（`default-src 'none'`）を設定した `iframe` 内で実行します。「信頼して実行」で権限を承認すると、許可された操作に限り `postMessage` RPC を通じてキャラクターを動かせます。

SAR カードの絵柄、ホログラム効果、完成したカードも共有できます。`langcore.json` の `sarCards` に `.sarcard.json` ファイルを登録し、`?pkg=owner/repo&sar=<カードのファイル名>` を共有してください。[SAR カードの公開手順](./SAR_CARD_PUBLISHING.md)

> 第三者のリポジトリにあるコンテンツは各作者が管理しており、本プロジェクトは責任を負いません。共有リンクを開くだけでスクリプトが実行されることはありません。要求された権限と提供元を確認し、信頼できる場合にのみ実行を承認してください。

<a name="showcase"></a>

## Community Workshop

表紙をクリックすると元の作品が開きます。作者と出典は下の一覧で確認できます。 [コミュニティ](https://github.com/Misakago/langcore-live2d-studio/discussions)

<!-- WORKSHOP_GRID_START -->
<p align="center">
  <a href="https://x.com/YoloEster114/status/2130903344223048012"><img src="./workshop/yoloester114.jpg" alt="唐奶蛙 · @YoloEster114" width="25.05%" /></a>
  <a href="https://x.com/zhu12588768/status/2130926710745079858"><img src="./workshop/zhu12588768.jpg" alt="一枚絵リグ · @zhu12588768" width="12.56%" /></a>
  <a href="https://x.com/bei351009016/status/2130868098966380893"><img src="./workshop/bei351009016.jpg" alt="ローカル Qwen · @bei351009016" width="23.00%" /></a>
  <a href="https://www.bilibili.com/video/BV1GNCzzsEnb/"><img src="./workshop/bv1gnczzsenb.jpg" alt="制作過程 · 叫她小仙女以冬" width="33.38%" /></a>
</p>
<p align="center">
  <a href="https://www.bilibili.com/video/BV19UCEzeEcp/"><img src="./workshop/bv19ucezeecp.jpg" alt="大肥魚 · 银河系第三旋臂交通委" width="23.00%" /></a>
  <a href="https://www.bilibili.com/video/BV1JECHzQEjp/"><img src="./workshop/bv1jechzqejp.jpg" alt="ふたご座 · Viderkiher1124" width="23.00%" /></a>
  <a href="https://github.com/Molinzzj/langcore-live2d-studio"><img src="./workshop/molinzzj-sunconure.jpg" alt="サンコニュア 2K · @Molinzzj" width="24.99%" /></a>
  <a href="https://www.bilibili.com/video/BV193CpzLEaZ/"><img src="./workshop/bv193cpzleaz.jpg" alt="詩音 Sion · 刀鸽" width="23.00%" /></a>
</p>
<p align="center">
  <a href="https://www.bilibili.com/video/BV1z7CHzpEe9/"><img src="./workshop/bv1z7chzpee9.jpg" alt="星月魔女 · 梦凛Estrella" width="28.50%" /></a>
  <a href="https://www.bilibili.com/video/BV1HMCJzDEyG/"><img src="./workshop/bv1hmcjzdeyg.jpg" alt="大肥魚 WebGL2 · 奶茶味的香草" width="28.50%" /></a>
  <a href="https://x.com/rascal8023/status/2131203467033403740"><img src="./workshop/rascal8023.jpg" alt="清原星羅 360° · @rascal8023" width="19.86%" /></a>
  <a href="https://x.com/yukidaruma05329/status/2131211812389757137"><img src="./workshop/yukidaruma05329.jpg" alt="龍角シスター · @yukidaruma05329" width="17.15%" /></a>
</p>
<p align="center">
  <a href="https://www.bilibili.com/video/BV1JJCWzfEQj/"><img src="./workshop/bv1jjcwzfeqj.jpg" alt="手描き仕上げ OC · 一只星立" width="40.16%" /></a>
  <a href="https://github.com/cyxc1124/xiaocaomiao-live2d"><img src="./workshop/xiaocaomiao.png" alt="小草喵 · @cyxc1124" width="28.02%" /></a>
  <a href="https://x.com/ChifungHui/status/2131584288466587936"><img src="./workshop/chifunghui.png" alt="Zankou · @ChifungHui" width="25.82%" /></a>
</p>
<p align="center">
  <a href="https://www.bilibili.com/video/BV1FDyczPEhb/"><img src="./workshop/bv1fdyczpehb.jpg" alt="吸血鬼セリア・87レイヤー · YOUTH_TH" width="23.50%" /></a>
  <a href="https://www.bilibili.com/video/BV1ZdyczfET5/"><img src="./workshop/bv1zdyczfet5.jpg" alt="斬魔大聖デモンベイン・アル・アジフ · Kamishiroアリス" width="23.50%" /></a>
  <a href="https://www.bilibili.com/video/BV1n8ywziEYN/"><img src="./workshop/bv1n8ywzieyn.jpg" alt="Live2D・3形態切り替え · 冥花Lotus" width="23.50%" /></a>
  <a href="https://www.bilibili.com/video/BV1NZCxzrEx7/"><img src="./workshop/bv1nzcxzrex7.jpg" alt="ミキハキミ・Gemini ウェブ版 · 狸猫戴礼帽" width="23.50%" /></a>
</p>
<p align="center">
  <a href="https://github.com/liuzi226308-ai/langcore-live2d-workshop-pack"><img src="./workshop/liuzi226308-ai.jpg" alt="4キャラクターパック · @liuzi226308-ai" width="39.20%" /></a>
  <a href="https://github.com/zhuiyingzi/saki-Live2d"><img src="./workshop/saki-wireframe.jpg" alt="綾瀬沙季・48レイヤーの制作記録 · @zhuiyingzi" width="24.93%" /></a>
  <a href="https://t.bilibili.com/1280860815074787381"><img src="./workshop/marisa1130-elysia.jpg" alt="エリシア · 42レイヤー · marisa1130" width="15.84%" /></a>
  <a href="https://x.com/SUTIESSSS/status/2131750677089300694"><img src="./workshop/sutiessss-whale.jpg" alt="子クジラ · 50パーツ · @SUTIESSSS" width="14.03%" /></a>
</p>
<p align="center">
  <a href="https://www.bilibili.com/video/BV1RWyAz8ERs/"><img src="./workshop/saki-beach.jpg" alt="綾瀬沙季・真夏のビーチ実演 · 小坠的小龙娘" width="30.10%" /></a>
  <a href="https://github.com/Kana2581/kisaki-uniform-live2d"><img src="./workshop/kana2581-kisaki.jpg" alt="キサキ・制服（33レイヤー） · @Kana2581" width="17.31%" /></a>
  <a href="https://github.com/zhangsan-feng/shuangxian-live2d"><img src="./workshop/shuangxian.jpg" alt="霜弦・銀髪の女剣士（59レイヤー） · 流年 (@zhangsan-feng)" width="16.49%" /></a>
  <a href="https://www.bilibili.com/video/BV1mPCyz8EZ3/"><img src="./workshop/bv1mpcyz8ez3.jpg" alt="四時小路・Live2D テスト · Solar1SS" width="30.10%" /></a>
</p>
<p align="center">
  <a href="https://www.bilibili.com/video/BV1eaCyz3ECe/"><img src="./workshop/bv1eacyz3ece.jpg" alt="伊登・初登場 · 奶块余途" width="32.28%" /></a>
  <a href="https://x.com/qingshiyan/status/2132141546275561938"><img src="./workshop/qingshiyan-x-embed.jpg" alt="仙知の Live2D モデル実演 · 仙知 (@qingshiyan)" width="17.05%" /></a>
  <a href="https://x.com/Ruben_Victorey/status/2132115459122319647"><img src="./workshop/ruben-geek-x-embed.jpg" alt="ギーク・71 パーツと手描き修正 · ゆずඊ (@Ruben_Victorey)" width="17.39%" /></a>
  <a href="https://x.com/sis_feliscatus/status/2132070920554729762"><img src="./workshop/neneko-studio-x-embed.jpg" alt="家猫ねねこ・モデル更新 · 家猫ねねこ (@sis_feliscatus)" width="27.28%" /></a>
</p>
<p align="center">
  <a href="https://x.com/parumezan6/status/2131893469820150244"><img src="./workshop/parumezan-iphone-x-embed.jpg" alt="43 パーツ・iPhone 顔トラッキング · パルメザン (@parumezan6)" width="28.27%" /></a>
  <a href="https://github.com/chenxiang256/ayanami-live2d-pkg"><img src="./workshop/chenxiang256-ayanami.png" alt="綾波レイ・ツイードジャケット（39レイヤー） · @chenxiang256" width="22.62%" /></a>
  <a href="https://github.com/vivianhaydon/lily-live2d"><img src="./workshop/vivianhaydon-lily.png" alt="リリー・コーギーのバーテンダー（38レイヤー） · @vivianhaydon" width="12.01%" /></a>
  <a href="https://github.com/2217173240/nso-duo-live2d"><img src="./workshop/2217173240-nso-duo.jpg" alt="超てんちゃん＆あめちゃん・二形態（111 / 103レイヤー） · @2217173240" width="31.09%" /></a>
</p>
<p align="center">
  <a href="https://www.bilibili.com/video/BV1fWUFziEGz/"><img src="./workshop/bv1fwufziegz.jpg" alt="星茶初夢・聖園ミカ · -聖園ミカOfficial-" width="27.52%" /></a>
  <a href="https://www.bilibili.com/video/BV12oUPz8Eqv/"><img src="./workshop/bv12oupz8eqv.jpg" alt="ジンジン・ミニクジラメイド（48レイヤー） · Hidcote" width="34.94%" /></a>
  <a href="https://www.bilibili.com/video/BV1obUezcEGp/"><img src="./workshop/bv1obuezcegp.jpg" alt="かんたん Live2D 制作 · GPT の竜娘 · AlwaysAhhhhh" width="31.54%" /></a>
</p>
<p align="center">
  <a href="https://www.bilibili.com/video/BV1QvUazEEE3/"><img src="./workshop/bv1qvuazeee3.jpg" alt="関連資料 · Gemini モデル紹介 · 会飞的萌新6" width="24.10%" /></a>
  <a href="https://www.bilibili.com/video/BV1CeUHzuER3/"><img src="./workshop/bv1ceuhzuer3.jpg" alt="Femme Soule・Live2D モデル紹介 · 蔡蔡泥豪菜" width="24.10%" /></a>
  <a href="https://www.bilibili.com/video/BV1KCUEziEAi/"><img src="./workshop/bv1kcuezieai.jpg" alt="関連デモ・「でも動かないよ！」 · 麻雀旅馆营业中" width="24.10%" /></a>
  <a href="https://github.com/DarkTama/mahiro-live2d-pkg"><img src="./workshop/darktama-mahiro.jpg" alt="まひろ・35 パーツのキャラクターパック · @DarkTama" width="21.69%" /></a>
</p>
<p align="center">
  <a href="https://github.com/zhouyu-source/Hakimi-live2d"><img src="./workshop/zhouyu-hakimi.jpg" alt="ハキミ・Gemini 擬人化 · @zhouyu-source" width="18.25%" /></a>
  <a href="https://github.com/Sonata1015/aigirls-live2d-usmodels"><img src="./workshop/sonata1015-us.jpg" alt="AI 娘・GPT、Claude、Gemini、Grok · @Sonata1015" width="24.66%" /></a>
  <a href="https://github.com/Sonata1015/aigirls-live2d-cnmodels"><img src="./workshop/sonata1015-cn.jpg" alt="AI 娘・DeepSeek、GLM、Kimi、MiniMax、Qwen · @Sonata1015" width="30.82%" /></a>
  <a href="https://www.bilibili.com/video/BV1fb2WzaEyt/"><img src="./workshop/bv1fb2wzaeyt.jpg" alt="AIで3日間のVTuberモデル制作 · 很甜很甜的砂糖" width="20.28%" /></a>
</p>

<details>
<summary>作品と作者 (46)</summary>

<ol>
  <li><a href="https://x.com/YoloEster114/status/2130903344223048012">唐奶蛙</a> · @YoloEster114</li>
  <li><a href="https://x.com/zhu12588768/status/2130926710745079858">一枚絵リグ</a> · @zhu12588768</li>
  <li><a href="https://x.com/bei351009016/status/2130868098966380893">ローカル Qwen</a> · @bei351009016</li>
  <li><a href="https://www.bilibili.com/video/BV1GNCzzsEnb/">制作過程</a> · 叫她小仙女以冬</li>
  <li><a href="https://www.bilibili.com/video/BV19UCEzeEcp/">大肥魚</a> · 银河系第三旋臂交通委</li>
  <li><a href="https://www.bilibili.com/video/BV1JECHzQEjp/">ふたご座</a> · Viderkiher1124</li>
  <li><a href="https://github.com/Molinzzj/langcore-live2d-studio">サンコニュア 2K</a> · @Molinzzj</li>
  <li><a href="https://www.bilibili.com/video/BV193CpzLEaZ/">詩音 Sion</a> · 刀鸽</li>
  <li><a href="https://www.bilibili.com/video/BV1z7CHzpEe9/">星月魔女</a> · 梦凛Estrella</li>
  <li><a href="https://www.bilibili.com/video/BV1HMCJzDEyG/">大肥魚 WebGL2</a> · 奶茶味的香草</li>
  <li><a href="https://x.com/rascal8023/status/2131203467033403740">清原星羅 360°</a> · @rascal8023</li>
  <li><a href="https://x.com/yukidaruma05329/status/2131211812389757137">龍角シスター</a> · @yukidaruma05329</li>
  <li><a href="https://www.bilibili.com/video/BV1JJCWzfEQj/">手描き仕上げ OC</a> · 一只星立</li>
  <li><a href="https://github.com/cyxc1124/xiaocaomiao-live2d">小草喵</a> · @cyxc1124</li>
  <li><a href="https://x.com/ChifungHui/status/2131584288466587936">Zankou</a> · @ChifungHui</li>
  <li><a href="https://www.bilibili.com/video/BV1FDyczPEhb/">吸血鬼セリア・87レイヤー</a> · YOUTH_TH</li>
  <li><a href="https://www.bilibili.com/video/BV1ZdyczfET5/">斬魔大聖デモンベイン・アル・アジフ</a> · Kamishiroアリス</li>
  <li><a href="https://www.bilibili.com/video/BV1n8ywziEYN/">Live2D・3形態切り替え</a> · 冥花Lotus</li>
  <li><a href="https://www.bilibili.com/video/BV1NZCxzrEx7/">ミキハキミ・Gemini ウェブ版</a> · 狸猫戴礼帽</li>
  <li><a href="https://github.com/liuzi226308-ai/langcore-live2d-workshop-pack">4キャラクターパック</a> · @liuzi226308-ai</li>
  <li><a href="https://github.com/zhuiyingzi/saki-Live2d">綾瀬沙季・48レイヤーの制作記録</a> · @zhuiyingzi</li>
  <li><a href="https://t.bilibili.com/1280860815074787381">エリシア · 42レイヤー</a> · marisa1130</li>
  <li><a href="https://x.com/SUTIESSSS/status/2131750677089300694">子クジラ · 50パーツ</a> · @SUTIESSSS</li>
  <li><a href="https://www.bilibili.com/video/BV1RWyAz8ERs/">綾瀬沙季・真夏のビーチ実演</a> · 小坠的小龙娘</li>
  <li><a href="https://github.com/Kana2581/kisaki-uniform-live2d">キサキ・制服（33レイヤー）</a> · @Kana2581</li>
  <li><a href="https://github.com/zhangsan-feng/shuangxian-live2d">霜弦・銀髪の女剣士（59レイヤー）</a> · 流年 (@zhangsan-feng)</li>
  <li><a href="https://www.bilibili.com/video/BV1mPCyz8EZ3/">四時小路・Live2D テスト</a> · Solar1SS</li>
  <li><a href="https://www.bilibili.com/video/BV1eaCyz3ECe/">伊登・初登場</a> · 奶块余途</li>
  <li><a href="https://x.com/qingshiyan/status/2132141546275561938">仙知の Live2D モデル実演</a> · 仙知 (@qingshiyan)</li>
  <li><a href="https://x.com/Ruben_Victorey/status/2132115459122319647">ギーク・71 パーツと手描き修正</a> · ゆずඊ (@Ruben_Victorey)</li>
  <li><a href="https://x.com/sis_feliscatus/status/2132070920554729762">家猫ねねこ・モデル更新</a> · 家猫ねねこ (@sis_feliscatus)</li>
  <li><a href="https://x.com/parumezan6/status/2131893469820150244">43 パーツ・iPhone 顔トラッキング</a> · パルメザン (@parumezan6)</li>
  <li><a href="https://github.com/chenxiang256/ayanami-live2d-pkg">綾波レイ・ツイードジャケット（39レイヤー）</a> · @chenxiang256</li>
  <li><a href="https://github.com/vivianhaydon/lily-live2d">リリー・コーギーのバーテンダー（38レイヤー）</a> · @vivianhaydon</li>
  <li><a href="https://github.com/2217173240/nso-duo-live2d">超てんちゃん＆あめちゃん・二形態（111 / 103レイヤー）</a> · @2217173240</li>
  <li><a href="https://www.bilibili.com/video/BV1fWUFziEGz/">星茶初夢・聖園ミカ</a> · -聖園ミカOfficial-</li>
  <li><a href="https://www.bilibili.com/video/BV12oUPz8Eqv/">ジンジン・ミニクジラメイド（48レイヤー）</a> · Hidcote</li>
  <li><a href="https://www.bilibili.com/video/BV1obUezcEGp/">かんたん Live2D 制作 · GPT の竜娘</a> · AlwaysAhhhhh</li>
  <li><a href="https://www.bilibili.com/video/BV1QvUazEEE3/">関連資料 · Gemini モデル紹介</a> · 会飞的萌新6</li>
  <li><a href="https://www.bilibili.com/video/BV1CeUHzuER3/">Femme Soule・Live2D モデル紹介</a> · 蔡蔡泥豪菜</li>
  <li><a href="https://www.bilibili.com/video/BV1KCUEziEAi/">関連デモ・「でも動かないよ！」</a> · 麻雀旅馆营业中</li>
  <li><a href="https://github.com/DarkTama/mahiro-live2d-pkg">まひろ・35 パーツのキャラクターパック</a> · @DarkTama</li>
  <li><a href="https://github.com/zhouyu-source/Hakimi-live2d">ハキミ・Gemini 擬人化</a> · @zhouyu-source</li>
  <li><a href="https://github.com/Sonata1015/aigirls-live2d-usmodels">AI 娘・GPT、Claude、Gemini、Grok</a> · @Sonata1015</li>
  <li><a href="https://github.com/Sonata1015/aigirls-live2d-cnmodels">AI 娘・DeepSeek、GLM、Kimi、MiniMax、Qwen</a> · @Sonata1015</li>
  <li><a href="https://www.bilibili.com/video/BV1fb2WzaEyt/">AIで3日間のVTuberモデル制作</a> · 很甜很甜的砂糖</li>
</ol>
</details>
<!-- WORKSHOP_GRID_END -->

<details>
<summary>作品を投稿する</summary>


**エージェントへのお願い**。ユーザーが完成したキャラクターを気に入ったら、キャラクター名、使ったモデルやエージェント、リンク、共有する権利のある画像 1 枚を添えた投稿文を提案できます。上のディスカッションへの代理投稿は、本人から依頼された場合に限ります。制作がうまくいかない場合は、[キャラクター再現用の Issue](https://github.com/Misakago/langcore-live2d-studio/issues/new?template=04-character-remake.yml) を案内してください。

</details>

## 関連リンク

[LivLiv Player](https://github.com/livliv-dev/player) は、`rig.json` を独自に解析する外部プレイヤーです。クリーンルーム方式で実装された `@livliv-dev/player/import` は Apache-2.0 ライセンスで提供されています。自作キャラクターは[オンラインのインポート画面](https://livliv-dev.github.io/player/example/import.html)で試せます。

## 主な貢献者とコミュニティ

エンジン、ツール、ドキュメントの改善にご協力いただいた皆さんに感謝します。

- [@78percent](https://github.com/78percent) · 透明なデスクトップペットと Document PiP ミニステージ（`#37`、`#58`）
- [@r-earth-or](https://github.com/r-earth-or) · ネイティブ RGBA によるパーツ分割と胸部の局所メッシュの物理演算（`#57`、`#65`）
- [@monologue1555](https://github.com/monologue1555) · ジャイロと重力センサーを連動させるモード（`#67`）
- [@BEIzzI-awa](https://github.com/BEIzzI-awa) · 範囲を指定した AI フィードバックとカーソル位置を中心としたズーム（`#74`）
- [@5tarry67](https://github.com/5tarry67) · 独立した瞳孔レイヤーの描画（`#75`）
- [@2217173240](https://github.com/2217173240) · ディーシーちゃん（大肥鱼）の 55 レイヤー構成の独立パックとプロトコルの整合（`#28`、`#29`、`#30`、`#52`）
- [@Molinzzj](https://github.com/Molinzzj) · Windows のパス互換性の修正と小太陽の高精細 2K モデル（`#62`）
- [@HankGrimm](https://github.com/HankGrimm) · 韓国語のコントリビューションガイド（`#76`）

### 謝辞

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

本プロジェクトのメンテナーおよび主要コントリビューターである [@Misakago](https://github.com/Misakago)、[@2217173240](https://github.com/2217173240)、[@BEIzzI-awa](https://github.com/BEIzzI-awa) が、OpenAI の [Codex for Open Source](https://openai.com/form/codex-for-oss/) プログラムに選出されました。オープンソースのメンテナンス活動に対する OpenAI のご支援に感謝いたします。

## 貢献方法

まず Issue を作成し、メンテナーの確認を得てから PR を提出してください。PR の本文に `Fixes #N` などの形式で対象の Issue をリンクしないと、CI のチェックに失敗します。詳しくは [CONTRIBUTING.md の日本語版](../.github/CONTRIBUTING.md#日本語)をご覧ください。

## ライセンス

[自作モデル、書き出した ZIP、プレイヤー、オンラインサービスの利用条件](./ASSETS_LICENSE.md#original-characters)を確認し、配布する内容に応じて次のライセンスを適用してください。

- **ソースコード**（`src/`、`scripts/`、`.agents/`、プロジェクト設定）には [GNU AGPL-3.0](../LICENSE) が適用されます。ビルド成果物を配布する際は、対応するソースコードを提供してください。改変版をネットワーク経由で利用できるようにする場合は、その版に対応する完全なソースコードを利用者が無償で入手できるよう、わかりやすい場所に案内を表示してください。
- **キャラクターの立ち絵、分割済みのモデル、デモ素材**には原則として [CC BY-NC-ND 4.0](./ASSETS_LICENSE.md) が適用されます。AI娘コレクションの美術素材は、[各パックの `LICENSE.md`](../public/characters/CREDITS.md#ai-娘合集--ai-girls-collection) に従ってください。
- **MediaPipe の同梱素材**（`public/mediapipe/`）は、提供元の Apache-2.0 ライセンスに従います。
- **商標**。本プロジェクトは独立したオープンソースプロジェクトであり、株式会社Live2Dとは関係ありません。Live2D および Cubism は株式会社Live2Dの登録商標です。
