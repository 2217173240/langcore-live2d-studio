# Commercial-Grade Live2D Production Best Practices and Web Open-Source Architecture Guide (LangCore v2)

This document summarizes in-depth research from the official Live2D Cubism documentation, the workflows of professional commercial VTuber riggers (VBridger / Jelly Eye / AIUEO mouth charts / Physics3 multi-stage pendulums) and the open-source web 2.5D mesh deformation stack (Inochi2D / WebGL2 Bézier FFD), all applied to this project's **38-part commercial-grade LangCore Live2D Studio**.

---

## 1. Live2D Official PSD Parting (パーツ分け) and Commercial-Grade Detail Standards

### 1. Fine Facial Parting (the core of commercial competitiveness)
| Area | Official/commercial layer split | Key rigging principle |
|---|---|---|
| **Face and both ears** | `face_base` (earless face model) + `ear_L/R` (separate left/right ears) + `nose` (separate nose tip) | When the head turns left/right (`AngleX`), both ears use **inverse depth parallax** to hide behind the cheeks, and the nose tip gets the **highest positive parallax at `+1.24`**, instantly creating a solid 2.5D sense of volume |
| **Jelly Eye 7-layer structure (per eye)** | `sclera` (sclera mask) → `iris` (iris body) → `highlight_sub` (cyan secondary highlight) → `highlight_main` (main highlight) → `lashes_lower` (lower lashes) → `lashes_upper` (upper lashes) → `crease` (eyelid crease) + `closed` (smiling closed eye) | The sclera acts as a **WebGL2 Hardware Stencil Mask**; the main/secondary highlights are bound to independent low-damping **Eye Jelly liquid physics** that rebound slightly after the eyeball settles; the upper lashes use **cubic Bézier path deformation** plus micro-tremor physics at the outer corner; the crease lifts as the eye opens and folds when it closes |
| **AIUEO + VBridger 5-layer mouth** | `mouth_cavity` (inner mouth mask) → `mouth_tongue` (tongue) → `mouth_teeth` (upper teeth) → `mouth_lip_open` (open lip line) + `mouth_closed` (closed lip line) | `mouth_cavity` acts as a hardware stencil mask clipping the teeth and tongue; supports the full VBridger extension set `OpenY / Form / Funnel(O) / Pucker(U) / MouthX(lopsided smile) / CheekPuff(puffed cheek)` |
| **Eyebrows** | `brow_L` / `brow_R` | Three-dimensional curve deformation via `Y` (up/down), `Angle` (tilt) and `Form` (cubic Bézier arch/frown) |

### 2. Hair, Clothing and Accessory Parting
- **Hair and headwear**: `back_hair` (three-stage coupled pendulum S-wave) + `front_hair` (front bangs + independent three-stage pendulum side hair) + `ahoge` (independent high-elasticity ahoge) + `cat_ear_L/R` (independent mechanical cat-ear springs + shader-driven cyan-green neon LED glow).
- **Body and clothing**: `arm_L/R` (arms with independent shoulder joints and techwear puff sleeves, naturally tucked behind the jacket's shoulder collar) + `body` (22×26 multi-region weight mesh: chest breathing, two-stage pleated skirt cloth swing and flare, independent inertia for the waist bag and blue badge) + `ribbon_L/R` (independent hanging techwear ribbons with three-stage whip-tip physics) + `neck_shadow` (neck and jaw shadow that shifts and deepens dynamically as you look down or turn your head).

---

## 2. Web-Side 2.5D Best-Practice Stack Without the Official Live2D SDK

| Module | Industry open-source reference | Implementation in this project |
|---|---|---|
| **Open-source 2.5D puppet architecture reference** | **Inochi2D / Inox2D** (Rust + WASM + WebGL2), `@ikijs/engine` | In-house **TypeScript + WebGL2** engine with zero closed-source dependencies (no Cubism commercial licensing restrictions) |
| **Surface and path deformation math** | Live2D Warp Deformer (Bernstein polynomial surface FFD) & Path Deformer | `src/engine/bezierWarp.ts`: 4×4 **cubic Bézier surface deformer** (cheek puff, slight jaw open, back-hair S-wave) + 1D **cubic Bézier path deformer** (lashes/eyebrows/lips) |
| **Hardware clipping mask** | Live2D Clipping ID / Inochi2D Dynamic Masking | WebGL2 **Hardware Stencil Buffer** (sclera clips the iris and highlights, inner mouth clips the teeth and tongue) |
| **Multi-stage pendulum physics** | Live2D Cubism **Physics3** (multi-cascade pendulum ODE) | `MultiPendulumChain` (10 coupled multi-stage pendulums: mid/tail hair two-stage cascade lag, jelly-eye XY sway, lash micro-tremor, skirt, ribbons, ahoge) |
| **Real-time high-precision face capture** | **VBridger** ARKit 52 + **One-Euro Filter** (CHI 2012 adaptive low-pass filter) | MediaPipe Face Landmarker (GPU Delegate) 52 blendshapes + per-channel **One-Euro Filter** (zero jitter at rest, zero lag on fast turns) + microphone audio lip-sync |
