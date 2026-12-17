# AGENTS.md

Workflow, PR issue-linking, and asset guidelines live in `.github/CONTRIBUTING.md`.

## Architecture & Packaging
- **Zero Cubism SDK**: keep `src/engine/webglRenderer.ts` and `src/engine/physics.ts` self-contained WebGL2/TypeScript with no character-specific branches.
- **Keep `.webp` valid**: `src/characters/parseRig.ts` supports both `.png` and `.webp` textures; never ban `.webp` in scripts or tests.
- **Sync all 5 locales**: update `zh-CN`, `zh-TW`, `en`, `ja`, and `ko` together for UI copy in `src/i18n/`.
- **Source-ZIP self-containment** (`config/sourceArchive.ts` excludes `config/*.json`, `public/characters/`, and non-default `src/characters/*/pack.json`):
  - Put config imported by `scripts/` or `tests/` in `scripts/*.mjs`, not `config/*.json`.
  - New `scripts/*.mjs` and `tests/*.test.mjs` must pass in single-pack mode (use `os.tmpdir()` fixtures or skip gracefully when `public/characters/` is absent).

## Engine & Tooling Reuse
- **Check `src/engine/index.ts` first**: reuse existing deformation, anchor, mouth, cloth, arm, grip, hair-root, and physics modules (plus `src/stage/stageLayout.ts`) before writing new engine code.
- **Prefer declarative `rig.json` controls**: configure `role`, `physicsScale`, `attach`, `overBangs`, `hairMode`, `glowOverlay`, `jawMesh`, `mouth`, `headRange`, `mouthBlepClosed`, `expressionAxes`, `grip`, `clipBy`, `physics`, and `bust` instead of hardcoding character logic. Derive numeric `jawMesh`, `headRange`, `mouth`, and `physics.chains` patches from Phase 0 `anatomy.json` declarations with `scripts/rigkit/anatomy.mjs` (re-exported by `scripts/rigkit/index.mjs`) so species names stay out of `rig.json`.
- **Preserve native-resolution parts**: extract tight native crops with `scripts/nb3-batch-split/batch_split.py` (`extract_native_part` -> `parts_native/`; use `--part <id> --prompt "..."` for targeted NB3 repaints or missing parts instead of drawing art in code) and register them through `scripts/rigkit/index.mjs` (`registerPart({ nativePng, bounds, cleanDust: true })`).
- **Audit character packs during QA**: run `node scripts/rigkit/audit-layers.mjs <rigDir>` (with `--json` and optional `--anatomy <path>`) alongside `node scripts/check-perf-budget.mjs` to catch duplicate overlaps, alpha dust, sclera pinholes, mouth-profile/anatomy contract violations, semantic naming pitfalls, and VRAM spikes.
- **End-to-end character workflow**: read `.agents/skills/nb3-live2d-studio/SKILL.md` for decomposition rules, engine reuse tables, visual QA checklists, and packaging steps.

## Hosting & Assets
- **Cloudflare caching (`public/_headers`)**: keep `Cache-Control` off `/*` (security/permissions headers only) and keep `/downloads/*` on `must-revalidate`.
- **No silent 404s**: SPA routing (`config/wrangler.jsonc`) serves `index.html` instead of 404 for missing static paths; every referenced asset URL must exist in `dist/`.
- **No `StudioSlider` `scaleX` or `contain: paint`**: clips the hover/active thumb glow ring in `src/index.css`.
- **No Git LFS or `public/` texture atlasing/KTX2**: offline builds need real files on checkout, and source-ZIP parity requires standalone `public/model/rig.json` + `.png` parts.

## Deferred Tradeoffs (Revisit Only With Measurements)
- **Service Worker precaching**: cache-invalidation risk alongside Worker `_headers` and `?v=` busting.
- **103 Early Hints**: assets are dynamic content-hashed chunks or rig-driven part lists; premature hints risk stale preloads.
- **Async i18n splitting**: small locale bundles vs. flash-of-untranslated-text across synchronous controls.
- **MediaPipe idle prefetch**: multi-MB cost when face tracking is unused; load on demand from `public/mediapipe/`.
- **Static-frame or forced `DPR=1` benchmarks**: misrepresent live deformation, mipmap sampling, and Retina pixel cost.

## Checks
Run `npm run check:packs && npm test && npm run build` (plus `node scripts/check-perf-budget.mjs` for VRAM/dimension budget warnings; exits non-zero only on hard limits or broken textures).

Motion gate for PRs that change motion or rendering (scripts in `scripts/qa/`, usage in each file header):
- `node scripts/qa/check-physics.mjs` (Node only): fails on a >=5 % frequency/damping/amplitude shift between 60 and 144 Hz, instability at 30 Hz, or a channel moving before its driver. Run it with `--json > base.json` on the base commit, then with `--baseline base.json` on the branch.
- `node scripts/qa/capture-motion.mjs --scenario all --compare <branch checkout>` renders frame-exact A/B clips (syncs pack assets into `dist/`, records `packHash`; needs Chrome via `CHROME_PATH` or auto-detect and ffmpeg on PATH). `node scripts/qa/review-motion.mjs --clip <clip.mp4> [--master <master.png>]` builds a review bundle and asks `MOTION_REVIEW_CMD` (default `agy`) for a verdict when that CLI is installed.
