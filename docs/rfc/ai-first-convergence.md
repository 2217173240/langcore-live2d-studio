# RFC: AI-first convergence of the fork with upstream

Status: accepted for execution. Evidence base: fork `main` at `66c66bd`. Upstream reference: `Misakago/langcore-live2d-studio` `main` at `eb43378`. Progress against section 6 is tracked in fork issue #7.

## Goal

Every rigging step is run by an AI agent, so the engine must take its mouth and jaw behavior from declared numbers in `rig.json`. Today that behavior comes from about 60 hardcoded humanoid constants. The smallest change that meets the goal has four parts:

- Adopt the upstream fixes that are better than the fork's.
- Add one optional block of numeric mouth gains. When the block is omitted, rendering is bit-identical to today.
- Give the auditor machine-readable contracts.
- Split only the code where a split measurably lowers reader load.

Evidence labels used below: **measured** (a command produced the number), **verified** (read in code at the cited line), **inferred** (reasoned from code or data, not run), **guess**.

## 1. Upstream and fork decision table

The scope is 24 open upstream issues and 11 open upstream PRs that are not capsule, remake, or workshop requests. Upstream PR #316 is excluded. No new technical issue or PR was opened upstream after 2026-12-17, and upstream `main` is still `eb43378`.

Verdicts: `keep-fork`, `adopt-upstream-pr`, `merge-best-of-both`, `implement-new`, `already-covered`, `defer-with-reason`.

### 1.1 Upstream pull requests

| PR | Issue | Verdict | Evidence and action |
|---|---|---|---|
| #356 | #355 | already-covered | Fork `f8aa8c4` also handles backslash paths, repeated `./`, and `?` or `#` in hashed names. The fork's tests fail on the PR's code. The PR's 4 tests pass on fork code unchanged (measured). No code change. |
| #362 | #359 | adopt-upstream-pr | SAR display and actor contexts get loss and restore handling, plus an abort on unmount. Applied to the fork, 585 pass and 0 fail (measured). Drop one test that regex-matches source whitespace. Port the `webglRenderer.ts` hunks by hand because the fork moved those lines. |
| #363 | #360 | adopt-upstream-pr | Effect covers use each effect's own gains, and the ZIP export matches the selected batch. Applies cleanly, 581 pass (measured). Drop five source-regex assertions. |
| #364 | #361 | adopt-upstream-pr | The card guide padding moves to an inner wrapper. Applies cleanly, 576 pass (measured). Take it as-is. |
| #366 | #353 | adopt-upstream-pr | One OBS check inside `showToast`, cursor and camera input validation, wrapping mobile expression labels, and advertised bridge discovery. It is a superset of fork `2f1d0bb`, 587 pass after one import merge (measured). Delete the fork's two `!isObsMode` guards. |
| #367 | #352 | merge-best-of-both | Code outside the renderer (`liveParamStore`, pet throttling, SAR keyboard fixes) applies cleanly, 594 pass (measured). Port the renderer trig hoists and the cat-ear anchor `try/finally` into the fork's split modules. Regenerate the PR's golden numbers from fork output. |
| #368 | #348 | merge-best-of-both | Split into two PRs. PR 13a takes upstream's continuous `mouth_pout` coverage blend, which counts angle fade and clip masks. PR 13b would take the default jaw on `FACE_EXTRA`. It is deferred: no bundled pack has a `FACE_EXTRA` layer (measured), and rigs that declare `jawMesh` already move it with the jaw. Keep the fork's `jawMesh` parser, because upstream's `asNumber(raw.bottomY)` throws when the optional `bottomY` is missing (`parseRig.ts:742`). Keep the fork's `headRange` and `tongueClosedFade`. Upstream rewrites the fallback jaw as `5.8 * (o + l * (2.4 / 5.8) - ...)`, which differs from today's `o * 5.8 + l * 2.4 - ...` at 6,996 of 12,100 grid points (measured), so 13b keeps today's term order. |
| #370 | #346 | merge-best-of-both | Take upstream's token-boundary prop matching, the separate `ledGlow` flag, and the single `resolveGripOrder`. Delete the fork's `glowOverlay: false` overload and the fork's second grip-ordering walk. Verified fork bugs that this fixes: `prop_chandelier` and `prop_price_tag` classify as `PROP_HAND`, `prop_glasses` is unreachable at `partRole.ts:283`, and the renderer accepts cyclic grips. |
| #377 | #376 | adopt-upstream-pr | Texture viewer gains eye and all-part scopes. Applies cleanly, 5 of 5 viewer tests pass, and its fixtures live in `os.tmpdir()` (measured). Dev tool only. |
| #119 | #118 | defer-with-reason | The diff targets a stale base and conflicts in 10 files. A worker that closes on any single-frame error is a defect (verified). Take only the HoloCard context-restore slice now (about 35 lines). Defer worker inference until it has its own measurements. |
| #173 | #171 | defer-with-reason | It discards tracked body angles, which regresses the fork's webcam torso tracking (verified). It deletes `applyNeckDeformInPlace`, which the fork's `faceTurn` neck depends on. The fork's `SkullSurface` supersedes its head projection. Fix any neck seam that remains inside `skullSurface.ts`, and only after measuring it. |

### 1.2 Upstream issues

| Issue | Topic | Verdict | Evidence and action |
|---|---|---|---|
| #118 | Webcam recovery, load failure | defer-with-reason | Load and cancel are fixed upstream. A camera retry needs the deferred worker design from #119. The context-restore gap in `PetApp.tsx:392` is fixed in this program (section 6, PR 14). |
| #139 | AI/ML API TTS preset | defer-with-reason | The custom OpenAI-compatible endpoint already works (`cloudTtsProviders.ts:95`). A vendor preset adds no capability. |
| #171 | Neck steady during head turns | defer-with-reason | See PR #173. |
| #183 | Optional 3D export | defer-with-reason | A paid third-party image-to-3D path is outside the 2D engine's scope and adds licensing and cost questions. |
| #209 | Avatar to Live2D builder UI | defer-with-reason | The offline pieces exist (`batch_split.py`, `rigkit`, `audit-layers.mjs`, the local ZIP loader). This program aligns their contracts (section 6, Phase 4) and builds no new frontend. |
| #240 | Comparison docs | defer-with-reason | Docs only. It needs reproducible external examples. |
| #287 | Music seek, groove, singing lip-sync | implement-new | Seek and groove are done (`MusicPlayerBar.tsx:75`, `musicBeatGroove.ts:229`). Singing lip-sync is missing. It depends on the formant fix in section 2.6, so it lands after Phase 4. |
| #303 | Load `./avatars/` at startup | implement-new | A static SPA cannot list a directory, and the host answers missing paths with `index.html` and status 200. Ship an opt-in build flag that reads `./avatars/index.json`, rejects non-JSON responses, and reuses `parseRig` validation. |
| #346 | Hat match, LED glow, tokens, grip | merge-best-of-both | See PR #370. |
| #347 | poseSpan, keyform shear, headRange | keep-fork + implement-new | Hair gravity decoupling and `headRange` are done (`f8aa8c4`, `95bb98a`). Below the keyform grid, back and side hair already fades to zero, so its value is continuous. The fade starts with zero slope, though, and the slope jumps by 0.364 at the grid edge (measured). A Hermite fade that keeps the edge slope removes the crease. |
| #348 | Missing pout, O/U slit, static jaw | merge-best-of-both | See PR #368. |
| #349 | Blep floor, clipBy over-clip | keep-fork + implement-new | The blep opt-in is done (`mouthBlepClosed`). The hard 0.32 alpha stencil cuts the anti-aliased edge of every clipped part on 30 of 31 packs (verified). Teeth and cavity deform with different hinges (0.22 vs 0.24), so 15 to 100 percent of opaque teeth pixels fall outside the cavity at half-open on most packs (measured by an analytic model). The specific fang-tip claim does not reproduce on the one pack with a fang. Phase 3 unifies the hinge first, then measures again before adding any clip padding. |
| #350 | Twintail roll, tuft, head fin | keep-fork | Fixed in `f8aa8c4` and `b011a10` (verified). |
| #351 | Skirt, sleeves, tail, PROP_HAND | keep-fork + implement-new | Skirt, sleeves, and tail are fixed in `6177fb1`. `PROP_HAND` still bobs with a per-part `hashPhase` (`webglRenderer.ts:2496-2505`). Remove that phase. |
| #352 | Hot-path allocation, 15 Hz reflow | merge-best-of-both | See PR #367. |
| #353 | OBS toast, demo API, mobile | adopt-upstream-pr | See PR #366. |
| #354 | batch_split forces 1x | keep-fork | Fixed in `c7efba2` (verified). |
| #355 | perf-budget paths, webp names | already-covered | See PR #356. |
| #359 | SAR context loss | adopt-upstream-pr | See PR #362. |
| #360 | SAR covers, batch ZIP | adopt-upstream-pr | See PR #363. |
| #361 | CardGuide click-through | adopt-upstream-pr | See PR #364. |
| #373 | rice and basin props | implement-new | The PR #370 token rule still keeps `rice` and `basin`. Replace the tokens with a declared `attach: "hand"`. Only one bundled pack has matching ids, and it gains that field. Same fix as fork #3. |
| #376 | Texture viewer scopes | adopt-upstream-pr | See PR #377. |
| #380 | Webcam 30 or 60 FPS cap | implement-new | No cap exists. Inference runs on every animation frame, and duplicate frames are skipped only by `video.currentTime` (`faceTracker.ts:445`). Add a cap setting in all 5 locales and gate inference on new video frames. |

### 1.3 Fork issues

| Issue | Verdict | Root cause |
|---|---|---|
| #1 | implement-new | `validateMedia` resolves only on `canplay` (`useStudioMusic.ts:91-93`). Accept `loadedmetadata` when `error` is null and `duration` is finite and positive. |
| #2 | implement-new | One container query at 705 px reveals both the card buttons and the CJK labels (`index.css:600-603`). Split the thresholds and measure 0 px overlap at 1024 to 1920 px in all 5 locales. |
| #3 | implement-new | `LEGACY_PROP_HAND_TOKENS` (`partRole.ts:80`). Fixed together with upstream #373. |
| #4 | implement-new | The vowel blend is duplicated byte for byte in `App.tsx:2366-2383` and `PetApp.tsx:971-988`. `getMouthState` returns a fresh object each frame, 162 bytes per call (measured). This is a cleanup, not a frame-time problem. |
| #5 | implement-new | Section 3. |
| #6 | implement-new | Section 4. |

## 2. Falsification report

### 2.1 Assumption A: a fixed anatomy enum is enough

Falsified (verified and inferred). The evidence:

- No bundled pack is non-humanoid. Every one of the 31 packs has the same humanoid mouth layers, and 29 of them have the same six. Only 2 packs run the single-topology path, because one has no `mouth_pout` and one hides it (verified).
- `mouth_cavity` height ranges from 12 to 40 px, with a median of 23 (measured). Fixed pixel constants such as the 4.2 px corner lift are 35 percent of the smallest mouth and 10 percent of the largest. An enum member would still need a per-rig scale, so an enum does not remove the numbers.
- Mixed rigs fall between categories. A humanoid without a pout layer and a muzzle with humanoid lips each need a new enum member.
- Prior art agrees. Cubism parameters, Inochi2D parameter bindings, Spine constraints, and VRM 1.0 expressions all use numeric parameters with free names. VRM's only categorical layer is a registry of expression names, and VRM defines no slot for non-humanoid avatars.

Decision: numeric gains on the existing constants, with no anatomy enum in the engine or the schema. Mouth topology stays derived from which layers exist. Named archetypes live in `scripts/rigkit` as functions that output numbers, so the engine never sees a species name. A side-profile beak that opens by rotation is a new deformation mode, not a number. It is a non-goal.

### 2.2 Assumption B: splitting the large files lowers agent load

Partly true (verified).

- `webglRenderer.ts` has one real coupling unit. About 60 per-frame `f*` fields and shared scratch buffers connect parameter preparation, the in-place vertex helpers, and the `deformPart` role switch. The design avoids garbage collection on purpose. Splitting along function lines would invent a 60-field context object, so the `deformPart` cases stay where they are. Two clusters can move at no risk: the module-level pure helpers (about 155 lines) and the client-geometry queries (about 64 lines).
- The earlier extraction in `8748aae` (`webglShaders`, `skullSurface`, `rigAnchors`) lowered load. Each module is a pure domain solver with an acyclic import.
- In `App.tsx` the case is strong. The render loop `stepFrame` (`App.tsx:2165-2692`, 528 lines) duplicates the `PetApp.tsx` loop at `883-1047`, and both files duplicate audio, webcam, rig-load, and agent-driver wiring. These blocks already sit behind refs and can move to `src/hooks/` with no new contract.
- Chunk impact is zero. Every importer of the renderer is already in the same chunk or a lazier one (verified).
- The barrel `src/engine/index.ts` is imported by nothing. Adding lazy modules such as `holoCard*` to it would pull them into the eager chunk once a caller switches to barrel imports. The barrel stays as it is.

### 2.3 Assumption C: fork fixes beat upstream PRs

False in both directions (measured). The fork wins outright only on #356. Upstream wins on #366, on #370's classification and grip parts, on #368's continuous blend and parser, and on #367 outside the renderer. Section 1.1 has the details.

### 2.4 Assumption D: the overlap heuristic is trustworthy

Trustworthy enough to warn, not enough to block (measured counts, inferred precision).

- `audit-layers.mjs --json` already exists. Its keys are inconsistent across codes (`pair` and `partId`), and it carries no remediation field.
- Across all 31 packs the auditor reports 42 `DUPLICATE_OVERLAP_PAIR` warnings. Of 15 classified by eye, 10 are genuine ghost duplicates. Weighted by pair type, about 80 percent of the 42 are genuine.
- The current gate divides by the smaller part's area and compares mean RGB. Neither signal separates the classes.
- Pixel-wise luminance correlation over the overlap does separate them. Correlation of 0.85 or more was genuine in 9 of 10 pairs, and correlation under 0.3 was intentional in 4 of 4.
- Measured after the change (PR #48): labelling all 42 findings put every intentional pair below 0.25 and every genuine pair at or above 0.67. A threshold of 0.8 would hide two genuine ghosts, so the gate uses 0.5 and reports 36 of 36 genuine pairs and 0 of 6 intentional ones.

### 2.5 Assumption E: 60 FPS means no regression

Confirmed as a risk (measured). The heaviest bundled rig needs 1.13 ms of CPU per frame, so a frame-rate counter at 60 Hz cannot show a doubling. Section 5 has the unclamped harness. It exposes a cost that the counter hides. On the default pack, `SkullSurface` (`offset`, `project`, `turnShift`, `smooth`) takes about 31 percent of self time and minor garbage collection takes about 6 percent. Removing the closure that `turnShift` creates per call (`skullSurface.ts:61`) keeps the output bit-identical and cuts minor garbage collections from 568 to 440 per 1,000 frames (measured). This is a cost of the current design, not a regression, because no earlier baseline exists.

### 2.6 Assumption F: a 1024-point FFT is the right size for formant lip-sync

The premise is false (measured on synthetic speech, inferred for real microphones). FFT size is not the limit. The current `extractLiveFormantCues` gives zero contrast between I or E and O or U at 1024 points, at 2048 points, and with zero padding. In each case d' is 0 and frame accuracy is 50 percent.

Two causes:

- `formBias` compares linear power shares. Speech power falls by 6 to 12 dB per octave, so the low band always wins.
- The 220 to 580 Hz "round" band holds F1 for both /i/ and /u/, so it measures a closed vowel, not lip rounding.

A level-invariant version that compares dB differences of the same five bands reaches d' 13.2 at 1024 points and 14.7 at 2048. A 2048-point window adds about 10.7 ms of group delay and doubles the native FFT cost. The extractor itself costs under 1 microsecond per call.

Decision: keep 1024 points for the microphone. In Phase 4, replace the band math with log-band energies. Fixed dB offsets are not enough, because they encode the synthetic source's -6 dB per octave tilt. A white-noise input then reads as a full smile, and /u/ at f0 = 220 Hz loses its rounding (measured). PR 21 therefore has three parts:

- Subtract a slow running mean of each band difference. Update the mean only on confident voiced frames. This removes the speaker's spectral tilt.
- Gate on voicing with spectral flatness, so noise gives zero vowel cues.
- Add fixtures for f0 of 120, 220, and 300 Hz, tilt of plus and minus 6 dB per octave, -40 dBFS input, white noise (with |formBias| below 0.2), and the TTS path.

The text-to-speech path shares `extractLiveFormantCues` with a 2048-point analyser (`speech.ts:973`, `:999`), so PR 21 changes TTS lip-sync too and must test both paths. Per-voice MFCC profiles in the uLipSync style need stored calibration data and new UI. They are deferred. Audio produces rig-independent vowel weights, and the mouth profile in section 3 maps those weights onto each rig.

## 3. Declarative mouth profile (fork #5)

### 3.1 Types

The new block sits next to `jawMesh` in `RigManifest`. Every field is optional. The design applies each gain to one mouth input exactly once, so the fields are independent by construction. Each gain scales the eased parameter value that mouth shaping reads in frame preparation. Every downstream constant and crossfade threshold then follows from that one scaled value. The shared parameter map, the jaw drive, and the other systems are not scaled.

```ts
/** Gains on mouth inputs and geometry for the mouth shaping code. Omitted fields keep the schema-2 behavior. */
export interface RigMouthProfile {
	/** Fraction of mouth_cavity height, from the top, that stays fixed while the mouth opens. Range (0, 1). Default 0.24. */
	hingeV?: number;
	/** Scales ParamMouthOpenY, ParamMouthUpperUp, and ParamMouthLowerDown. 0 keeps the cavity hidden. Range [0, 2]. Default 1. */
	openGain?: number;
	/** Scales ParamMouthForm (smile and frown). Range [0, 2]. Default 1. */
	formGain?: number;
	/** Scales funnel and pucker (O and U rounding). Range [0, 2]. Default 1. */
	roundGain?: number;
	/** Scales press and shrug. Range [0, 2]. Default 1. */
	pressGain?: number;
	/** Scales ParamMouthX. Range [0, 2]. Default 1. */
	shiftGain?: number;
	/** Multiplies each fixed pixel offset in mouth shaping, such as the 4.2 px corner lift. Rigkit derives it from mouth width. Range (0, 4]. Default 1. */
	pxScale?: number;
	/** Scales the fixed chin pull used when jawMesh is absent. 0 disables it, as for a visor. Range [0, 2]. Default 1. */
	fallbackJawGain?: number;
}
```

`parseRig.ts` rejects unknown keys and out-of-range values with an error that names the field. Two cases are not errors:
- A rig with no mouth layers is valid, because a mouth can be painted on `face_base`.
- `fallbackJawGain` together with `jawMesh` has no effect, so `audit-layers.mjs` reports it as a warning.

The head-turn chin lock (`0.58` at `webglRenderer.ts:1656`, `:3015`, `:3027`) is not part of the mouth. It stays with `headRange`. The teeth hinge keeps `0.22` until PR 18b unifies it with `hingeV` as a separate, measured change in look (issue #349).

### 3.2 Resolver

`src/engine/mouthProfile.ts` exports one pure function. It uses only syntax that Node can strip, because 65 tests load `.ts` files through Node's type stripping.

```ts
export interface ResolvedMouthProfile {
	readonly hingeV: number;
	readonly openGain: number;
	readonly formGain: number;
	readonly roundGain: number;
	readonly pressGain: number;
	readonly shiftGain: number;
	readonly pxScale: number;
	readonly fallbackJawGain: number;
}
export function resolveMouthProfile(profile: RigMouthProfile | undefined): ResolvedMouthProfile;
```

The renderer calls the resolver once in `loadRig` and reads the frozen result per frame, so the change adds no per-frame allocation. The resolver depends only on the manifest. `mouth_pout` visibility is decided per frame, so the resolver never reads it.

### 3.3 Why omission is bit-identical

- An omitted field resolves to the literal value the code uses today: `1` for every gain and `0.24` for `hingeV`.
- Each gain multiplies one value once. For every IEEE 754 value, including -0, NaN, and infinities, `x * 1 === x` (measured). JavaScript never fuses a multiply and an add.
- A gain must never be factored over a sum. `rest + g * (a + b)` differs from `rest + a + b` at `g = 1` in 38,546 of 80,000 sampled points (measured). A pixel constant `c` is scaled as `c * pxScale`, never as a precomputed `c / reference * size`.
- `contentHash` appends a `:mp(...)` fingerprint only when the block is present, so existing cache keys do not change.
- The harness in section 5 hashes the Float32 bits of every deformed vertex on the first frame of each of the seven poses. A PR passes only when every bundled pack has the same seven hashes as `main`. The single-pack source ZIP runs the same check on the default pack and the synthetic rig.

### 3.4 Input-to-field map

| Field | Renderer inputs it scales |
|---|---|
| `openGain` | open, upper lip up, lower lip down |
| `formGain` | form |
| `roundGain` | funnel, pucker |
| `pressGain` | press, shrug |
| `shiftGain` | mouth X |
| `pxScale` | each fixed pixel offset in `mouthShapeInPlace`, the `MOUTH_CLOSED` and teeth cases, and `vbridgerMouth.ts:199-204` |
| `hingeV` | the cavity hinge at `webglRenderer.ts:1487` |
| `fallbackJawGain` | the chin pull at `webglRenderer.ts:2075-2077` |

### 3.5 Archetype values

Only the humanoid values are measured. Every other value is a guess until a fixture rig exercises it, and the rigkit functions label them that way.

| Archetype | hingeV | open | form | round | press | fallbackJaw | Layers |
|---|---|---|---|---|---|---|---|
| Flat humanoid | 0.24 | 1 | 1 | 1 | 1 | 1 | all six |
| Wide muzzle, jaw-driven | 0.05 | 1.3 | 0.6 | 0.3 | 0.5 | 0, uses `jawMesh` | no pout |
| Narrow beak, front view | 0.5 | 0.6 | 0 | 0 | 0 | 0.3 | cavity and closed |
| Slit or line | 0.24 | 0 | 0.6 | 0 | 0.5 | 0 | closed only |
| Masked or visor | any | 0 | 0 | 0 | 0 | 0 | none |

## 4. Subtraction and non-goals

### 4.1 Deleted by this program

- `LEGACY_PROP_HAND_TOKENS` and the plain-substring `hand` match (`partRole.ts:80`, `:127`).
- The `glowOverlay: false` overload for the cat-ear glow. `ledGlow: false` replaces it, and no bundled pack used the overload.
- The second grip-ordering walk. `parseRig.ts:933-978` and `sortGrippedPartsTopologically` both become calls to `resolveGripOrder`.
- The yes-or-no `hasVisibleMouthPout` switch, which the continuous coverage blend from #368 replaces.
- The chin-lock constants written out three times (`webglRenderer.ts:1655`, `:3015`, `:3027`), which become one resolved value.
- The duplicated vowel blend in `App.tsx` and `PetApp.tsx`.
- The fork's two `!isObsMode` toast guards.
- Routing by id prefix without a declaration. `PartRole.PENDANT` applies only to a `pendant_*` part that also declares `grip`. A prefix without the declaration keeps the legacy role, and `audit-layers.mjs` reports `PENDANT_WITHOUT_GRIP`. The same rule replaces the `rice` and `basin` tokens with `attach: "hand"`. A name may suggest a role, but only a declared field changes behavior.

### 4.2 Not touched

- The `deformPart` role switch and the draw path stay in `webglRenderer.ts` (section 2.2).
- The engine barrel stays narrow.
- No species or archetype enum appears anywhere in `src/`.
- Brief non-goals stay out of scope: capsule and remake packs, PR #316, #183, the #209 frontend, #139, #240, a Three.js, PixiJS, or WebGPU rewrite, Service Worker precaching, and 103 Early Hints.
- No microphone FFT change. Section 2.6 keeps 1024 points.

## 5. Baseline at 66c66bd

### 5.1 Gates

| Command | Result |
|---|---|
| `npm run check:packs` | pass, 31 packs, 0 character literals in `src/` |
| `npx tsc --noEmit` | pass |
| `npm test` | 576 pass, 0 fail, 1 skipped |
| `npm run build` | pass |
| `node scripts/check-perf-budget.mjs` | pass, 0 hard errors, 1 advisory (`PACK_VRAM_WARN` on the largest pack) |
| `python3 -m unittest scripts/nb3-batch-split/test_batch_split.py` | 33 OK, 3 skipped |
| Source ZIP: `check:packs` and `node --test tests/*.test.mjs` | pass, 539 pass, 0 fail, 2 skipped |

### 5.2 Eager bundle

`index-*.js` is 1,302,219 bytes raw and 394,437 bytes gzip. `PetApp`, `HoloCardStage`, `SarCardStage`, `cubismExport`, and `vtsKitFiles` load lazily (measured from `dist/assets`).

### 5.3 Deformation CPU

`scripts/bench-deform.mjs` runs the real `Live2DPhysicsEngine.update` and `Live2DWebGLRenderer.render` in Node. WebGL is a stub with no-op calls, so the timing covers CPU only and no frame-rate limit applies. Each rig runs in a fresh process with a fixed 60 Hz simulated clock, through a sweep of seven poses: neutral, open, O, U, smile, head turn, and jaw drop. Each run has 560 warm-up frames and 1,680 timed frames. A checksum over all deformed vertices matched across runs for every rig, which shows that every run did the same work.

The table shows the median of 5 runs, with the p50 range across runs in brackets. Load average was about 6 on 10 cores, so the p95 and p99 columns are contended. Rerun with `node scripts/bench-deform.mjs --runs 5`.

| Rig | Parts | Vertices | Frame p50 ms | Frame p95 ms | Frame p99 ms | Minor GC per 1k frames |
|---|---|---|---|---|---|---|
| low (kuroha) | 38 | 4,285 | 0.131 [0.129 to 0.133] | 0.165 | 0.250 | 95 |
| medium (langcore, default pack, face turn on) | 47 | 9,056 | 1.134 [1.108 to 1.153] | 1.305 | 1.896 | 569 |
| high (seria) | 84 | 23,215 | 0.962 [0.940 to 0.970] | 1.086 | 1.338 | 272 |
| synthetic (written to the temp directory) | 29 | 3,871 | 0.121 [0.121 to 0.123] | 0.155 | 0.268 | 95 |

The noise floor is the p50 range across runs, about 4 percent. A later change counts as a regression when its p50 rises by more than that range on the same machine.

Limiter (measured with a CPU profile). On langcore, `SkullSurface` face-turn math takes about 30 percent of the frame and `deformPart` self time takes 25 percent. On seria, `deformPart` takes 55 percent and skirt cloth takes 10 percent.

Not measured: GPU and driver time, buffer upload size, and the React loop.

Every number above comes from Node v24.15.0. CI runs Node 22, which ships a different V8, so compare timing and GC numbers only within one Node version. The script imports `esbuild`, which `vite` installs. The output also prints seven pose hashes per rig. Those hashes are the bit-identity check in section 3.3.

## 6. Ordered PR stack

Each PR passes the full gate in the brief and links one fork issue with `Fixes #N`. `pr-requires-issue.yml` resolves every closing keyword against the fork, so upstream items are cited as `Misakago/langcore-live2d-studio#N` with no closing keyword. Adopted upstream code keeps `Co-authored-by` for its author.

PRs that edit the same file merge in lane order, so each one rebases onto the last before it merges:

- Renderer lane (`webglRenderer.ts`, `parseRig.ts`): 5, 9, 12, 13a, 13b, 14, 16b, 18, 18b, 24.
- SAR lane: 4, 5, 6, 11.
- App lane (`App.tsx`, `faceTracker.ts`): 8, 10, 11, 15, 17, 21, 23.

Any PR that changes motion or rendering also passes the motion gate in section 7.

Every PR gets an independent review before merge, by another person or another agent (#66). UI and WebGL PRs carry real-browser evidence. CI runs `check-physics` against the PR base and reports pose-hash changes, on a pinned Node version.

The upstream column has three values. `fork-original` means the change can be proposed upstream as written. `upstream-pr` means upstream should merge its own PR, with the fixes noted in section 1. `n/a` means the change exists only in the fork.

| # | Phase | Change | Depends on | Upstream |
|---|---|---|---|---|
| 1 | 1 | This RFC and `scripts/bench-deform.mjs` | none | n/a |
| 2 | 2 | `validateMedia` accepts `loadedmetadata` (fork #1) | none | fork-original |
| 3 | 2 | Toolbar container thresholds (fork #2) | none | fork-original |
| 4 | 2 | Card guide click-through (Misakago/langcore-live2d-studio#364) | none | upstream-pr |
| 5 | 2 | SAR context recovery (upstream PR 362) | none | upstream-pr |
| 6 | 2 | SAR covers and batch ZIP (upstream PR 363) | 5 | upstream-pr |
| 7 | 2 | Texture viewer scopes (upstream PR 377) | none | upstream-pr |
| 8 | 2 | OBS toast, demo input, bridge discovery (upstream PR 366) | none | upstream-pr |
| 8a to 8d | 2 | Local work split out: rigkit edge decontamination, wireframe alpha and theme color, kinematics fixes, `PartRole.PENDANT` | none | fork-original |
| 9 | 2 | Prop tokens, `ledGlow`, `resolveGripOrder`, `attach: "hand"` (upstream PR 370, fork #3) | 5 | fork-original for `attach: "hand"` |
| 10 | 2 | Zero-allocation lip-sync frame and shared `applyAudioLipSyncToParams` (fork #4) | 8 | fork-original |
| 11 | 2 | Live parameter store and pet throttling (upstream PR 367 outside the renderer) | 6, 10 | upstream-pr |
| 12 | 2 | Renderer trig hoists, anchor `try/finally`, closure-free `SkullSurface` | 9 | fork-original |
| 13a | 2 | Continuous pout coverage blend (upstream PR 368, part 1) | 12 | upstream-pr |
| 13b | 2 | Default jaw on `FACE_EXTRA` (upstream PR 368, part 2) | 13a | upstream-pr |
| 14 | 2 | Context restore in `PetApp` and HoloCard, `clipBy` target validation | 13b | fork-original |
| 15 | 2 | Webcam FPS cap (Misakago/langcore-live2d-studio#380) | 11 | fork-original |
| 16a | 2 | Hair keyform falloff (Misakago/langcore-live2d-studio#347) | none | fork-original |
| 16b | 2 | `PROP_HAND` shared phase (Misakago/langcore-live2d-studio#351) | 14 | fork-original |
| 17 | 2 | Opt-in `./avatars/` startup load that rejects `..`, absolute paths, and cross-origin URLs (Misakago/langcore-live2d-studio#303) | 15 | fork-original |
| 18 | 3 | `RigMouthProfile` and resolver (fork #5) | 16b | fork-original |
| 18b | 3 | Unify teeth and cavity hinge (Misakago/langcore-live2d-studio#349) | 18 | fork-original |
| 19a | 4 | Auditor result shape and luminance correlation | none | fork-original |
| 19b | 4 | Auditor mouth-profile contracts | 18, 19a | fork-original |
| 20 | 4 | Rigkit geometry derivation and archetype functions, SKILL Phase 0 | 19b | fork-original |
| 21 | 4 | Tilt-normalized formant features and synthetic lip-sync regression | 17 | fork-original |
| 22 | 4 | End-to-end agent fixture test | 20, 21 | fork-original |
| 23 | 5 | `useStudioRenderLoop` shared by `App` and `PetApp` (fork #6) | 21 | fork-original |
| 24 | 5 | Move pure renderer helpers out of `webglRenderer.ts` | 18b | fork-original |
| 25 | 5 | Before and after report, ledger in fork #7 | all | n/a |

Upstream #287 singing lip-sync follows PR 21. It is the only item not scheduled above, because its scope depends on how the dB-difference features behave on real music.

## 7. Motion conformance gate

Numbers and hashes prove that code did not change. They cannot show whether new motion looks right. Any PR that changes motion passes two more checks.

### 7.1 Physics check

A Node script drives the same step input at 30, 60, 120, 144, and 240 Hz. For each secondary-motion channel it measures natural frequency, damping ratio, overshoot, and settle time. The gate has three conditions:

- Frequency and damping change by less than 5 percent between 60 and 144 Hz.
- No channel goes unstable at 30 Hz.
- No secondary motion moves before its driver. Hair, ears, cloth, and tail follow the head or body, and never lead it.

Real-world references set the plausible ranges. A hanging strand of length L swings in its first mode at `f = 1.2025 * sqrt(g / L) / (2 * pi)`, applied at the rig's pixel scale. The factor 1.2025 is half the first zero of the Bessel function J0, for a uniform chain hanging from one end. A simple pendulum, with no factor, is the lower bound. Breathing runs at 12 to 20 cycles per minute, a blink lasts 100 to 400 ms, and speech runs at 4 to 6 syllables per second. Per-rig physics constants become declarative only where a measured defect needs them. They are then declared in physical units, frequency in Hz and damping ratio, and they resolve to today's constants when omitted.

### 7.2 Measured physics findings at 66c66bd

The audit stepped head and body inputs at 30, 60, 120, 144, and 240 Hz (measured unless labeled).

- The pendulum chains use semi-implicit Euler with exact exponential damping. Frequency and damping change by 1.5 percent or less from 60 to 144 Hz, and every channel is stable at 30 Hz. Measured values match the closed-form frequency and damping ratio within about 4 percent.
- Physics reads the current frame and the renderer uses its output in the same frame. No secondary motion leads its driver. Hair is offset in the head's rest frame before the head transform, which is the correct order.
- Breathing runs at 17.4 cycles per minute and a blink lasts 190 ms, both inside the human ranges in section 7.1.
- Defect D1: the bust force is clamped once per frame (`physics.ts:434-437`). Bust amplitude after a step is 0.176 at 60 Hz and 0.045 at 240 Hz.
- Defect D2: the body velocity is clamped once per frame (`physics.ts:204-206`). Webcam input arrives at 30 Hz and is held between frames. At 144 to 240 Hz, the clamps then remove 33 to 64 percent of skirt, side hair, and bust motion. A dt-correct low-pass with a 25 ms time constant before both clamps gives the same amplitude at every frame rate from 60 Hz up. This was tested on a copy.
- Defect D6: Web Audio applies `smoothingTimeConstant` on every read, so lip-sync and beat smoothing get faster at higher frame rates. Set it to 0 and smooth in JavaScript with a dt-correct time constant.
- The demo-mode syllable wave is `sin(t * 5.2)`, which is 0.83 Hz. Speech is 4 to 6 Hz.
- Every rig uses one set of chain frequencies. The rigs' back hair spans 0.21 to 1.19 m at a 1.6 m figure height. The hanging-strand formula in section 7.1 then predicts 0.55 Hz at 1.19 m and 1.31 Hz at 0.21 m, and a simple pendulum gives 0.46 to 1.09 Hz (inferred, assuming the canvas shows the full figure). An optional `physics.chains.<name>: { frequencyHz?, dampingRatio? }` in `rig.json` fixes this in physical units. When omitted, today's constants stay on the code path. Rigkit suggests values from part bounds.
- Not scheduled without a video evaluation: replacing the hard chain clamps with soft saturation, and acceleration-driven forcing. Both change the look of every pack.

These defects become PRs in the stack. D1 and D2 are one physics PR. D6 joins PR 21. The demo wave is a one-line fix. The chain fields join Phase 3 after PR 18.

### 7.3 Video review

A capture script renders the real Studio in headless Chrome with a fixed virtual clock. It records five scenarios: idle, head turn with a sharp snap, speech at 5 syllables per second, mouth extremes, and body sway. The output is a frame-accurate MP4, and a PR clip is placed side by side with `main`. Two captures of one commit give identical frames.

A local vision model reviews each clip against a JSON schema. The schema lists pops, jitter, flicker, tearing, interpenetration, vertex explosions, implausible frequencies, and wrong phase order, each with timestamps. A `fail` verdict or a high-severity issue blocks the PR until the issue is fixed or shown to be a false positive. The capture and review scripts are review tools, not repository code, and are not committed.

## 8. Final Before vs After Convergence Report

Program completion snapshot: fork `main` at `73622bb` (41 PRs merged from baseline `66c66bd`, plus this report PR; PR `#24` closed without merge after `#28` measured 0 px toolbar overlap). Closed program milestones: fork `#1`–`#6`, external review `#59`, and its follow-ups `#64`, `#65`, and `#66` (including independent pre-merge reviews, Node `22.24.0` CI motion checks, and retroactive real-browser CDP verification of `#18`, `#20`, `#21`, `#23`, and `#26`).

### 8.1 Gates, code size, and bundle comparison

All numbers measured on Node `v24.15.0` comparing baseline `66c66bd` against `73622bb`. Gzip sizes use `gzip -c` (default level 6) for continuity with section 5.2.

| Metric | Before (`66c66bd`) | After (`73622bb`) | Delta |
| --- | --- | --- | --- |
| `npm run check:packs` | PASS (31 packs, 0 hardcoded literals) | PASS (31 packs, 0 hardcoded literals) | unchanged |
| `npm test` | 576 pass / 0 fail / 1 skip (577) | 764 pass / 0 fail / 1 skip (765) | +188 passing tests |
| Single-pack `langcore-source.zip` tests | 539 pass / 0 fail / 2 skip (541) | 727 pass / 0 fail / 2 skip (729) | +188 passing tests |
| `scripts/qa/check-physics.mjs` (60 vs 144 Hz, 5% tol) | FAIL (161/180 pass, 19 fail) | PASS (186/186 pass, 0 fail) | −19 failures (all fixed) |
| `scripts/check-perf-budget.mjs` | PASS (0 hard errors, 1 advisory) | PASS (0 hard errors, 1 advisory) | unchanged (31 packs, 383.70 MiB VRAM) |
| `src/App.tsx` (LOC) | 6,496 | 6,032 | −464 (−7.1%) |
| `src/PetApp.tsx` (LOC) | 1,214 | 1,181 | −33 (−2.7%) |
| `src/engine/webglRenderer.ts` (LOC) | 4,297 | 4,548 | +251 (+5.8%; `deformPart` kept intact per §2.2) |
| `src/engine/*.ts` total (LOC / files) | 20,704 (41 files) | 22,454 (45 files) | +1,750 (+4 cohesive modules) |
| `dist/assets/index-*.js` (raw / gzip) | 1,302,219 B / 394,437 B | 1,339,817 B / 406,354 B | +11,917 B gzip (+3.02%) |
| `dist/assets/PetApp-*.js` lazy chunk (raw / gzip) | 17,925 B / 6,459 B | 17,267 B / 6,373 B | −86 B gzip (−1.33%) |

Notes:
- At `66c66bd`, `check-physics.mjs` failed 3 bust amplitude checks (−57.4% at 144 Hz vs 60 Hz) and 16 tracker-RMS checks (−13.7% to −76.3% across bust, hair, skirt, tail, and eye jelly). PR `#37` and `#47` resolved all 19 failures; `#62` added declarative `physics.chains` with 0 regressions.
- `PetApp-*.js` remained strictly isolated from Studio-only modules after extracting `useStudioRenderLoop` (`#80`).

### 8.2 Unclamped CPU deformation benchmark (Before vs After)

Measured with 3 interleaved runs (`base`, `head`, `base`, `head`, `base`, `head`) of `node scripts/bench-deform.mjs --runs 1 --rigs kuroha,langcore,seria --json` on Node `v24.15.0` using the same harness on both `66c66bd` and `73622bb`. Load averages during runs: base `3.05 / 3.04 / 6.54`, head `3.13 / 7.35 / 6.07` (10-core host). Medians are reported with min–max p50 ranges in brackets.

| Rig | Frame p50 ms (base -> head) | Frame p95 ms (base -> head) | Deform p50 ms (base -> head) | Minor GC / 1k (base -> head) | Retained KiB (base -> head) |
| --- | --- | --- | --- | --- | --- |
| `kuroha` (38 parts, 4,285 verts) | 0.132 [0.131–0.132] -> 0.131 [0.129–0.154] (−0.8%) | 0.163 -> 0.158 (−3.1%) | 0.128 -> 0.129 (+0.8%) | 92.3 -> 53.6 (−41.9%) | 124.9 -> 138.4 |
| `langcore` (47 parts, 9,056 verts) | 1.119 [1.114–1.138] -> 0.963 [0.956–0.975] (−13.9%) | 1.240 -> 1.014 (−18.2%) | 1.099 -> 0.942 (−14.3%) | 568.5 -> 382.1 (−32.8%) | 177.1 -> 124.7 (−29.6%) |
| `seria` (84 parts, 23,215 verts) | 0.937 [0.930–0.954] -> 0.963 [0.946–0.974] (+2.8%) | 0.997 -> 1.004 (+0.7%) | 0.938 -> 0.953 (+1.6%) | 272.0 -> 273.8 (+0.7%) | 123.4 -> 136.2 |
| `synthetic` (29 parts, 3,871 verts) | 0.122 [0.120–0.124] -> 0.125 [0.122–0.129] (+2.5%) | 0.149 -> 0.154 (+3.4%) | 0.125 -> 0.124 (−0.8%) | 94.6 -> 101.8 (+7.6%) | 131.3 -> 141.2 |

The default pack (`langcore`, which exercises `faceTurn` and `lashBend`) improved by **−13.9%** in median frame time, **−18.2%** in p95 frame time, **−32.8%** in minor GC frequency, and **−29.6%** in retained heap, driven primarily by closure-free `SkullSurface` + trig hoists (`#42`) and load-time sclera lid-edge precomputation (`#74`). `seria` and `synthetic` stayed within the ~4% single-host noise floor.

### 8.3 Next-Wave Roadmap (deferred optional items)

The following structural improvements are intentionally deferred outside this program so each can be evaluated with dedicated measurements or product review:

1. **Data-driven physics groups**: generalize the fixed 11-chain physics array into a declarative `{ inputs, stages, outputs }` table building on `#62`'s `physicsChains.ts`, allowing pendants and secondary props to swing independently rather than sharing the side-hair chain signal.
2. **Per-part `blend` field and single soft clip path**: replace hardcoded multiply blending on neck shadows and the hard-edged stencil clip branch with an explicit per-part `blend` field and one soft coverage clip path decoupled from `faceTurn` (visual change across 30 packs; requires real-browser capture verification per `#66`).
3. **Head-follow constants table**: replace ~15 `deformPart` role switch cases that differ only in `applyHeadTransformInPlace` multipliers with a constant lookup table, gated on 32/32 bit-identical pose hashes and non-regressing deform benchmarks.
4. **Unified mouth/lid algorithm (proposal only)**: converging the legacy and `expressionAxes` mouth/lid code paths changes rendering on ~25 bundled packs; treat as an explicit product proposal rather than an unasked refactor.
5. **Singing lip-sync (`upstream#287`)**: evaluate how `#52`'s tilt-normalized log-band formant features behave on real music tracks before designing any dedicated singing mode.

