# Zero-SDK WebGL2 2.5D Rigging, Physics3 & Anime Conventions

## 0. Engine Algorithm Reuse Map (`src/engine/index.ts`)

Check these existing modules before adding deformation, rigging, or physics logic. Configure character differences with declarative `rig.json` fields rather than code branches.

| Domain | Engine Module(s) | Built-in Capability & Declarative `rig.json` Controls |
|---|---|---|
| 3D head turn & long-hair gravity | `skullSurface.ts`, `hairKeyforms.ts` | Orthographic 3D skull projection, long-hair attenuation beyond the short-hair grid, per-rig `headRange: { x, y, z }`, and `hairGravitySpan` decoupled from `faceTurn`. |
| 9-axis head warp & Z-swap | `head9Axis.ts` | 9-axis head warp grids, angle-driven `angleOpacity`, and dynamic Z-order swap via `zShiftByAngleX`. |
| Rig anchors & tail spines | `rigAnchors.ts` | `computeUnifiedAnchors`, bilateral visible-only `tailSpine`, unified `HEAD_FIN` spans, bust classification, and `hashIdToPhase` for phase asymmetry. |
| Semantic part routing | `partRole.ts` | Optional explicit per-part `role` in `rig.json` (canonical `DeclaredPartRole` union with `_L`/`_R` suffixes on sided roles plus sub-roles like `bow_head`, `body_neck`, `eye_iris_glow`, `tail_glow`, `skirt_panel`, `skirt_ribbon`, `skirt_back`, `hanging_sleeve`, `chest_accessory_soft`, `chest_accessory_back`) that bypasses ID heuristics; legacy ID/`attach` fallback when omitted, `ledGlow: false` opt-out for non-emissive `cat_ear_*`, and `head_fin_*` for multi-layer organic animal ears. |
| Cloth & hanging sleeves | `clothPhysics.ts` | Unified untruncated 4×4 S-wave skirt field and below-elbow gravity drape for `sleeve_*_back`. |
| Arm kinematics | `armKinematics.ts` | 3-segment shoulder-elbow-wrist FK chain plus `ARM_LIMB` `physicsScale` scaling. |
| Multi-hop prop/hand grips | `gripBinding.ts` | Acyclic multi-hop `grip` binding chains, topologically sorted in `webglRenderer.ts`. |
| Expressions, mouth & jaw | `expressionFrame.ts`, `vbridgerMouth.ts`, `tongueOut.ts` | Eye-line `expressionAxes`, continuous single-topology mouth when `mouth_pout` is absent, localized `jawMesh` chin pull, opt-in `mouthBlepClosed: true` for closed-mouth blep, and numeric `mouth` gains for non-humanoid mouths (`mouthProfile.ts`). |
| Bangs, eyes, hair roots & body | `bangsPassPlan.ts`, `eyeGazeConfig.ts`, `eyeLayerOpacity.ts`, `hairRoots.ts`, `body6Dof.ts`, `physics.ts` | `overBangs: false` opt-out on brows/lashes, `hairMode: "tuft"` for floating tufts, single and multi `TWINTAIL` gravity counter-roll, 6-DoF upper body, and `bust: false` opt-out. |

### `mouth` profile (optional, top level of `rig.json`)

Numeric gains for a muzzle, beak, slit, or visor. The engine has no species names: mouth topology still comes from which `mouth_*` layers exist, and these numbers only scale the humanoid mouth code. Omit the block or any field to keep the default, which renders bit-identically to a rig without it. `parseRig.ts` rejects unknown keys and out-of-range values and names the field.

| Field | Range | Default | Effect |
|---|---|---|---|
| `hingeV` | (0, 1) | 0.24 | Fraction of `mouth_cavity` and `mouth_teeth` height, from the top, that stays fixed while the mouth opens. |
| `openGain` | [0, 2] | 1 | Scales open, upper lip up, and lower lip down for mouth shaping. 0 keeps the cavity hidden. |
| `formGain` | [0, 2] | 1 | Scales smile and frown (`ParamMouthForm`). |
| `roundGain` | [0, 2] | 1 | Scales funnel and pucker (O and U rounding, and the `mouth_pout` crossfade). |
| `pressGain` | [0, 2] | 1 | Scales press and shrug. |
| `shiftGain` | [0, 2] | 1 | Scales `ParamMouthX`. |
| `pxScale` | (0, 4] | 1 | Multiplies each fixed pixel offset of the cavity, pout, closed, and teeth layers (corner lift, lip shifts). Use it for a mouth much larger or smaller than the humanoid packs. |
| `fallbackJawGain` | [0, 2] | 1 | Scales the fixed `face_base` chin pull used when `jawMesh` is absent. 0 for a rigid face or visor. Has no effect with `jawMesh`, and `audit-layers.mjs` warns about it (`MOUTH_FALLBACK_JAW_WITH_JAW_MESH`). |

The gains do not change the shared parameters, the `jawMesh` drive, or other systems. Starting values (only the humanoid row is measured; tune the rest by eye):

| Archetype | `hingeV` | `openGain` | `formGain` | `roundGain` | `pressGain` | `fallbackJawGain` | Layers |
|---|---|---|---|---|---|---|---|
| Flat humanoid | 0.24 | 1 | 1 | 1 | 1 | 1 | all six |
| Wide muzzle, jaw-driven | 0.05 | 1.3 | 0.6 | 0.3 | 0.5 | omit, use `jawMesh` | no pout |
| Narrow beak, front view | 0.5 | 0.6 | 0 | 0 | 0 | 0.3 | cavity and closed |
| Slit or line | 0.24 | 0 | 0.6 | 0 | 0.5 | 0 | closed only |
| Masked or visor | any | 0 | 0 | 0 | 0 | 0 | none |

## 1. Core Math (`src/engine/bezierWarp.ts`)
Avoid closed-source Live2D Cubism SDK lock-in by implementing pure TypeScript + WebGL2 ArtMesh deformation:
- **4×4 Cubic Bézier Surface FFD**: Evaluates Bernstein polynomials `B_i(u) * B_j(v)` over a 16-control-point lattice for organic cheek puff (`ParamCheek`), jaw expansion, and back-hair S-waves.
- **1D Cubic Bézier Path Deformer**: Shapes `lashes_upper`, `brow_L/R`, and `mouth_lip_open` smoothly along 4 control points (`Y`, `Angle`, `Form`).
- **MultiPendulumChain**: Coupled damped spring-pendulum ODE chain where each child link inherits parent angular velocity/acceleration with configurable `{ length, reaction, damping, stiffness, scale }`.

## 2. Hardware Stencil Masking (`src/engine/webglRenderer.ts`)
Initialize WebGL2 with `{ alpha: true, antialias: true, stencil: true, premultipliedAlpha: true }`. Each masked draw clears the stencil buffer, writes the mask alpha (`u_alphaCutoff = 0.32`, `ref = 1`), and clips under `STENCIL_TEST` (`gl.EQUAL`, `1`). When `faceTurn` (`skull.active`) is active, clipped draws switch to an anti-aliased FBO clip mask (`u_mode == 4`):
1. **Eye Masking**: Clip `iris`, `highlight_sub`, `highlight_main`, and `starry` to `eye_L_sclera` / `eye_R_sclera`.
2. **Mouth Masking**: Clip `mouth_tongue` and `mouth_teeth` inside `mouth_cavity`.
3. **Neck Shadow Masking**: Clip `neck_shadow` onto `body_inner` so the jaw shadow never spills outside the neck silhouette.

## 3. Battle-Tested Distortion Pitfalls & Fixes

### Pitfall A: Head-Neck Detachment on Large `BodyAngleZ` / `AngleX`
**Symptom**: Rotating the body or leaning the head causes the chin/head to slide sideways off the neck cylinder.
**Root Cause**: Transforming `body_inner` and `head` with separate pivot equations so the head pivot no longer lands on the deformed neck top.
**Fix (Unified `Body → Neck → Head` Forward Kinematics)**:
1. Give `body_inner` a high vertical mesh density (`16×36`) so the neck band has 8–10 vertical subdivisions.
2. Compute torso deformation via a shared helper `evalBodyPoint(x, y, params)` used by **both** `body_inner` vertices and the neck base origin.
3. Compute a 3-tier smooth neck bend (`applyNeckDeform`) from `neckPivot` up to `headPivot`, blending `0% → 45% → 100%` of head `AngleX / AngleY / AngleZ`.
4. Evaluate `liveHeadPivot = applyNeckDeform(evalBodyPoint(headPivot))` every frame, and anchor **all** head/face/hair parts strictly to `liveHeadPivot`.
5. Offset `neck_shadow` dynamically with `AngleX` and `AngleY` (clipped to `body_inner` Stencil).

### Pitfall B: Uncanny Diagonal Eye Warping on Combined `AngleX + AngleY`
**Symptom**: Looking sideways and up/down simultaneously shears the eyes into slanted parallelograms.
**Root Cause**: Applying a linear vertical shear term (`tiltShearY`) proportional to `AngleX * AngleY` across eye vertices, combined with asymmetric lower-lid smile lift.
**Fix**:
1. **Remove linear `tiltShearY`** from `applyHeadTransform` — keep eye plane rotation strictly tied to `AngleZ` roll plus symmetric 2.5D horizontal foreshortening (`cos(yaw)` scale) and gentle vertical perspective arc.
2. Synchronize lower-lid smile lift (`-4.2px` upward curve on `lashes_lower` and `sclera` bottom edge) so happy expressions look natural at all angles.
3. Clamp demo/showcase head poses to natural human ranges (`|AngleX| <= 20°`, `|AngleY| <= 15°`, `|AngleZ| <= 12°`).

### Pitfall C: Cyan LED Wash on White/Light Organic Animal Ears
**Symptom**: White or pastel fluffy ears named `cat_ear_L` / `cat_ear_R` pick up a cyan tint and expose a mismatched "LED Glow" toggle in the UI.
**Root Cause**: `PartRole.CAT_EAR` sets `u_ledGlow` in `webglRenderer.ts`, whose `cyanMask` activates on any high-green/high-blue pixel (including pure white fur), and `deriveRigCapabilities` sets `capabilities.ledGlow = true`.
**Fix**: Name non-cyber organic animal ears `head_fin_L` / `head_fin_R` (`PartRole.HEAD_FIN`) — they share the exact same `ParamCatEarBounce` spring & smile-perk math with zero LED tinting. To keep existing `cat_ear_*` IDs, set `"ledGlow": false` on each ear part in `rig.json` instead; once no emissive `cat_ear_*` or `glowOverlay` part remains, `capabilities.ledGlow` turns off and the LED toggle disappears.

### Pitfall D: Unintended Bust Warp & V-Neck / Sailor Back-Collar Occlusion
1. **Explicit bust opt-in**: `resolveRigBust()` in `src/characters/parseRig.ts` leaves bust physics off (`null`) whenever `bust` is omitted or `false` in `rig.json`. Declare an explicit `bust` object (`{ left, right, radius, amount }`) only for characters that should deform a chest region.
2. **Back-collar neck seam**: For V-neck or sailor uniforms with a visible back-collar lining, keeping the lining on `jacket_torso` (`zIndex 7`) draws it in front of the bare neck (`body_inner`, `zIndex 4`). Split that inner back-collar region into `collar_back` placed behind `body_inner` so the extended neck sits naturally inside the collar.

## 4. Authentic Anime Rendering Conventions (anime visual harmony)
Real anime & commercial VTuber models intentionally break strict 3D occlusion to keep expressions readable through bangs:
1. **Translucent Brows Over Bangs**: After drawing `hair_bangs`, draw a second pass of `brow_L` and `brow_R` on top of bangs at **`alpha = 0.68`** so raised/furrowed brows always read cleanly.
2. **Translucent Upper Lashes Over Bangs**: Draw a subtle second pass of `eye_L_lashes_upper` and `eye_R_lashes_upper` over `hair_bangs` at **`alpha = 0.28`** so eye contours stay crisp behind hair strands.
3. **Dynamic Bangs Cast Shadow (`u_mode == 3`)**: Immediately after `face_base` (and before eyes/brows), render `hair_bangs` in a tinted multiply/shadow shader mode (`u_mode == 3`, soft cool-indigo tint, low opacity, offset horizontally by `AngleX` and vertically by `offsetY * (1 + body6Dof.posZ * 0.13)`) clipped onto `face_base` to cast realistic forehead shadows.

## 5. Physics3 Coupled Pendulum Tuning (`src/engine/physics.ts`)
Run 11 independent `MultiPendulumChain` instances (`PHYSICS_CHAIN_SPECS` in `physicsChains.ts`) plus a 2D under-damped bust spring (`stepBust` → `ParamBustX` / `ParamBustY`) updated with clamped `dt = clamp(dtRaw, 0.001, 0.05)`:
- `hairFront` (1-stage bangs), `hairSide` (2-stage mid+tip cascade), `hairBack` (2-stage S-wave)
- `ahoge` (1-stage, low damping `3.6`, high reaction `1.45` for springy bounce)
- `catEar` (1-stage stiff spring `stiffness: 88` for articulated ears/headgear)
- `eyeJellyX` / `eyeJellyY` (two 1-stage chains driven by gaze velocity + head acceleration; drives glossy iris highlights)
- `lashWiggle` (1-stage high-frequency `stiffness: 120` outer lash micro-wiggle on blink)
- `skirt` (1-stage heavy cloth `length: 1.45, stiffness: 32`), `ribbon` (2-stage whip `damping: 3.1`), and a 3-stage `tail` S-wave chain along `pivot → bounds center` (`tail` / `tail_*` and legacy `whale_tail*`)
- `stepBust` (2D under-damped chest spring outputting `ParamBustX` / `ParamBustY` for local torso mesh deformation)
- Plus organic auto-blink timer (`2.2–5.0s` randomized interval) and chest breathing (`sin(t)`).
- Per-rig chain tuning in physical units: `"physics": { "chains": { "hairBack": { "frequencyHz": 0.55, "dampingRatio": 0.25 } } }` (chain names `hairFront`, `hairSide`, `hairBack`, `ahoge`, `catEar`, `eyeJellyX`, `eyeJellyY`, `lashWiggle`, `skirt`, `ribbon`, `tail`; 0.2–5 Hz, ζ 0.02–2). The value is the slowest stage's natural frequency at the default sliders; the other stages keep their ratios and the sliders still multiply. Omit it to keep the engine defaults (`src/engine/physicsChains.ts`). `suggestChainFrequency({ strandLengthPx, figureHeightPx })` in `scripts/rigkit/index.mjs` estimates a strand's frequency as a hanging chain.
