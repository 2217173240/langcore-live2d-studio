# Publishing SAR Cards on GitHub

SAR cards use the same GitHub package system as characters, accessories and plugins: list the card files in `langcore.json` at the root of your public repository, and others can use them by entering `owner/repo` or opening a share link. No PR and no redeploy needed.

SAR cards use the same GitHub package format as characters, accessories and plugins: list the card files in `langcore.json` at the root of your public repo, and anyone can load them with `owner/repo` or a share link. No PR, no redeploy.

## 1. Make the Cards

In the Studio top bar, click **SAR Card → Card library**. Create card faces and effects on the **Upload** page, or click **Save to card library** on the **In use** page to save the whole card. Exporting a single item gives one `.sarcard.json` file.

Go to **Upload → Publish to GitHub** and click **Export all files** to download a ZIP. Unzip it, put the whole `sar-cards/` folder at the repository root and keep the file names. Copy the `sarCards` snippet from the panel for step 3.

Open **SAR Card → Card library**. Create art and effects under **Upload**, or choose **Save to card library** under **In use** to save the whole card. Exporting one item downloads one `.sarcard.json` file.

Choose **Upload → Publish to GitHub → Export all files**. Unzip the archive and put the entire `sar-cards/` folder in the repository root. Keep the filenames unchanged. Copy the `sarCards` snippet for step 3.

## 2. Put Them in a Repository

Create a repository from the [official template](https://github.com/Misakago/langcore-live2d-package-template) (Use this template), or use an existing LangCore package repository:

```
your-repo/
├─ langcore.json
└─ sar-cards/
   ├─ card-1a2b3c4d.sarcard.json
   ├─ face-5e6f7a8b.sarcard.json
   └─ gold/                      # optional: pictures as separate files
      ├─ char.png
      └─ frame.png
```

Exported files embed their pictures (data URLs), so they work as they are. To make the repo easier to edit, you can split the pictures out as PNG / JPEG / WebP files next to it and write paths **relative to this .sarcard.json**, for example `"character": "gold/char.png"`.

Exported files embed their pictures (data URLs) and work as they are. To keep the repo easier to edit, you can move pictures out as PNG / JPEG / WebP files and write paths **relative to the .sarcard.json**, e.g. `"character": "gold/char.png"`.

## 3. Write langcore.json

```json
{
  "schema": 1,
  "name": "My SAR Card Pack",
  "author": "your-name",
  "license": "CC BY-NC 4.0",
  "sarCards": [
    "sar-cards/card-1a2b3c4d.sarcard.json",
    { "file": "sar-cards/face-5e6f7a8b.sarcard.json" }
  ]
}
```

`sarCards` can live in the same file as `characters`, `accessories` and `plugins`. Each repository can load up to 24 entries. For more than 24, copy the snippet for each group shown in the panel into separate repositories. If a `sarCards` array already exists, merge the paths into it.

`sarCards` can sit next to `characters`, `accessories` and `plugins` in the same file. Each repo supports up to 24 entries. For larger collections, choose a batch for each repository and copy its snippet. Merge paths into an existing `sarCards` array if present.

## 4. Share

After pushing the files and manifest to your public repository, return to **Publish to GitHub**, enter the actual `owner/repo` or repository URL, select the published item from that repository and copy the generated link. Before sharing, open the link in a new window and confirm it loads the target item. Generating a link does not upload files.

Push the files and manifest to your public repository. In **Publish to GitHub**, enter your actual `owner/repo` or GitHub repository URL, select a published item and copy its generated link. Open the link in a fresh window to check the result before sharing. Generating a link does not upload files.

- Follow `owner/repo` under **SAR Card → Card library → Library → GitHub repos**; its cards join the library and sync each time the card page opens.
- Or share a link: `https://langcore-live2d-studio.togetherconsider.workers.dev/?pkg=owner/repo&sar=card-1a2b3c4d`
  - `sar=` is the card file name with `.sarcard.json` removed, so the link opens directly on that card.
  - `sar=` is the card's file name without `.sarcard.json`; the link opens straight into that card.
- To pin a version, use a tag or commit: `?pkg=owner/repo@v1.0.0` (served via the jsDelivr cache).

## `.sarcard.json` Format

```json
{
  "format": "langcore-sar-card",
  "version": 1,
  "kind": "card",
  "name": "Warm Gold Test Card",
  "author": "your-name",
  "cover": "gold/cover.webp",
  "face": {
    "title": "Test Portrait",
    "rarity": "SSR",
    "background": "gold/bg.jpg",
    "frame": "gold/frame.png",
    "character": "gold/char.png",
    "fit": { "scale": 1.22, "x": 0, "y": 40 }
  },
  "effect": {
    "pattern": 4, "material": 3, "lighting": 2, "motif": 1,
    "holo": 100, "glass": 100, "sand": 100, "depth": 100,
    "colors": { "edgeSpec": "#ffd27a", "metalTint": "#ffb347", "aura": "#ff9e5e" }
  },
  "settings": { "back": 0, "angle": 14, "motion": 80, "speed": 100 }
}
```

| Field | Meaning |
| --- | --- |
| `kind` | `card` for a whole card (face + effect + settings), `face` for a card face, `effect` for an effect |
| `face.background` | Fills the card; defaults to the city background |
| `face.frame` | PNG, about 7:10, with a transparent cut-out window; defaults to the built-in foil frame, which prints `title` / `rarity` on the name plate |
| `face.character` | Transparent PNG standing at the bottom of the card; parts beyond the frame extend outside it; defaults to the live LangCore |
| `face.fit` | `scale` 0.3–2, `x` −500–500, `y` −700–500 (card design pixels) |
| `effect.pattern` | Holo pattern 0–5: starburst, lattice, galaxy ripple, crushed ice, diagonal foil, diamond grid |
| `effect.material` | Material 0–5: quicksand, acrylic, crushed ice, etched foil, matte UV, standard card |
| `effect.lighting` | Lighting 0–3: gallery, rim light, warm gold, moonlight |
| `effect.colors` | `#rrggbb`: `edgeSpec` `edgeBase` `metalTint` `aura` `sand1` `sand2` `part1` `part2`, plus 4 `sequins` |
| `settings.back` | Backdrop 0–2: studio, obsidian, gallery |

## Safety Rules

- Pictures may only be data URLs (png / jpeg / webp), png / jpg / webp on `raw.githubusercontent.com` or `cdn.jsdelivr.net/gh/`, or relative paths inside the repository. Paths must not contain `..` and may only use `A-Z a-z 0-9 . _ - /`. SVG and images from other sites are always refused.
- Pictures may only be data URLs (png / jpeg / webp), png / jpg / webp on `raw.githubusercontent.com` or `cdn.jsdelivr.net/gh/`, or paths inside the repo (no `..`, only `A-Z a-z 0-9 . _ - /`). SVG and other hosts are refused.
- Numbers are clamped to the ranges above, colors must be `#rrggbb`, and one picture is at most 12 MB. A card that fails these checks is skipped without affecting the rest of the repository.
- Numbers are clamped to the ranges above, colors must be `#rrggbb`, and one picture is at most 12 MB. A card that fails these checks is skipped; the rest of the repo still loads.
- Published items are read-only: use, favorite or export them, or click "Make my own copy" under In use.
- Published items are read-only: use, favourite or export them, or pick "Make my own copy" under In use.

> Third-party cards in external repositories are maintained by their authors; this project is not responsible for their content.
