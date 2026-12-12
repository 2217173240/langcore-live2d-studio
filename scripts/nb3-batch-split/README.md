# Nano Banana 3 Batch Split Template

Phase 1 of the `nb3-live2d-studio` skill runs this step first by default: batch-split the master sheet or **finished full-body character art** into Live2D starter parts, then fill the remaining parts one by one per the 47-part spec. Each image takes 4 Nano Banana 3 calls and returns at most 21 character parts and 1 background. Check the composite comparison first, then continue with the missing parts. File names match this repo's part IDs.

Across the historical four-pass samples, 17 character sheets had a front-view restack colour difference of 3.9–9.8, and 8 sets still had transparent gaps behind the face. The new version checks rear-hair coverage separately; shading and motion seams still need visual inspection.

Full rules (four-pass division, cropping, auto-registration, long side-lock handling, output comparison table, known issues) are in [nb3-batch-split-template.md](../../.agents/skills/nb3-live2d-studio/references/nb3-batch-split-template.md).

## How to use

```bash
python -m venv .venv
.venv/Scripts/python -m pip install -r scripts/nb3-batch-split/requirements.txt   # macOS/Linux: .venv/bin/python
export GEMINI_API_KEY=...        # PowerShell: $env:GEMINI_API_KEY="..."; do not commit it to the repo
.venv/Scripts/python scripts/nb3-batch-split/batch_split.py <image or folder> out/split --workers 8
```

- A folder input is processed recursively for every png/jpg/webp inside. `--only name1,name2` runs only the given images; `--exclude keyword` skips images whose file name contains that word (for example `turnaround` skips turnaround sheets).
- Each pass is cached to `raw/<pass>/<hash>/` keyed by the input PNG, prompt, model, endpoint, size, aspect ratio and layer count. When all of these match and the files are complete, the cache is reused offline. Old caches stay in place; regenerating without a matching hash costs API calls. Use the offline command below to inspect existing layers only.
- The model name defaults to `gemini-nano-banana-3`; override it with the `NB3_MODEL` environment variable.
- Prompts are in `prompts/p1_body.txt` … `p4_eyes.txt`; edit them as needed. Do not write words like `girl` or `skull`: the content filter blocks them.

## Checking the first split

1. Trial-run one image first. The script sends the image to the model service; confirm that the material may be uploaded. The key is configured in the local environment only. If you already have transparent layers, [check and bind them directly](../../docs/FAQ_REMAKE.md).
2. First inspect the rear hair shown alone in `rear_hair.png` and the area after the face moves away, then look at `contact.jpg` and `compare.jpg`. Behind the face, continue the shadow colour of the neighbouring nape strands; light hair must also avoid the outer highlights. Check hair roots, shoulders and neck, eyelids and held props.
3. The left/right split uses the centre of the full eye pair from the second pass and finds the column with the fewest valid pixels in the middle region. The character's right side `_R` maps to the viewer's left. If only one side is output, check whether the other side of the source is empty or the whole side has alpha below 16. The background is always written.
4. Check mouth shapes, closed eyes and hem, and add parts as the character needs. After you generate a character pack, run `npm run check:packs`, then test head turns and blinks in the workbench.

## Four-pass division

| Pass | Input | Layers split out |
|---|---|---|
| P1 body | Whole image | Background · back hair (with tail, wings, cape behind the body) · body · both arms and held props · whole head · headwear |
| P2 face | Square crop of the P1 head layer | Face base · eyebrows · eyes · nose+mouth |
| P3 hair | Same as P2 | Bangs (with ahoge), side hair on both sides, separate shadowed rear-hair insert |
| P4 eyes | Square crop of the P2 eyes layer | Sclera · iris (full circle, no highlight) · highlight · upper lashes · lower lashes |

P1 → P2 and P3 run in parallel → P4; different images run fully in parallel.

## Two mandatory post-processes

1. **Auto-registration**: the model often scales or shifts a whole layer (3 of 17 measured sheets had the head layer enlarged 2–3x), so cropping by it would cut into the body. Every pass snaps each layer back with SIFT features and writes the record to `manifest.json`.
2. **Long side-lock completion**: side locks and braids that hang to the chest are cut off by the head crop. The script takes the part of the P1 head layer outside the box and attaches it below the side-hair layers.

## Repaint (inpaint) rules

- **Do not repaint what is visible**: the start of every prompt requires the same position, scale, lines and colours as the source. Visible parts of the source must not be repainted or restyled.
- **Complete what is occluded**: back hair fills in the parts hidden by the head, body and arms; body fills in the neck, shoulders and torso hidden by hair, arms and held objects; arms fill in the shoulders hidden by hair; face base removes the features and hair and fills the forehead, temples and cheeks with clean skin; the iris becomes a full circle (iris colour under the highlight); side locks are completed from root to tip; eyebrows and upper lashes fill in the parts hidden by bangs.
- **Every split must keep the occlusion relationships**. P1 directly completes behind the face, the shoulders/neck and the joints; P2 completes the skin of the whole face; P3 generates the shadowed rear insert in the same pass. Use that insert below the original rear hair only when P1 is missing. Re-verify after a refined replacement too: keep the original that passes checks until the new part passes acceptance.
- **Check and recover**. Before P4 the script checks the inside of the face body and stops that character with a non-zero status when it finds a gap. Read the gap count and the jaw-adjacent luminance in `rear_hair.json`, then compare colours on the same hair lock. To fix it, use a full transparent rear hair at source size and add `--only <character> --rear-hair corrected_rear.png` to the original command. Use `--no-rear-hair <character>` only for characters that really have no rear hair. Still check head turn, tilt up and tilt down on the other successful results.
- **Offline check of existing layers**. From the repo root run `python scripts/nb3-batch-split/check_rear_hair.py rear_hair.png face_base.png check_dir`. Both images must be full RGBA canvases with the same coordinates. This check does not call the model.

Details are in section 6 of the template document.

## Output

Each image returns 22 layers across four passes (6 + 5 + 5 + 6). The shadowed hair insert added in the third pass is only used to composite the rear hair. Final output is at most 21 character parts and 1 background. Empty parts are judged per side independently and skipped when all pixels have alpha below 16.

```
out/split/<image name>/
  parts/        00_background … 15_headwear (_R = character right = viewer left)
  reference/    whole head and both eyes, not split further
  rear_hair.png rear hair layer and face-base displacement check
  rear_hair.json occlusion coverage and luminance reference data
  compare.jpg   source on the left, all parts restacked on the right
  contact.jpg   overview of all parts on a magenta backdrop
  manifest.json crop boxes, part bounding boxes, registration records, restack colour difference
```

This generates starter parts only. Ears, mouth kit, closed eyes, separate left/right arm layers and more are completed per the [47-part spec](../../.agents/skills/nb3-live2d-studio/references/nb3-part-decomposition.md). Before handing off to `rigkit`, run the offline check again on the final rear hair and face base. Splitting does not change the source image licence.

## Summary

Default first step of the skill's Phase 1. Batch-split the master sheet or finished full-body character art into ~21 registered, full-canvas Live2D starter parts (22 files with the background) with four Nano Banana 3 calls per image (body → face ∥ hair → eyes). Every layer is snapped back with SIFT because the model often returns parts zoomed or shifted; long side locks are continued from the body pass. Set `GEMINI_API_KEY`, install `requirements.txt`, run `python scripts/nb3-batch-split/batch_split.py <image-or-folder> out/split`. Rules and the part-ID mapping: [nb3-batch-split-template.md](../../.agents/skills/nb3-live2d-studio/references/nb3-batch-split-template.md).
