# Assets & Media License

Copyright (c) 2026 Misakago / LangCore Live2D Studio Contributors. All Rights Reserved where applicable.

This repository uses a **Dual-Scope Licensing Model** that separates **Source Code** from **Character Artwork, Model Assets, and Brand Media**.

## Original characters

**Can I sell my own model or use it in a monetized stream?** Yes, as far as Studio's licenses are concerned, if you control the rights to the art and new rig data and have used no bundled artwork, rig data or code in that deliverable. You can take commissions and choose your own terms for those files. Using Studio or saving a pack in your local `public/characters/<id>/` does not change its license. [AGPL §2](../LICENSE#L142-L151) looks at what the output contains. Check any third-party inputs and agreements separately.

| Deliverable | What to include |
|---|---|
| Independent model | Your original PNGs and newly created rig data, your own `LICENSE.md` and any required credits. Match the license field in `pack.json` to your terms. |
| Official capsule submission | Follow the [application](../.github/ISSUE_TEMPLATE/05-capsule-slot.yml) and wait for approval. The standard submission includes CC BY-NC-ND 4.0 distribution, original creator credit and permission for credited non-commercial promotion. Check [individual terms](../public/characters/CREDITS.md) for exceptions. Workshop attribution is separate. |
| Complete VTube Studio export ZIP | Keep the Studio helpers and instructions in source form, including `get-vts-kit.py`, `AGENTS.md`, `CLAUDE.md` and `PROMPT.md`, with `STUDIO-NOTICE.md` and `licenses/AGPL-3.0.txt`. Add the model's own terms. Preserve applicable notices and identify changes and dates if you modify the helpers. The separately downloaded [conversion kit](https://github.com/BEIzzI-awa/langcore-vts-kit) has its own license. |
| Player or renderer, including a browser build | The Studio code is AGPL-3.0-only. Keep the license, copyright and warranty notices. For source copies follow [§§4–5](../LICENSE#L183-L232). For compiled or bundled code, provide [Corresponding Source](../LICENSE#L100-L140) for the exact build under [§6](../LICENSE#L233-L277), including the source and scripts needed to build and install it. For a download, one option is equivalent access to that source alongside the build at no extra charge. This applies to unmodified builds too. |
| Modified runtime or hosted Studio | Distribute covered modifications under the AGPL with change notices and dates. For a modified version supporting remote interaction, prominently offer all remote users free network access to the complete corresponding source of the running version under [§13](../LICENSE#L540-L549). A link to an unrelated upstream revision cannot supply local changes. |

**Can I take commissions or run a monetized stream with my own character?** As far as this project's licenses are concerned, if you control the rights to the artwork, the parts and the new rig data, and the deliverable uses none of the repository's bundled artwork, rig data or code, you are free to set the license and pricing of these original files. Using the `public/characters/<id>/` directory on your own machine does not change the license automatically. Third-party assets and terms of service must be checked separately.

Independent packs should include their own license. Capsule submissions must confirm credit and distribution scope in the application form. When delivering a complete export ZIP, keep the helper scripts, instructions and bundled code license. If you deliver a player or engine, provide the source code and build scripts for that version as described in the table above. A modified version that offers network interaction must prominently offer remote users free access to the corresponding source.

---

## 1. Source Code (`LICENSE`)

All source code, WebGL2 rendering engine, physics simulation, face-tracking integration, build scripts, and Agent Skills (including but not limited to `src/`, `scripts/`, `.agents/`, `index.html`, and configuration files) are licensed under the **GNU Affero General Public License v3.0 (AGPL-3.0)**. See [`../LICENSE`](../LICENSE) for the full text.

- For distribution and network use, see the [delivery checklist](#original-characters) and the full [AGPL text](../LICENSE).
- **Commercial Dual License**: If you wish to embed this software into a closed-source commercial product or operate a proprietary SaaS without open-sourcing your modifications under AGPL-3.0, please contact the maintainers to obtain a commercial license.

---

## 2. Character Artwork, Live2D Parts & Showcase Media (`CC BY-NC-ND 4.0`)

The following assets **shipped in this repository** are licensed separately under [Creative Commons Attribution-NonCommercial-NoDerivatives 4.0 International (CC BY-NC-ND 4.0)](https://creativecommons.org/licenses/by-nc-nd/4.0/) unless the individual pack specifies other terms.

- `public/model/parts/**` (character layered PNG parts)
- `public/model/rig.json` (character-specific rig configuration)
- `public/characters/**` (standalone character pack layered PNG parts, portraits, and `rig.json` manifests, unless explicitly marked otherwise inside that character pack directory). See [community credits](../public/characters/CREDITS.md)
  - **AI Girls collection**. The [originals](../artwork/ai-girls/README.md) and each corresponding pack in `public/characters/ai-*/` follow the creator terms in the individual `LICENSE.md` files. DeepSeek uses CC BY-NC-SA 4.0. MiMo uses the author's CC BY-NC declaration without a specified version. Other ZipZipPipe illustrations follow the author's sharing statement. See the [credits and sources](../public/characters/CREDITS.md#ai-娘合集--ai-girls-collection).
- `docs/hero-banner.jpg`, `docs/demo-preview.gif`, `docs/studio-desktop.png`, `docs/studio-mobile.png`
- Any future community/official character showcase assets placed under `presets/**` or `gallery/**` (unless explicitly marked otherwise inside that preset directory)

**For CC BY-NC-ND assets**
- ✅ **Allowed**: Personal learning, non-commercial research, local testing, and sharing with attribution.
- ❌ **Not Allowed**: Using the included character designs, layered PNGs, or brand showcase images in commercial products, paid SaaS offerings, merchandise, or redistributing modified character art without explicit written permission.

---

## Character Capsule Promotion

**Non-commercial promotion** may use capsule characters, for example showing them in project introductions, social media posts or demo videos. Keep the original creator's credit, source and license link as required by the pack license, and follow terms such as the ban on distributing adaptations.

**Commercial use** requires prior written authorization from the original creator for that specific use, including commercial advertising, paid promotion, commercial products and merchandise sales. If the rights are held by other rights holders, their permission is required as well. Including a character, approving a submission or obtaining a commercial code license does not grant commercial rights to the character.

Use the [character credits and submission record](../public/characters/CREDITS.md) to find the original creator. Included characters are still used under the terms of their character pack.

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
