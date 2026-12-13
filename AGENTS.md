# AGENTS.md — Misakago/langcore-live2d-studio

Factual structural constraints for AI agents and maintainers. See `.github/CONTRIBUTING.md` for workflow, PR issue-linking, and asset guidelines.

## 1. Architecture & Character Decoupling
- Zero Cubism SDK: `src/engine/webglRenderer.ts` and `src/engine/physics.ts` stay self-contained WebGL2/TypeScript with no character-specific branches.
- Every character pack lives under `src/characters/<id>/pack.json` and resolves its rig under `public/model/rig.json` (default pack) or `public/characters/<id>/rig.json` (`schema: 2`).
- Never hardcode any character pack ID literal anywhere in `src/` outside `src/characters/`. Enforced by `npm run check:packs`.
- `src/characters/parseRig.ts` intentionally supports both `.png` and `.webp` part textures; do not ban `.webp` in scripts or tests.
- UI copy must keep all 5 locales in `src/i18n/` (`zh-CN`, `zh-TW`, `en`, `ja`, `ko`) in sync.

## 2. Downloadable Single-Character Source ZIP (`config/sourceArchive.ts`)
- `vite build` packages `dist/downloads/langcore-source.zip` (must stay `<= 25 MiB`) from `git ls-files` (or directory walk when `.git` is absent).
- Included: `rootFiles` (notably `public/model/rig.json`, `public/model/avatar.png`, `public/mediapipe/face_landmarker.task`, `src/characters/langcore/pack.json`), part PNGs referenced by `public/model/rig.json`, and `scripts/**/*.mjs` / `tests/**/*.mjs` (except the explicit multi-pack test denylist in `config/sourceArchive.ts`).
- **Excluded from ZIP**:
  - `config/*.json` — put script/checker config in `scripts/*.mjs`, not `config/*.json`, if `scripts/` or `tests/` imports it.
  - `public/characters/` and non-default `src/characters/*/pack.json` — any new test in `tests/*.test.mjs` or script in `scripts/*.mjs` MUST work in single-pack mode (use `os.tmpdir()` synthetic fixtures or skip `public/characters/` gracefully when absent).

## 3. Cloudflare Workers & Caching (`public/_headers`, `config/wrangler.jsonc`)
- `/*` intentionally carries security/permissions headers only and **no `Cache-Control`**.
- `/assets/*` is `public, max-age=31536000, immutable` (content-hashed Vite chunks).
- `/downloads/langcore-source.zip` and `/downloads/README.txt` have exact `Content-Type`, `Content-Disposition` (ZIP), and `Cache-Control: public, max-age=0, must-revalidate` rules.
- `config/wrangler.jsonc` sets `"not_found_handling": "single-page-application"` with `"run_worker_first": ["/api/*"]`. Missing static asset URLs silently return `index.html` instead of 404 — every referenced asset URL must exist in `dist/`.

## 4. Evaluated & Deferred / Not Adopted
### Directly constrained by repo / CONTRIBUTING
- **`StudioSlider` `scaleX` or `contain: paint`**: clips the hover/active thumb glow ring in `src/index.css:288-305`.
- **Git LFS**: `.github/CONTRIBUTING.md` requires real runtime files on a fresh checkout for offline builds.
- **KTX2 or build-time texture atlases rewriting `public/`**: breaks standalone pack portability and offline source-ZIP parity in `config/sourceArchive.ts` (which packages `public/model/rig.json` and its referenced `.png` part files directly).

### Evaluated and deferred (revisit only with fresh measurements / maintainer buy-in)
- **Service Worker precaching**: introduces cache-invalidation risk across Cloudflare Worker deployments alongside explicit `_headers` and `?v=` busting.
- **103 Early Hints**: static assets are dynamic content-hashed chunks or rig-driven part lists; premature hints risk mismatched or stale preloads.
- **i18n async splitting**: small locale footprint vs. flash-of-untranslated-text risk across synchronous Studio controls.
- **MediaPipe idle prefetch**: multi-MB bandwidth/memory cost for users who never enable camera face tracking; load on demand from local `public/mediapipe/`.
- **Static-frame or forced `DPR=1` benchmarks**: misrepresent live animation, mipmap sampling, and Retina pixel cost.

## 5. Required Local Verification
Run from repository root before submitting changes:
```bash
npm run check:packs
npm test
npm run build
```
Optional advisory pack VRAM & dimension budget report (non-blocking warnings, exits 1 only on hard limits or missing/corrupt textures):
```bash
node scripts/check-perf-budget.mjs
```
