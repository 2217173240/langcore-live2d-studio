# Assets & Media License / 美术与模型资产协议

Copyright (c) 2026 Misakago / LangCore Live2D Studio Contributors. All Rights Reserved where applicable.

This repository uses a **Dual-Scope Licensing Model** that separates **Source Code** from **Character Artwork, Model Assets, and Brand Media**.

---

## 1. Source Code (`LICENSE`)

All source code, WebGL2 rendering engine, physics simulation, face-tracking integration, build scripts, and Agent Skills (including but not limited to `src/`, `scripts/`, `.agents/`, `index.html`, and configuration files) are licensed under the **GNU Affero General Public License v3.0 (AGPL-3.0)**. See [`../LICENSE`](../LICENSE) for the full text.

- If you run a modified version of this software as a **network service / hosted SaaS** (commercial or non-commercial), AGPL-3.0 requires you to make the complete corresponding source code of your modified version available to users.
- **Commercial Dual License**: If you wish to embed this software into a closed-source commercial product or operate a proprietary SaaS without open-sourcing your modifications under AGPL-3.0, please contact the maintainers to obtain a commercial license.

---

## 2. Character Artwork, Live2D Parts & Showcase Media (`CC BY-NC-ND 4.0`)

The following visual, character, and demonstration assets are **excluded from AGPL-3.0** and are licensed separately under **Creative Commons Attribution-NonCommercial-NoDerivatives 4.0 International (CC BY-NC-ND 4.0)** (<https://creativecommons.org/licenses/by-nc-nd/4.0/>):

- `public/model/parts/**` (character layered PNG parts)
- `public/model/rig.json` (character-specific rig configuration)
- `public/characters/**` (standalone character pack layered PNG parts, portraits, and `rig.json` manifests, unless explicitly marked otherwise inside that character pack directory). See [community credits](../public/characters/CREDITS.md)
  - **AI Girls collection / AI 娘合集**. The [originals](../artwork/ai-girls/README.md) and each corresponding pack in `public/characters/ai-*/` follow the creator terms in the individual `LICENSE.md` files. DeepSeek uses CC BY-NC-SA 4.0. MiMo uses the author's CC BY-NC declaration without a specified version. Other ZipZipPipe illustrations follow the author's sharing statement. See the [credits and sources](../public/characters/CREDITS.md#ai-娘合集--ai-girls-collection).
- `docs/hero-banner.jpg`, `docs/demo-preview.gif`, `docs/studio-desktop.png`, `docs/studio-mobile.png`
- Any future community/official character showcase assets placed under `presets/**` or `gallery/**` (unless explicitly marked otherwise inside that preset directory)

**What this means / 这意味着：**
- ✅ **Allowed / 允许**：Personal learning, non-commercial research, local testing, and sharing with attribution (个人学习、非商业研究、本地运行测试与署名展示).
- ❌ **Not Allowed / 禁止**：Using the included character designs, layered PNGs, or brand showcase images in commercial products, paid SaaS offerings, merchandise, or redistributing modified character art without explicit written permission (未经书面授权，禁止将仓库内角色立绘、拆分层素材或演示图用于任何商业产品、收费 SaaS、周边售卖或分发修改后的角色美术).

---

## Character capsule promotion / 角色胶囊宣传授权

**非商业宣传**可使用胶囊角色，例如在项目介绍、社交媒体帖子或演示视频中展示角色。请按角色包的许可保留原作者署名、来源和许可链接，遵守禁止分发改编作品等条款。

**商业使用**须事先取得原作者针对该用途的书面授权，包括商业广告、付费推广、商业产品和周边销售。若相关权利由其他权利人持有，还须取得其许可。收录角色、批准投稿或取得代码商用许可均不代表获得角色商用授权。

请通过[角色署名与投稿记录](../public/characters/CREDITS.md)查找原作者。已收录角色仍按各角色包原有授权使用。

**Non-commercial promotion** may feature capsule characters in project introductions, social posts and demo videos. Credit the original creator, link to the source and license, and follow the pack terms, including the restriction on sharing adaptations.

**Commercial use** requires prior written permission from the original creator for the intended use. This includes commercial advertising, paid promotions, commercial products and merchandise. Obtain permission from any other relevant rights holders as well. Inclusion in Studio, submission approval and a commercial code license do not grant commercial rights to character art.

See [character credits and submissions](../public/characters/CREDITS.md) to find the creator. Existing packs retain their original permissions.

---

## 3. Trademarks & Brand Identity

Names, logos, and brand marks of **LangCore (语核科技)** and **Noumi** remain the exclusive property of their respective owners (**All Rights Reserved**). Neither the AGPL-3.0 code license nor the CC BY-NC-ND 4.0 asset license grants any trademark rights.

---

## 4. Third-Party Components

Third-party binaries and models bundled for offline execution retain their original upstream licenses:

- `public/mediapipe/**` (Google MediaPipe Face Landmarker model and WASM runtime): **Apache License 2.0**.
