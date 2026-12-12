# Instructions for the AI

This folder is a character package exported from LangCore Live2D Studio. The user hands it to you to turn it into a Live2D model that VTube Studio can load directly. Reply in the language the user speaks.

## What is in the package

| File | Purpose |
|---|---|
| `<character>.psd` | Layered PSD, one layer per part, layer names are the part IDs |
| `parts.json`, `parameters.json` | Part table (position, group, hidden by default, anchors) and parameter table |
| `expressions/*.exp3.json`, `reference/` | Studio expressions and reference data |
| `get-vts-kit.py` | Bootstrap script: downloads the conversion kit into `vts-kit/` |
| `PROMPT.md` | The other route: a prompt for rigging by hand in Cubism Editor |

The conversion kit is not in the package; it is a separate project, [langcore-vts-kit](https://github.com/BEIzzI-awa/langcore-vts-kit) (MIT license).

## What to do

1. **Check that it can run**. The conversion only runs on a Windows PC and needs Python 3.9 or newer (`python --version`). If this is not Windows, tell the user right away: the PSD and `PROMPT.md` in this package can still be rigged by hand in Cubism Editor, but the automatic conversion cannot run.
2. **Get the conversion kit**. Tell the user that the next step downloads the conversion scripts from GitHub (about 50 KB; the address is in `get-vts-kit.py`). Once the user agrees, run this in the folder:

   ```
   python get-vts-kit.py
   ```

   The script downloads one pinned version and verifies its SHA-256. If the checksum does not match or the download fails, report the error exactly as it is; do not switch to another address and do not skip the check.
3. **Read the rules first**. Read `vts-kit/AGENTS.md` completely; every later step (checking and installing components, conversion, reviewing check images, putting files into VTube Studio, reporting, what not to do) follows it.

## Rules that apply before you have read `vts-kit/AGENTS.md`

- Do not pass off generated images as rigging results, and do not modify the layer content in the PSD.
- Ask the user before downloading anything or putting files into VTube Studio.
- Do not claim you did something you did not do.
