# Self-Contained Packaging, Visual QA, Demo Video & Cloudflare Deployment

## 1. Zero-CDN Self-Contained Build Configuration
Serve `dist/` over HTTP and test built-in characters with external requests blocked. Test online packages separately.
1. **`config/vite.config.ts`**: Set `base: './'` so all JS, CSS, PNG, JSON, and WASM paths resolve relatively.
2. **Fonts**: Use system UI / CJK font stack in `src/index.css` (`-apple-system, BlinkMacSystemFont, "PingFang SC", "Noto Sans SC", ...`) — remove any Google Fonts `<link>` tags.
3. **MediaPipe**. Verify the [local model and runtime](./studio-ui-tracking-mobile.md) in the built output.
4. **Rig manifest**. Resolve each built-in rig's `parts[].src` from the Studio base URL. Check the files named by the deployed rig, including optimized WebP textures.
5. **Startup packs for self-hosted builds**: build with `VITE_LOCAL_AVATARS=1` and put each pack folder (the same `pack.json` + `rig.json` + textures layout as a local ZIP) under `public/avatars/` before building, or `avatars/` next to `index.html` in `dist/`. List the folders in `avatars/index.json` as `{ "packs": ["my-pack"] }`; a static host cannot list directories. Entries must be relative folders inside `avatars/` (no `..`, absolute paths or URLs), the index must be served as JSON, and each pack goes through the local pack validation. Broken packs show one toast and never block startup. Without the flag the build never requests `avatars/` (`src/packages/localAvatarsFolder.ts`).

## 2. Playwright Visual QA Protocol
Never ship without inspecting rendered WebGL screenshots on both desktop and mobile viewports.

Launch Playwright Chromium with hardware/ANGLE WebGL flags (use `channel: 'chrome'` if the bundled headless shell binary is missing or mismatched):
```js
const browser = await chromium.launch({
  headless: true,
  args: ['--use-gl=angle', '--use-angle=metal', '--enable-webgl', '--ignore-gpu-blocklist'],
});
```

### Headless QA Setup Notes (Current Studio)
1. **Target character URL**: Open `/?char=<id>` for built-in packs (or `/?pkg=<owner>/<repo>` for decentralized GitHub packages).
2. **First visit**. Open the home page in a fresh context. Check that the tour invitation leaves controls usable and music starts off.
3. **Optional services**. On a bare static host, record unavailable presence and iPhone bridge requests separately. Use the real services when testing those features.

### Mandatory Verification Matrix
1. **Desktop `1440×900` (`deviceScaleFactor: 1`)**:
   - Neutral idle pose (verify full framing, crisp chrome, zero logo/clutter)
   - Expression presets (`Happy`, `Wink`, `Starry`, `Shy Pout`) + AIUEO vowels
   - Combined head/body tilt (`AngleX ±18°, AngleY ±12°, BodyAngleZ ±10°`) — verify zero head-neck detachment and zero diagonal eye shearing
2. **Mobile `390×844` (`deviceScaleFactor: 2, isMobile: true, hasTouch: true`)**:
   - Home view (character full body + floating mode pill + 6-tab dock)
   - `Emotes` sheet open (verify ahoge & cat ears stay clear of the top bar; face sits centered above the sheet)
   - Dark mode + `Camera` sheet idle (verify zero empty PiP card overlapping the character)
   - With permission to use the camera, verify the active privacy preview and live tracking telemetry. Otherwise record that camera tracking was not tested.
3. **Hard Pass Criteria**:
   - Investigate page and console errors. Require every necessary asset to load and decode, including on hosts that serve HTML for missing paths.
   - Inspect every captured screenshot before declaring success.

## 3. Optional Showcase Video Recording (`window.__studioDemo`)
Studio exposes `window.__studioDemo` in `App.tsx`. A recording script can use `setRenderView` and `setCursorTarget` to frame the shot.
- Use smooth, natural angle bounds (`|AngleX| <= 20°`, `|AngleY| <= 14°`) to avoid uncanny poses.
- Demonstrate cursor follow, expressions, AIUEO lip-sync, hair and skirt motion, wireframe and dark mode. Label simulated landmarks in any demo that uses `setMockTracking`.
- Capture via Playwright `recordVideo` (or frame sequence) and transcode to H.264 MP4 (`yuv420p`, `faststart`) using `ffmpeg`.

## 4. Static Archive & Cloudflare Workers Static Assets Deployment

1. Run `pnpm run build`. For a static handoff, archive the contents of `dist/` with `index.html` at the archive root. Exclude local metadata such as `.DS_Store`.
2. For an authorized Cloudflare deployment, check the target in [the Studio configuration](https://github.com/Misakago/langcore-live2d-studio/blob/main/config/wrangler.jsonc). Keep its Worker entry, asset and Durable Object bindings, migrations and API routing together. Follow the [deployment guide](https://github.com/Misakago/langcore-live2d-studio/blob/main/docs/DEPLOYMENT.md). Local deployment requires a separately installed Wrangler CLI.
3. Check the current entry chunk, parse `model/rig.json`, decode its textures and verify the local tracking files. A single-page app can return HTML with HTTP 200 for a missing asset. On the Worker site, also check that `GET /api/presence` returns JSON with a numeric `count`.

## 5. Zero-Deploy Decentralized GitHub Package (`?pkg=owner/repo`)
For sharing a new character without forking the Studio or deploying a Cloudflare Worker, publish a **public** GitHub repository based on `Misakago/langcore-live2d-package-template`:
1. **Layout**:
   - `langcore.json` (`schema: 1`) declaring `characters: [{ id: "<id>", pack: "characters/<id>/pack.json" }]` (remove template sample accessories/plugins if unused, since `?pkg=` auto-wears declared accessories).
   - `characters/<id>/pack.json` with `"assetBase": "."`, `"rig": "rig.json"`, and `"order": 100`.
   - `characters/<id>/rig.json` (`schema: 2`, `parts[].src` normalized to `"parts/<partId>.png"`), `avatar.png`, `LICENSE.md`, and `parts/*.png` (all ASCII filenames, `<= 128` parts, canvas `<= 4096×4096`).
2. **Live share URL**:
   - Track `main` automatically (recommended for ongoing updates): `https://langcore-live2d-studio.togetherconsider.workers.dev/?pkg=<owner>/<repo>` (Cloudflare Workers / local dev resolves the floating branch to an immutable commit SHA via `/api/github-ref` with a 60s edge cache so both manifests and PNGs load coherently from `cdn.jsdelivr.net/gh/.../@<sha>`; static deployments without `/api/github-ref` fall back to same-origin `raw.githubusercontent.com` with `?v=<contentHash>` cache tagging — if you repaint PNGs without changing `rig.json` bounds on a static deployment, bump `rig.json`'s `version` field).
   - Pin an immutable release tag: append `@v1.0.0` (skips branch resolution and loads both manifests and PNGs directly from jsDelivr's immutable cache).
3. **Smoke test**: Verify `HTTP 200` on `langcore.json`, `characters/<id>/pack.json`, `characters/<id>/rig.json`, `avatar.png`, and a part PNG via GitHub Raw / jsDelivr before sharing.
