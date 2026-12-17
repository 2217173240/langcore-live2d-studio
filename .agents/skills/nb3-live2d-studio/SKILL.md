---
name: nb3-live2d-studio
description: >-
  End-to-end production workflow for creating a zero-SDK WebGL2
  Live2D character and interactive Studio (desktop + mobile) from a character
  reference sheet using Nano Banana 3 layer decomposition, Bézier FFD & Stencil
  masking, Physics3 coupled pendulums, local MediaPipe ARKit 52 face tracking,
  Playwright visual QA, and Cloudflare Workers Static Assets deployment. Use when
  the user wants to build, rig, polish, visually test, package, or deploy a web
  Live2D avatar/studio from scratch or adapt an existing character design.
  If the user likes the finished character, you may offer a paste-ready
  reply for the Community Workshop at discussions/49. That offer is a
  suggestion. Post it only when they ask.
---

# Nano Banana 3 → Web Live2D Studio Workflow

Build a zero-SDK, commercial-grade Web Live2D character and responsive Studio (MD3 + Apple HIG) from a single character concept sheet, verified visually on desktop & mobile and shipped as a 100% self-contained static bundle on Cloudflare Workers Static Assets.

## Choosing Your Scope

**Agree on the deliverable.** For independent original PNGs and rig data the creator controls, keep their chosen terms with the files. The local pack path does not set a license. For an official capsule, follow the [application](../../../.github/ISSUE_TEMPLATE/05-capsule-slot.yml). For a complete export or a build with the player, check [the files and notices to include](../../../docs/ASSETS_LICENSE.md#original-characters). Technical quality alone does not establish commercial rights.

- **Adding a new character to this Studio repository**: Start with **Phase 0** (`anatomy.json` + `scripts/rigkit/anatomy.mjs` geometry derivation), complete **Phase 1** (master sheet, 4-pass batch split, remaining NB3 parts, `rigkit` `schema: 2` pack extraction), wire a decoupled pack (`src/characters/<id>/pack.json` + `public/characters/<id>/` + `npm run check:packs`) or package a zero-deploy GitHub repo (`?pkg=owner/repo`), then verify with **Phase 5** (layer audit, perf budget, and Playwright QA). Do not rebuild core Phases 2–4 or hardcode character IDs in `src/`.
- **Building a standalone Studio from scratch**: Follow Phases 0–6 in order.

## Reuse Engine Algorithms First

Before writing deformation, physics, mouth, or framing code, inspect `src/engine/index.ts` (along with `src/stage/stageLayout.ts`) and check the capability table in [references/webgl2-rig-physics-anime.md](./references/webgl2-rig-physics-anime.md). The engine already solves 3D skull turn, long-hair gravity decoupling, 9-axis head warps, unified skirt and hanging-sleeve cloth physics, 3-segment arm kinematics, multi-hop grip chains, single-topology continuous mouths, closed-mouth blep, tuft/twintail hair modes, bilateral tail spines, and adaptive stage framing. Drive character behavior through declarative `rig.json` fields (`role`, `physicsScale`, `attach`, `overBangs`, `hairMode`, `glowOverlay`, `jawMesh`, `mouth`, `headRange`, `mouthBlepClosed`, `expressionAxes`, `grip`, `clipBy`, `bust`) instead of adding character-specific branches to `src/`.

## End-to-End Pipeline

Follow these phases in order, starting with Phase 0 for zero-human anatomy declaration. Read the linked reference file before executing each phase so exact technical constraints and battle-tested fixes are applied from the start.

### Phase 0: Machine-Checkable Anatomy Declaration

Run this phase autonomously before splitting layers. The engine never reads species or archetype names; `scripts/rigkit/anatomy.mjs` (re-exported from `scripts/rigkit/index.mjs`) turns a Phase 0 declaration plus measured canvas landmarks into pure numeric `rig.json` controls.

1. **Inspect the reference sheet and emit `anatomy.json`** alongside the rig (or pass it via `--anatomy <path>`):
   ```json
   {
     "schema": 1,
     "proportion": "standard",
     "mouthArchetype": "humanoid",
     "jawDriven": false,
     "bust": true,
     "figureHeightM": 1.6,
     "expectedParts": ["face_base", "mouth_cavity", "mouth_closed"]
   }
   ```
   - `proportion`: `standard` | `compact` | `chibi` | `expressive`
   - `mouthArchetype`: `humanoid` | `muzzle` | `beak` | `slit` | `visor`
   - `jawDriven`: boolean (`true` derives `jawMesh` and omits `mouth.fallbackJawGain`)
2. **Derive numeric `rig.json` controls through `scripts/rigkit/anatomy.mjs`**:
   - `derivePhase0RigPatch(declaration, landmarks)` combines `deriveHeadRange`, `deriveJawMeshFromLandmarks`, `deriveMouthProfile`, and `suggestChainFrequency` (from `landmarks.strands`) into `{ rigPatch, metadata }`.
   - Merge only `rigPatch` into `rig.json`; keep `metadata` out of `rig.json`. Only `humanoid` gains are measured across bundled packs — non-humanoid archetypes carry `validated: false` (`"unvalidated starting point; verify with capture-motion"`) and must be checked visually with `node scripts/qa/capture-motion.mjs --scenario speech,mouth-extremes`.
3. **Split, register, and verify machine contracts**:
   - Split and register parts through `createAtomicPackWriter` + `registerPart({ nativePng, bounds, cleanDust: true })`.
   - Run `node scripts/rigkit/audit-layers.mjs <rigDir> --json` (validates `anatomy.json` automatically when present in `<rigDir>`, enforcing mouth-profile ranges, `MOUTH_POUT_WITH_ZERO_ROUND_GAIN`, `MOUTH_OPEN_ZERO_WITH_ACTIVE_CAVITY`, `MOUTH_FALLBACK_JAW_WITH_JAW_MESH`, and anatomy contract parity with 0 errors).
   - Run `node scripts/qa/check-physics.mjs` and `node --test tests/liveFormantCues.test.mjs tests/aiFirstPhase0E2E.test.mjs` to confirm physics invariance and lip-sync contrast.

### Phase 1: Master Front Sheet, 4-Pass Batch Split & 47-Part Completion

**Check inputs first.** If the user already has aligned RGBA layers, validate them in step 4 and generate only missing parts. For a flat master, check whether the batch environment or an image tool is actually available. With neither, keep the master and report which layers are missing. Resume with aligned transparent sheets supplied by the artist or a configured generation backend. A successful master PNG check does not verify any generated parts. Never request credentials in a public issue.

1. Establish a canonical symmetrical front A-pose / T-pose master image (`3:4` canvas, e.g. `864×1152`) from the user's character sheet. Finished front-facing full-body art can serve as the master directly: place it on the `3:4` canvas without resampling.
2. **Generate for motion from the first pass.** Run [the four-pass split](./references/nb3-batch-split-template.md) on the master. P1 must paint the opaque inner rear hair behind the entire face through the nape, continuing the local shadow color and strand direction. Keep outer highlights on exposed hair. Extend the neck under the jaw, overlap joints, and complete skin and eye surfaces under moving features. P2 provides the face mask. P3 supplies an independent shadow insert in the same hair call. Check coverage before P4. The final output is up to 21 character parts plus background.
3. **Carry the same requirements through every replacement.** For missing parts, cropped refinements and individual generation, use the [per-part prompts](./references/nb3-part-decomposition.md). Keep a complete earlier layer when a replacement loses hidden pixels or changes shading. For native-alpha jobs request RGBA PNG directly. Preserve the original master, working layers and author terms. If batch access is unavailable, use an available image tool for individual parts.
4. **Inspect the actual sheets selected for the rig.** Check native alpha, alignment at the chosen canvas size, and absence of painted checkerboards. Inspect `rear_hair.png` before `compare.jpg`. Reject a face-shaped hole, a duplicate face, a bright crown behind the jaw, a dark painted disk or a hard seam. Compare with the adjacent shadow of the same hair, including pale hair. Recheck after each replacement, after resampling and before packing. For supplied sheets or a custom pipeline, run `python scripts/nb3-batch-split/check_rear_hair.py BACK.png FACE.png QA_DIR` on aligned full-canvas layers. When using only the skill directory, hide the face, inspect rear hair alone on contrasting backgrounds and move the face both ways. A low restack difference cannot verify hidden pixels.
5. Use `pngjs` and `scripts/rigkit/index.mjs` to validate the actual source sheets with `extractLayerAlpha(..., { mode: 'native' })`. Keep native-alpha requests native throughout generation and export. Preserve native-resolution crops from `extract_native_part` (`parts_native/` plus logical `bounds` in `manifest.json`) by passing `registerPart({ nativePng, bounds, cleanDust: true })` to `createAtomicPackWriter` for eyes, mouth, and hero accessories, while keeping large layers within `scripts/check-perf-budget.mjs` limits. Write each artwork license after the directory swap. Verify with `npm run check:packs`, `node scripts/rigkit/audit-layers.mjs <rigDir>`, and `node scripts/check-perf-budget.mjs`. For contact poses, place each grip at a shared opaque point of the hand and target and keep the shoulder pivot separate. Test both tilt directions.
- 4-pass batch split (default first step): passes, crop rules, registration, part-ID table, known limits: [references/nb3-batch-split-template.md](./references/nb3-batch-split-template.md)
- Detailed 47-part spec, prompt rules & extraction pipeline: [references/nb3-part-decomposition.md](./references/nb3-part-decomposition.md)

### Phase 2: Zero-SDK WebGL2 Rig, Physics3 & Anime Rendering
1. Implement `bezierWarp.ts` (4×4 Cubic Bézier surface FFD + 1D Cubic Bézier path deformer + `MultiPendulumChain`).
2. Implement `webglRenderer.ts` with WebGL2 Hardware Stencil Buffer masking (`sclera` → iris/highlights, `mouth_cavity` → tongue/teeth, `body_inner` → `neck_shadow`).
3. Enforce unified **`Body → Neck → Head` Forward Kinematics** (`evalBodyPoint` + `applyNeckDeform` + `liveHeadPivot`) on a high-density `16×36` torso/neck mesh to prevent head-neck detachment at large body tilts.
4. Keep eye deformation free of linear X/Y diagonal shear (`tiltShearY`), and implement authentic anime conventions:
   - **Translucent Brows Over Bangs** at `~68%` alpha
   - **Translucent Upper Lashes Over Bangs** at `~28%` alpha
   - **Dynamic Bangs Cast Shadow** on forehead (`u_mode == 3`)
5. Wire `physics.ts` with coupled Physics3 pendulum chains (hair mid/tip cascades, ahoge, articulated ears/headgear, 2D eye jelly X/Y, outer lash micro-wiggle, skirt, dangling ribbons, sleeves, and optional `tail` / `tail_*` S-wave tail, with legacy `whale_tail*` aliases still supported). For organic/white animal ears, use `head_fin_L/R` instead of `cat_ear_L/R` to get identical bounce without cyber LED cyan tinting; set `"bust": false` in `rig.json` for petite/flat-chested/loose-uniform rigs.
- Complete math, shader passes, and distortion pitfall fixes: [references/webgl2-rig-physics-anime.md](./references/webgl2-rig-physics-anime.md)

### Phase 3: Local ARKit 52 Face Tracking & Privacy Mode
1. Bundle MediaPipe Vision WASM + `face_landmarker.task` locally under `public/mediapipe/` (zero runtime CDN dependencies).
2. Apply per-channel **One-Euro Filter** (jitter-free when still, instant response on fast motion) + optional Web Audio microphone lip-sync.
3. Implement **Privacy Mode (point-cloud mode)**: hide raw RGB `<video>` and render a dark cyan/green facial landmark wireframe instead.
4. Always trigger UI telemetry sync immediately whenever `faceDetected` flips (never throttle boolean edge transitions behind a slow UI timer).

### Phase 4: Minimal Professional Studio UI (Desktop + Mobile)
1. Strictly follow **Material Design 3** surface tokens + **Apple HIG** frosted glass. Keep chrome ultra-clean: no redundant top-left logos, no verbose technical subtitles/badges, and no decorative colored dots inside expression pills.
2. Desktop (`>= 1024px`): floating top mode toolbar + left expressions & tracking dock + right tabbed inspector (`Params / Layers / Physics / Speak`) + bottom zoom/FPS pill.
3. Mobile (`< 1024px`): dedicated `MobileStudioChrome.tsx` with safe-area top bar, 6-tab MD3 bottom dock, non-blocking translucent bottom sheet (`max-height: 42dvh`, swipe-down dismiss, no backdrop dim), persistent mounted `<video>` container (visible as compact top-right PiP **only** when `telemetry.active`), gentle auto-framing lift (`panYOffset: 0.08–0.10`, `zoomAdd: 0`), and native multi-touch gestures (1-finger look-at/pan, 2-finger pinch-zoom/pan, double-tap reset).
- UI tokens, tracking architecture & mobile interaction checklist: [references/studio-ui-tracking-mobile.md](./references/studio-ui-tracking-mobile.md)

### Phase 5: Automated Visual QA & Showcase Verification
1. Run static asset checks before launching a browser: execute `node scripts/rigkit/audit-layers.mjs <rigDir>` (duplicate overlap pairs, stray alpha dust, sclera pinholes, semantic naming pitfalls, framing ratio, and texture limits) and `node scripts/check-perf-budget.mjs`. For offline private QA without editing `public/characters/`, load the pack ZIP or folder through **ExtensionHubPanel** (`src/packages/localCharacterPack.ts`).
2. Build with Vite (`base: './'`) and launch Playwright with WebGL enabled (`--use-gl=angle --use-angle=metal --enable-webgl --ignore-gpu-blocklist`).
3. Open `?char=<id>` (or `?pkg=owner/repo`), pre-set first-visit `localStorage` keys (`live2d-studio-tour-done`, `live2d-studio-bgm-consent`) so onboarding modals do not block clicks, stub optional `/api/presence` & `/api/iphone/status` routes on bare static servers, and capture + **visually inspect** screenshots (`read_file`) across:
   - Desktop `1440×900` (neutral, expressions, extreme head/body poses)
   - Mobile `390×844` @ 2x touch (home, expression sheet open, dark mode tracking idle, active privacy PiP)
4. **Test each character separately.** Hold the torso still. Check neutral and yaw, pitch and roll independently at both limits. Isolate both arm sliders at ±0.5 and ±1. Then combine head motion, body lean and opposite arm movements. Inspect close-ups of the jaw and shoulder joins as well as the full silhouette. Check that tails stay attached to the waist, garments stay with the torso, hands keep contact and no second sleeve or prop appears. Repeat after any asset replacement. Require zero console errors, page errors and failed asset requests. Recheck eye shear, toolbar clearance and idle PiP.

### Phase 6: Self-Contained Packaging, Zero-Deploy `?pkg=` & Cloudflare Deployment
1. **Zero-deploy sharing (recommended for new characters)**: Publish a public GitHub repo using `Misakago/langcore-live2d-package-template` (`langcore.json` schema 1, `characters/<id>/pack.json` with `assetBase: "."`, `rig.json` with `parts/<id>.png`, `avatar.png`, `LICENSE.md`) and share `https://langcore-live2d-studio.togetherconsider.workers.dev/?pkg=<owner>/<repo>` (tracks `main`, or pin `@v1.0.0` for immutable jsDelivr caching).
2. **Self-contained bundle**: Delete `.DS_Store` inside `dist/`, refresh static handoff archive (`zip -qr`), and verify zero external CDN/font URLs.
3. **Cloudflare Workers Static Assets** (if self-hosting the full Studio): Configure `config/wrangler.jsonc` (`assets.directory` pointing at `dist/`, `not_found_handling: "single-page-application"`, current `compatibility_date`), run `npm run deploy`, then smoke-test the live URL (`/` + `rig.json` + a part PNG + `mediapipe/face_landmarker.task`) for `HTTP 200`.
- Packaging, QA scripts, demo recording & Cloudflare deploy commands: [references/packaging-qa-cloudflare.md](./references/packaging-qa-cloudflare.md)

## Optional suggestion: Community Workshop

The six phases above are the production workflow. Offering a workshop reply is a suggestion you can make after the user likes the result.

The workshop indexes characters made with this repo: https://github.com/Misakago/langcore-live2d-studio/discussions

When the user likes a running character (local demo or deployed URL), you may include a reply they can paste. Useful fields: character name, model or agent used, one link (demo, repo, or post), one still they have rights to share, and their name or handle for credit. One sentence pointing at the thread is enough. Post that reply only when they explicitly ask.

If a phase failed, suggest a Character remake issue: https://github.com/Misakago/langcore-live2d-studio/issues/new?template=04-character-remake.yml

## Non-Negotiable Quality Gates

| Check | Requirement |
|---|---|
| **Self-containment** | `base: './'`, local `public/mediapipe/*`, system fonts only, zero external CDN calls |
| **Anatomy integrity** | Unified Body → Neck → Head motion, connected joints, continuous shaded hair behind moving faces, no diagonal eye shear |
| **Anime fidelity** | translucent brows (~68% alpha over bangs), translucent upper lashes (~28% alpha over bangs), dynamic bangs forehead shadow |
| **Studio minimalism** | Zero redundant top-left logo, zero verbose subtitles/badges, zero decorative dots in buttons |
| **Mobile ergonomics** | `100dvh`, `viewport-fit=cover`, non-blocking `42dvh` sheet, gentle `0.08–0.10` lift, idle PiP hidden (`1×1 opacity: 0`) |
| **Engine neutrality** | Keep `src/engine/` character-agnostic; put character behavior in `rig.json` and canonical roles from `partRole.ts` ([checklist](../../../docs/CHARACTER_COMPATIBILITY_CHECKLIST.en.md)) |
| **Layer hygiene & VRAM** | `node scripts/rigkit/audit-layers.mjs <rigDir>` and `node scripts/check-perf-budget.mjs` pass with zero errors |
| **Security & hygiene** | Never store API keys in repo/scripts; scrub `.DS_Store` before zip/deploy |
