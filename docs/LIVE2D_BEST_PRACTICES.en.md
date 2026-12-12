# Live2D layers and web rigging in LangCore v2

[简体中文](./LIVE2D_BEST_PRACTICES.md) · **English**

This guide describes the original 38-part LangCore v2 rig. For a new pack, start with the [current layer specification](../.agents/skills/nb3-live2d-studio/references/nb3-part-decomposition.md) and [four-pass split](../scripts/nb3-batch-split/README.en.md). Use the groupings below to decide which details need independent movement.

---

## 1. Preparing a layered PSD

### Face and expressions
| Area | Layers | What to check |
|---|---|---|
| **Face and ears** | `face_base`, `ear_L`, `ear_R`, `nose` | Separate the ears from the face. Turn `ParamAngleX` in both directions. The far ear should disappear behind the cheek as the nose moves across the face. |
| **Eyes** | `sclera`, `iris`, `highlight_sub`, `highlight_main`, `lashes_lower`, `lashes_upper`, `crease` and a `closed` variant per eye | Clip the iris and highlights to the sclera. Give highlights a slight delay and allow the lash tips to settle. Blink during a turn to check that the crease folds with the lid and no iris shows through. |
| **AIUEO mouth** | `mouth_cavity`, `mouth_tongue`, `mouth_teeth`, `mouth_lip_open`, `mouth_closed` | Clip the tongue and teeth to the cavity. Check opening, smile, funnel (O), pucker (U), sideways movement and cheek puff individually, then combine them with head turns. |
| **Eyebrows** | `brow_L` / `brow_R` | Three-dimensional curve deformation via `Y` (up/down), `Angle` (tilt) and `Form` (cubic Bézier arch/frown) |

### Hair, clothing and accessories

- **Hair and headwear**. Separate back hair, bangs, side locks, the crown tuft and each ear. Keep the roots attached to the skull as the tips swing. Check the rear layer by itself for gaps behind the face.
- **Body and clothing**. Separate the arms at the shoulders, allow the chest and skirt to move independently, and give ribbons their own motion. Check the overlap between collar, neck shadow and jaw when looking down.

---

## 2. How the web renderer uses the parts

Studio uses TypeScript and WebGL2 without a Cubism SDK dependency. The table links the rigging concepts in the reference design to their implementations.

| Technique | Reference | Implementation |
|---|---|---|
| 2.5D character rendering | Inochi2D, Inox2D and `@ikijs/engine` | [WebGL2 renderer](../src/engine/webglRenderer.ts) draws the rig’s textured meshes in order. |
| Surface and path deformation | Warp and path deformers | [Bézier warps](../src/engine/bezierWarp.ts) use cubic surfaces for broad areas and curves for details such as lashes, brows and lips. |
| Clipping | Clipping IDs and dynamic masks | The [renderer](../src/engine/webglRenderer.ts) uses the stencil buffer to confine eye and mouth details to their masks. |
| Secondary motion | Physics3 pendulums | [Physics](../src/engine/physics.ts) uses `MultiPendulumChain` for hair, eye highlights, lash tips, skirts and ribbons. |
| Face tracking | ARKit blendshapes and One Euro filtering | The [face tracker](../src/engine/faceTracker.ts) maps MediaPipe signals to rig parameters. [Audio lip sync](../src/engine/audioLipSync.ts) can drive the mouth from sound. |

For a quick review, compare the neutral pose with turns in both directions. Blink, open the mouth and tilt the torso at each angle. Check the neck seam, hair roots, far eye and edges of the mouth before tuning motion.
