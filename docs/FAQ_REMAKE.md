# Character Remake Quick FAQ

The four most common blockers reported in the Bilibili comments and the GitHub community, with fixes, so you can avoid detours and get a finished character in one pass.

---

## 1. Nano Banana 3 returns `503` / Antigravity image quota exceeded?
- **Alternative source**: generate the 2K/4K part sheets in **Google AI Studio** or **Google Flow**, put the downloaded images back into the local directory, and let Antigravity / Codex continue with automatic extraction, alignment and rigging.
- **Community-verified**: you can also use another image model that supports high-quality transparent layers (for example the community-verified local Qwen + Astra setup, see [Workshop #3](https://github.com/Misakago/langcore-live2d-studio/discussions/49)).

### No image tool or API key?
Keep the master image. If layers already exist, use the artist's transparent PNGs directly, or split them by hand in an art program and fill in the occluded areas. Export every layer at the master's original size, keeping the transparent margins and the same coordinates. Use `scripts/rigkit` to check each layer's alpha channel, transparent checkerboard and bounds, then crop and rig. If you only have a flat master, list the missing layers first, and continue once you have the layers or the [batch split tool](../scripts/nb3-batch-split/README.md) is set up. Never upload keys in an issue.

**Offline handoff.** Keep the master and export each hand-painted or supplied layer on the same full canvas with transparent margins. Validate every layer before cropping. A flat PNG alone cannot recover hidden artwork. If you have neither layers nor an image backend, pause at the master and list the missing parts.

## 2. Outfit or hair turns green or cyan, or green-screen keying eats through the clothes?
- **Prefer native RGBA transparent PNGs** (the latest Skill and `rigkit` already prefer the native alpha channel by default).
- **Fallback (pure white background + boundary flood fill)**: if the outfit contains green/cyan and the image model cannot output transparency directly, do not use a `#00FF00` green screen; use a **separate pure white background + boundary flood fill** instead (from the 47-layer 2K hands-on experience of community author `@Molinzzj` 小太阳). It fully preserves white highlights, shirts and green/cyan outfit details.

## 3. Leftover dark lines in the eyes, or chopped blocks on sleeve or hair edges?
- **Cause**: when the reference sheet is too complex or heavily overlapping, the image model leaves stray lines at the sclera/lash boundary.
- **Quick fix**: find the individual PNG under `public/characters/<your_pack>/parts/` (for example `eye_L_sclera.png` or `face_base.png`), erase it by hand in any art program for 10 seconds, save and refresh the browser - the change takes effect immediately, with no need to rerun the whole pipeline.

## 4. Can I take paid commissions with my own character?

If the artwork, layered PNGs and rig data are all original and you own the rights, you can price these files yourself, set your own license and use them in monetized streams. Putting your work in the local `public/characters/<id>/` directory does not automatically apply the official capsule terms. When you deliver a whole ZIP, a player or a modified service, check the included files against the [deliverable types and source notes](./ASSETS_LICENSE.md#original-characters).

## 5. Checklist before submitting a PR for the top-bar capsule
1. First open a [character capsule application](https://github.com/Misakago/langcore-live2d-studio/issues/new?template=05-capsule-slot.yml) and wait for a maintainer to confirm before submitting the PR.
2. The PR body must contain `Fixes #<issue number>`.
3. Keep the character assets fully self-contained under `src/characters/<id>/` and `public/characters/<id>/`, including the five-language config and a `LICENSE.md` (matching [CC BY-NC-ND 4.0](./ASSETS_LICENSE.md)); do not modify the core engine or hard-code the character ID.
4. Pass locally:
   ```bash
   npm run check:packs
   npm test
   npm run build
   ```

---

## English Quick Summary

1. **503 / Image Quota Limits**: Generate 2K/4K part sheets in **Google AI Studio** or **Google Flow**, then drop them into your local workspace for Antigravity / `rigkit` to finish alignment and rigging.
2. **Green / Cyan Outfits**: Prefer native RGBA transparent PNGs (default in `nb3-live2d-studio`). If falling back to matte keying on green/cyan characters, use a **pure white background + boundary flood-fill** instead of `#00FF00` green screen.
3. **Minor Artifacts (eye lines / sleeve edges)**: Edit the individual PNG directly under `public/characters/<id>/parts/` and reload — no need to rerun the full pipeline.
4. **Original work**. You choose the terms for independent artwork and new rig data you own. See the [delivery checklist](./ASSETS_LICENSE.md#original-characters) for paid work, complete exports, the runtime and hosted versions.
5. **Official capsule**. Apply first and wait for confirmation, include `Fixes #<issue>` in the PR body, keep the pack decoupled under `src/characters/<id>/` + `public/characters/<id>/`, and verify `npm run check:packs && npm test && npm run build`.

---

**Help & Submissions**
- 💬 QQ group: [langcore-live2d-studio community](https://qm.qq.com/q/y1q9qcWsQa) (`1137322972`)
- 🌐 Discord: https://discord.gg/8xuhXXWG8
- 🛠️ Splitting Q&A: [Discussions #15](https://github.com/Misakago/langcore-live2d-studio/discussions/15)
- 🎨 Workshop submissions: [Discussions #49](https://github.com/Misakago/langcore-live2d-studio/discussions/49)
