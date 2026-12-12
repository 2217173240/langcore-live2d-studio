# VTube Studio export

The browser writes a layered PSD and its rigging inputs. A VTS model needs a separate binding and compilation step. The supported workflows are documented in `vtsKit/AGENTS.export.md`, which ships as `AGENTS.md`.

## Layer contract

- Read `parts.json` in ascending draw order. Bounds, pivots, anchors and `grip.at` use PSD pixels. The native canvas, motion settings and bust anchors in `rigUnits` use the Studio coordinate system. Multiply canvas distances by `scale` once. Compare `textureSize` against exported bounds to identify resampling.
- Keep every PSD source layer available for rigging. [PSD2Live 3.8.2](https://github.com/tsunehimatoi/psd2live/releases/tag/v3.8.2) can leave hidden meshes permanently invisible even after assigning opacity keys. The merged preview shows the resting pose. Preserve `sourceVisible` and `sourceOpacity` independently from the legacy converter’s `hidden` switch. A closed-eye line or alternate mouth uses animation controls, never a manual prop hotkey.
- Preserve `clipBy` by ID. The local binding helper uses the declared masks and welds the gripping mesh to the held mesh. Check both the baked contact location and drift during motion. The generated geometry can move a weld slightly from its authored point.
- Changes to expressive mouth curves should update both the renderer and `bind-studio.py`. The latter samples the two-dimensional pucker and jaw curve. Mask the parent group so a funnel blend shape cannot bring back individual teeth or lips. Check the sleepy, surprised and shy expressions with and without speech.

The standard set exports seven expressions. Expressive packs export 25, unless the live setting disables articulation. Keep the first seven number keys and key 8 for reset. The local helper maps the remaining presets to Right Shift or Right Control with numpad 1–9. Validate unique names, file references and keys across all three profiles. The target scales positive eye opening offsets so a blink still reaches zero. It caps the Studio jaw offset at 0.90 so laughter can still move with speech.

## Verify a change

Run `node --test tests/poseChecks.test.mjs tests/vtsFidelity.test.mjs tests/vtsKitFiles.test.mjs`. Export a real pack, unzip it and run `node check-vts.mjs --source`. Compare the 35 legacy cases and 1,960 grid poses independently. Each grid pose starts at `reset`, then applies `parameters` as absolute inputs. The five extended mouth controls apply only when the pack opts in.

For an installed PSD2Live 3.8.2 and the pinned [v0.1.0 conversion kit](https://github.com/BEIzzI-awa/langcore-vts-kit/releases/tag/v0.1.0), run `python3 bind-studio.py "/Applications/PSD2Live.app"` inside a fresh export. The local workflow has been exercised on macOS arm64. Read the resulting binding report and both target loss reports. Reopen and edit a copy of the project, then re-export. Validate the packaged `model/` using `node check-vts.mjs studio-build/run-01/model`. A file-only check deliberately returns 2 when Core evidence is unavailable. The Windows kit’s own run folder can be checked with `node check-vts.mjs vts-build/run-01`.

Keep the default profile limited to [built-in VTS inputs](https://github.com/DenchiSoft/VTubeStudio/wiki/VTS-Model-Settings). Each Live2D output has a single driver. The optional iPhone and VBridger profiles live outside the model folder. Replace only the settings file, with VTS closed and the existing file backed up. Confirm the custom inputs and polarity in the actual plug-in. Replay the five action clips and the separate idle and tracking-lost loops. The host owns reacquisition and [parameter priority](https://github.com/DenchiSoft/VTubeStudio/wiki/Interaction-between-Animations%2C-Tracking%2C-Physics%2C-etc.). Model shortcuts use [F13–F17](https://github.com/DenchiSoft/VTubeStudio/blob/master/Files/RestrictedRawKey.cs), leaving the original 1–8 controls intact.

Keep visual review, Cubism Core, host tracking, OBS and distribution rights separate. A local build, a parameter count and a nonempty render cannot sign off those checks. Never bundle third-party runtimes or private machine paths in the deliverable.
