# Nano Banana 3 Batch Split Template (4 passes, any finished artwork)

This is the **default first step of Phase 1**: run it on the master image (or on finished full-body art used as the master) before any per-part prompt. It gets the first ~21 registered parts (22 files with the background) out of one image with four API calls, so a batch of 10–20 characters is practical. The 47-part hierarchy in [nb3-part-decomposition.md](./nb3-part-decomposition.md) is still the target: generate the parts this template does not produce (§4) with the per-part prompts there. When no API key is available for the script, fall back to per-part prompts for everything.

Script: [`scripts/nb3-batch-split/batch_split.py`](../../../../scripts/nb3-batch-split/batch_split.py). Prompts: `scripts/nb3-batch-split/prompts/p1_body.txt` … `p4_eyes.txt` (edit them there, the script reads them at start).

Field-tested on 2026-12-12 with 17 full-body anime illustrations (1152×2048 to 2144×3840, 14 different characters): 17/17 finished, 20–22 files each (background included), restack colour difference 3.9–9.8 per channel (0–255) inside the character, about 30 minutes wall time at 8 concurrent calls.

## 1. Pass structure

One call returns at most 6 layers (layer 0 = background or "everything else", 1–5 = parts). Each pass locates the next crop, so passes run in this order: **P1 → (P2 ∥ P3) → P4**. Different images run fully in parallel.

| Pass | Input | Layers returned |
|---|---|---|
| P1 body | whole image, padded to the nearest supported ratio (`9:16`, `2:3`, `3:4`, `1:1`), `2K` | 0 background · 1 back hair + tail/wings/cape behind the body · 2 body (neck, torso clothing, skirt, legs, shoes; no arms) · 3 both arms + hands + held props · 4 whole head · 5 head accessories (hats, horns, animal ears, hairpins) |
| P2 face | square crop around the P1 head layer, upscaled to 1536 | 0 everything else · 1 face base (features and hair removed, forehead painted complete) · 2 brows · 3 eyes (whole) · 4 nose + mouth |
| P3 hair | same crop as P2 | 0 everything else (forehead painted complete) · 1 front bangs + ahoge · 2 side hair, viewer's left · 3 side hair, viewer's right |
| P4 eyes | square crop around the P2 eye layer, side = 1.4 × width of both eyes, upscaled to 1536 | 0 bare skin · 1 sclera · 2 iris as a full round disc, no highlights · 3 highlights · 4 upper lashes + crease · 5 lower lashes + lower rim + inner-corner outline |

Crop rules:

- Long side locks drag the P1 head layer down to the waist. Cap the head crop height at **1.25 × head width** so the face stays large.
- The eye crop must leave each eye at least ~400 px wide in the 1536 input; below that the model merges lashes into the iris.
- Do not write `girl` or `skull` in prompts. They trip the content filter (`HTTP 400 prohibited_content`); `anime character` and `top of the head` pass.

## 2. Registration is mandatory

Nano Banana 3 **regularly returns a part zoomed and shifted** even with the canvas-lock wording. In the 17-image run, the P1 head layer came back ×2.1–×2.95 too large on 3 images; cropping by that layer cut the torso instead of the face.

After every pass, before using any layer:

1. Run SIFT on the pass input and on each layer's opaque pixels; match with Lowe's ratio 0.75.
2. Fit a similarity transform (`cv2.estimateAffinePartial2D`, RANSAC, 3 px threshold). Accept it with ≥ 10 inliers and a scale between 0.25 and 4.
3. Warp the layer back. Leave it untouched when the fit is within 0.6 % scale and 2 px shift.
4. Small parts with too few features (highlights, lashes) borrow the transform of layer 0 of the same pass (crop passes only; P1 layer 0 is a blank background).
5. Stop the image if the registered P1 head layer still starts below half the image height or spans more than 80 % of its width. Do not spend P2–P4 calls on a bad crop.

Record every fix in the image's `manifest.json` (`passes.<pass>.registration`) so the user can see which layers were moved.

## 3. Long side hair and braids

P3 only sees the head crop, so side locks and braids that hang to the chest are cut at the crop edge, and the P1 body layer paints clothing where they were. Fix it without another call: take the P1 head layer **outside** the head crop (keep a 3 % overlap at the bottom edge), split it at the crop's vertical centre line, and composite each half **under** the matching `hair_side_R` / `hair_side_L` layer.

## 4. Output

Four calls return 21 layers (6 + 5 + 4 + 6). They become **22 files: 21 character parts + 1 background** (9 single parts, counting the two side-hair files, plus 6 eye/brow parts split into `_R`/`_L`). A part file that comes out empty (every pixel below alpha 16) is not written; the background always is. No headwear drops one file. The `_R` and `_L` halves of a split layer are checked separately: a lower lash that is too faint on one side drops one, an empty lower-lash layer drops two. A faint layer with no empty gap between the eyes is not split and goes whole to `_R`; check it on `contact.jpg`. The 17-image test gave 20–22 files per image; fewer is possible.

Every part is a full-canvas RGBA PNG at the source resolution (height capped at 2752 px, which is what P1 returns), stacked in filename order. `_R` is the character's right = viewer's left, as in `scripts/process_rig.mjs`. Eye and brow layers are split at the emptiest column between the two eyes.

| File | Studio part ID | Notes |
|---|---|---|
| `00_background` | — | opaque; drop before rigging |
| `01_back_hair` | `back_hair` | includes tails, wings, rear cape; split `whale_tail` etc. by hand |
| `02_body_inner` | `body_inner` | neck, torso, skirt, legs and shoes in one layer |
| `03_arms` | `arm_R` + `arm_L` | both arms and held props; cut into `arm_R` / `arm_L` by hand |
| `04_face_base` | `face_base` | ears are still attached |
| `05_nose_mouth` | `nose` + `mouth_closed` | no mouth kit yet |
| `06_eye_{R,L}_sclera` | `eye_*_sclera` | |
| `07_eye_{R,L}_iris` | `eye_*_iris` | |
| `08_eye_{R,L}_highlight_main` | `eye_*_highlight_main` | main and sub highlights together |
| `09_eye_{R,L}_lashes_lower` | `eye_*_lashes_lower` | sometimes faint or empty |
| `10_eye_{R,L}_lashes_upper` | `eye_*_lashes_upper` | crease line included |
| `11_brow_{R,L}` | `brow_*` | |
| `12_hair_side_R`, `13_hair_side_L` | `hair_side_*` | extended per §3 |
| `14_hair_bangs` | `hair_bangs` | ahoge included |
| `15_headwear` | `cat_ear_*` / `head_fin_*` / accessories | all head accessories together |

Not produced by this template (do them with the per-part prompts of [nb3-part-decomposition.md](./nb3-part-decomposition.md)): independent ears, `neck_shadow`, the AIUEO mouth kit, closed/starry eyes, `eye_*_highlight_sub`, `eye_*_crease`, separate skirt and jacket, arms split per side. Downscale the parts onto the `864×1152` (or headroom-padded `3:4`) master canvas before feeding a `rigkit` recipe.

Each image folder also gets `compare.jpg` (original | restacked parts), `contact.jpg` (all parts on magenta) and `manifest.json` (crop boxes, part bounds, registration log, restack difference).

## 5. Known limits

- This is generative editing, not matting. Hidden areas (back hair behind the body, forehead, full iris disc, under-clothes) are painted by the model and can drift from the original style.
- Garments that sit both in front of and behind the body (open jackets, capes) can only go to one layer. In the field test, an open jacket went to the back layer and its front panels disappeared under the body layer; a dark sock came back white.
- Highlights and lower lashes are tiny; check them on `compare.jpg`.
- Bangs are one layer. Splitting them into crown + left/center/right pieces was tried separately: the crown layer ignored its "top third only" boundary, so it is not part of this template.
- Rarely the API rejects a normal 1536 px input with `input token count … exceeds 131072`. The script retries it; a rerun reuses every cached pass.
- Respect the source art licence. Non-commercial (`NC`) sources stay non-commercial after splitting.

## 6. Repaint rules

Nano Banana 3 repaints every hidden area; these rules say what it may change and what it must fill.

### 6.1 Written into the prompts (field-tested)

- **Visible pixels stay as drawn.** Every pass begins: keep each layer at the exact original position, scale, line art and colours; do not redraw or restyle anything visible in the original.
- **Hidden areas are painted complete, in the original style**:

| Part | What must be filled |
|---|---|
| back hair (P1) | everything the head, body and arms cover |
| body (P1) | neck, shoulders and torso under the hair, arms and held items |
| arms (P1) | shoulders under the hair |
| head (P1) | chin and face outline |
| face base (P2) | forehead, temples and cheeks in clean skin where the hair, eyes and brows were |
| layer 0 of P3 | forehead, brows and temples in clean skin where the bangs were |
| brows (P2), upper lashes (P4) | the parts the bangs cover |
| bangs (P3) | up to the hair parting |
| side hair (P3) | from the root under the bangs down to the tip (past the crop: §3) |
| sclera (P4) | the parts the iris and lashes cover, with a natural curved lower edge |
| iris (P4) | a full round disc, including what both eyelids hide; iris colour where the highlights were |
| bare skin (P4 layer 0) | skin colour where the eyes, lashes, brows and hair were |

### 6.2 Recommended, not yet in the prompts (not field-tested)

The neck rule comes from the per-part workflow in [nb3-part-decomposition.md](./nb3-part-decomposition.md) §3; the rest is common Live2D cutting practice. Add them to `prompts/*.txt` when a character needs them, and try 2–3 images before a full batch:

- **Overlap at cuts.** Where one piece meets another (bangs and side hair, head and neck, arms and body, and any later per-part split such as side hair upper/lower or skirt tiers), extend each piece a little past the cut. Never a flat cut edge, or a gap opens when the pieces move.
- **Under-layers reach far enough.** P1 asks for the neck "complete" but not how far: run it well up under the chin (the 47-part spec uses `+24px` past the chin line on an `864×1152` canvas). P2 paints clean skin on the face base where the hair, eyes and brows were, but not where the nose and mouth were; ask for that too when the mouth will be swapped.
- **Shadow colour for covered areas.** Areas of a piece that will stay mostly covered can be filled with that piece's shadow colour, which hides seams when it peeks out.
- **Shadows are parts.** Cast shadows (bangs on the forehead, chin on the neck) are often deleted as dirt. If a shadow must stay, say so: "the shadow itself is a part to keep".

Wording added to the prompts must still avoid `girl` and `skull` (§1).

### 6.3 Checking repainted areas

The restack difference (§4, `manifest.json`) only measures what is visible in the original, so a wrong repaint under another part scores perfectly. Check by eye:

1. `contact.jpg`: each part alone on magenta. Look at the repainted areas: lineart that stops, colour shifts, missing pattern, a straight cut at a crop edge.
2. `compare.jpg`: original next to the restack. Look for things that changed or vanished in the visible picture (a garment moved to the wrong layer, a sock that changed colour).
3. Fix one part at a time: regenerate it with a per-part prompt, or paint it by hand ([FAQ](../../../../docs/FAQ_REMAKE.md): small edits go straight into the part PNG).
