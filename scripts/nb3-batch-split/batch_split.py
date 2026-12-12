"""Batch-split anime character art into Live2D starter parts with Nano Banana 3.

Usage:
    python batch_split.py <image or folder> <out_dir> [--workers 8] [--only name1,name2] [--exclude word1,word2]

Template (see .agents/skills/nb3-live2d-studio/references/nb3-batch-split-template.md). Per image, 4 calls:
    P1 body   (whole image)          -> back hair / body / arms+props / head / headwear
    P2 face   (head crop, after P1)  -> face base / brows / eyes / nose+mouth
    P3 hair   (head crop, after P1)  -> bangs / side hair x2 / shadowed rear insert (alongside P2)
    P4 eyes   (eye crop, after P2)   -> sclera / iris / highlight / upper lashes / lower lashes
Every returned layer is snapped back onto its input with SIFT (Nano Banana 3 often zooms the head layer).
Each pass is cached in <out>/<name>/raw/<pass>/<request hash>/.
Final parts are full-canvas RGBA PNGs in <out>/<name>/parts/, stacked in filename order, named with
this Studio's part IDs (_R = character's right = viewer's left).

Environment: GEMINI_API_KEY (required on cache miss), NB3_MODEL (default gemini-nano-banana-3).
Prompts live in prompts/<pass>.txt next to this script; edit them there.
"""
import argparse, base64, hashlib, io, json, os, pathlib, re, sys, threading, time, traceback, urllib.error, urllib.request
from concurrent.futures import ThreadPoolExecutor
import numpy as np
from PIL import Image, ImageDraw
from check_rear_hair import inspect_rear_hair

MODEL = os.environ.get("NB3_MODEL", "gemini-nano-banana-3")
URL = "https://generativelanguage.googleapis.com/v1beta/interactions"
MAX_H = 2752                      # final canvas height cap (P1 comes back at ~2752 px tall anyway)
ASPECTS = {"1:1": 1.0, "2:3": 2 / 3, "3:4": 3 / 4, "9:16": 9 / 16}
LOCK = threading.Lock()

PROMPT_DIR = pathlib.Path(__file__).resolve().parent / "prompts"
PROMPTS = {p.stem: p.read_text(encoding="utf-8") for p in sorted(PROMPT_DIR.glob("p*.txt"))}

# final part list: (file name, pass, layer index, split into character-R/L halves)
PARTS = [
    ("00_background", "p1_body", 0, False),
    ("01_back_hair", "p1_body", 1, False),          # back hair + tail / wings / cape behind the body
    ("02_body_inner", "p1_body", 2, False),         # neck, torso clothing, skirt, legs, shoes
    ("03_arms", "p1_body", 3, False),               # both arms + held props; split arm_R / arm_L by hand
    ("04_face_base", "p2_face", 1, False),
    ("05_nose_mouth", "p2_face", 4, False),
    ("06_eye_sclera", "p4_eyes", 1, True),
    ("07_eye_iris", "p4_eyes", 2, True),
    ("08_eye_highlight_main", "p4_eyes", 3, True),
    ("09_eye_lashes_lower", "p4_eyes", 5, True),
    ("10_eye_lashes_upper", "p4_eyes", 4, True),    # includes the eyelid crease
    ("11_brow", "p2_face", 2, True),
    ("12_hair_side_R", "p3_hair", 2, False),        # viewer's left = character's right
    ("13_hair_side_L", "p3_hair", 3, False),
    ("14_hair_bangs", "p3_hair", 1, False),         # includes the ahoge
    ("15_headwear", "p1_body", 5, False),
]
REFS = [("ref_head_whole", "p1_body", 4), ("ref_eyes_whole", "p2_face", 3)]


def log(name, msg):
    with LOCK:
        print(time.strftime("%H:%M:%S"), f"[{name}]", msg, flush=True)


class Blocked(Exception):
    pass


def images_in(node, found):
    if isinstance(node, dict):
        if node.get("type") == "image" and isinstance(node.get("data"), str):
            found.append(node)
            return
        for v in node.values():
            images_in(v, found)
    elif isinstance(node, list):
        for v in node:
            images_in(v, found)


def strip(node):
    if isinstance(node, dict):
        return {k: ("<%d chars>" % len(v) if k in ("data", "signature") and isinstance(v, str) else strip(v)) for k, v in node.items()}
    if isinstance(node, list):
        return [strip(v) for v in node]
    return node


def request_dir(raw_dir, png, prompt, aspect, n_layers):
    # 输入、模型或提示变化时保留旧版本，禁止旧拆件冒充新结果。
    settings = json.dumps([MODEL, URL, "2K", aspect, n_layers, prompt]).encode()
    return raw_dir / hashlib.sha256(settings + png).hexdigest()


def read_layer(source, index):
    with Image.open(source) as im:
        if im.format != "PNG" or (index and im.mode != "RGBA"):
            raise ValueError(f"Layer {index} must be a native PNG with alpha for foreground parts")
        if index and im.getchannel("A").getextrema()[0] == 255:
            raise ValueError(f"Layer {index} has no transparent background")
        return im.convert("RGBA")


def call_api(img, prompt, aspect, raw_dir, n_layers, name, sem, key):
    buf = io.BytesIO()
    img.save(buf, "PNG")
    raw_dir = request_dir(raw_dir, buf.getvalue(), prompt, aspect, n_layers)
    cached = [raw_dir / f"layer_{i}.png" for i in range(n_layers)]
    if (raw_dir / "complete").is_file() and all(p.is_file() for p in cached):
        return [read_layer(p, i) for i, p in enumerate(cached)]
    if not key:
        raise RuntimeError(f"{raw_dir.parent.name}: cache miss, set GEMINI_API_KEY for generation")
    raw_dir.mkdir(parents=True, exist_ok=True)
    (raw_dir / "complete").unlink(missing_ok=True)
    (raw_dir / "input.png").write_bytes(buf.getvalue())
    (raw_dir / "prompt.txt").write_text(prompt, encoding="utf-8")
    body = {
        "model": MODEL,
        "input": [{"type": "image", "mime_type": "image/png", "data": base64.b64encode(buf.getvalue()).decode()},
                  {"type": "text", "text": prompt}],
        "generation_config": {"thinking_level": "high"},
        "response_format": {"type": "image", "aspect_ratio": aspect, "mime_type": "image/png", "image_size": "2K"},
    }
    data_bytes = json.dumps(body).encode()
    last = None
    for attempt in range(5):
        with sem:
            t0 = time.time()
            try:
                req = urllib.request.Request(URL, data=data_bytes, headers={
                    "x-goog-api-key": key, "Content-Type": "application/json", "Api-Revision": "2026-05-20"})
                data = json.load(urllib.request.urlopen(req, timeout=1200))
            except urllib.error.HTTPError as e:
                txt = e.read()[:1500].decode("utf-8", "replace")
                last = f"HTTP {e.code}: {txt[:300]}"
                if e.code == 400 and ("prohibited" in txt.lower() or "safety" in txt.lower() or "blocked" in txt.lower()):
                    raise Blocked(last)
                if e.code == 400 and "token count" not in txt:
                    raise RuntimeError(last)
                log(name, f"{raw_dir.parent.name} attempt {attempt + 1} failed: {last}")
                time.sleep(30 * (attempt + 1))
                continue
            except (urllib.error.URLError, TimeoutError, ConnectionError) as e:
                last = repr(e)
                log(name, f"{raw_dir.parent.name} attempt {attempt + 1} failed: {last}")
                time.sleep(20 * (attempt + 1))
                continue
        took = time.time() - t0
        (raw_dir / "response.json").write_text(json.dumps(strip(data), ensure_ascii=False, indent=1), encoding="utf-8")
        found = []
        images_in(data.get("steps", data), found)
        if len(found) != n_layers:
            last = f"expected {n_layers} layers, got {len(found)} (status {data.get('status')})"
            log(name, f"{raw_dir.parent.name} attempt {attempt + 1}: {last}, retrying")
            continue
        layers = []
        for i, blk in enumerate(found[:n_layers]):
            im = read_layer(io.BytesIO(base64.b64decode(blk["data"])), i)
            im.save(raw_dir / f"layer_{i}.png")
            layers.append(im)
        (raw_dir / "complete").touch()
        log(name, f"{raw_dir.parent.name} ok: {len(found)} layers in {took:.0f}s, usage {data.get('usage', {}).get('total_tokens')}")
        return layers
    raise RuntimeError(f"{raw_dir.parent.name} gave up: {last}")


_TLS = threading.local()


def _features(gray, mask=None):
    import cv2
    if not hasattr(_TLS, "sift"):
        _TLS.sift = cv2.SIFT_create(nfeatures=6000)
    return _TLS.sift.detectAndCompute(gray, mask)


def estimate_shift(layer, ref_feats, ref_size):
    """Similarity transform (layer -> ref) from SIFT matches. Returns (2x3 matrix, inliers) or (None, n)."""
    import cv2
    arr = np.asarray(layer.resize(ref_size, Image.LANCZOS) if layer.size != ref_size else layer)
    a = arr[..., 3]
    if (a > 128).sum() < 400:
        return None, 0
    gray = cv2.cvtColor(np.ascontiguousarray(arr[..., :3]), cv2.COLOR_RGB2GRAY)
    mask = cv2.erode((a > 128).astype(np.uint8) * 255, np.ones((5, 5), np.uint8))
    kp, des = _features(gray, mask)
    rkp, rdes = ref_feats
    if des is None or len(kp) < 8 or rdes is None:
        return None, 0
    pairs = cv2.BFMatcher().knnMatch(des, rdes, k=2)
    good = [m for m, n in (p for p in pairs if len(p) == 2) if m.distance < 0.75 * n.distance]
    if len(good) < 10:
        return None, len(good)
    src = np.float32([kp[m.queryIdx].pt for m in good])
    dst = np.float32([rkp[m.trainIdx].pt for m in good])
    M, inl = cv2.estimateAffinePartial2D(src, dst, method=cv2.RANSAC, ransacReprojThreshold=3.0, maxIters=5000)
    n = int(inl.sum()) if inl is not None else 0
    if M is None or n < 10:
        return None, n
    return M, n


def register_layers(layers, ref_img, name, tag, use_layer0):
    """Snap every returned layer back onto the input image (Banana sometimes returns a part zoomed or shifted).
    use_layer0: layer 0 is a full picture (crop passes) -> its transform is the fallback for weak layers."""
    import cv2
    size = layers[0].size
    ref = np.asarray(ref_img.convert("RGB").resize(size, Image.LANCZOS))
    feats = _features(cv2.cvtColor(np.ascontiguousarray(ref), cv2.COLOR_RGB2GRAY))
    base = None
    if use_layer0:
        l0 = layers[0].copy()
        l0.putalpha(255)
        base, _ = estimate_shift(l0, feats, size)
    out, report = [layers[0] if base is None else None], []
    todo = list(range(1, len(layers))) if not use_layer0 else list(range(len(layers)))
    for i in todo:
        l = layers[i]
        if i == 0:
            M, n, used = base, 0, "layer0"
        else:
            M, n = estimate_shift(l, feats, size)
            used = "match"
            if M is None and base is not None:
                M, used = base, "layer0"
        if M is None:
            fixed, info = l, {"layer": i, "fix": "none", "inliers": n}
        else:
            s = float(np.hypot(M[0, 0], M[1, 0]))
            if abs(s - 1) < 0.006 and abs(M[0, 2]) < 2 and abs(M[1, 2]) < 2:
                fixed, info = l, {"layer": i, "fix": "aligned", "inliers": n}
            elif not (0.25 < s < 4):
                fixed, info = l, {"layer": i, "fix": "rejected", "scale": round(s, 3), "inliers": n}
            else:
                src = np.asarray(l.convert("RGBA"))
                fixed = Image.fromarray(cv2.warpAffine(src, M, size, flags=cv2.INTER_LANCZOS4,
                                                       borderMode=cv2.BORDER_CONSTANT, borderValue=(0, 0, 0, 0)))
                info = {"layer": i, "fix": used, "scale": round(s, 3), "dx": round(float(M[0, 2]), 1), "dy": round(float(M[1, 2]), 1), "inliers": n}
                if abs(s - 1) > 0.02 or abs(M[0, 2]) > 8 or abs(M[1, 2]) > 8:
                    log(name, f"{tag} layer {i} re-registered: scale {s:.3f}, shift {M[0, 2]:.0f},{M[1, 2]:.0f} ({used}, {n} inliers)")
        if i == 0:
            out[0] = fixed
        else:
            out.append(fixed)
        report.append(info)
    return out, report


def bg_color(img):
    a = np.asarray(img.convert("RGB"))
    c = np.concatenate([a[:8, :8].reshape(-1, 3), a[:8, -8:].reshape(-1, 3), a[-8:, :8].reshape(-1, 3), a[-8:, -8:].reshape(-1, 3)])
    return tuple(int(v) for v in np.median(c, axis=0))


def pick_aspect(w, h):
    r = w / h
    return min(ASPECTS, key=lambda k: abs(ASPECTS[k] - r))


def robust_bbox(layer, lo=0.5, hi=99.5):
    a = np.asarray(layer)[..., 3]
    ys, xs = np.nonzero(a > 128)
    if len(xs) < 50:
        return None
    return (float(np.percentile(xs, lo)), float(np.percentile(ys, lo)), float(np.percentile(xs, hi)), float(np.percentile(ys, hi)))


def crop_square(src, cx, cy, side, out_px, fill):
    x0, y0 = int(round(cx - side / 2)), int(round(cy - side / 2))
    side = int(round(side))
    canvas = Image.new("RGB", (side, side), fill)
    canvas.paste(src, (-x0, -y0))
    return canvas.resize((out_px, out_px), Image.LANCZOS), (x0, y0, side)


def place(layer, box, size):
    """Resize a crop-pass layer back to box=(x0,y0,side) and paste on a transparent canvas of `size`."""
    x0, y0, side = box
    full = Image.new("RGBA", size, (0, 0, 0, 0))
    full.paste(layer.resize((side, side), Image.LANCZOS), (x0, y0))
    return full


def split_lr(layer, cx, half_window):
    """Split a two-eye layer at the emptiest column within cx ± half_window, where cx is the centre of the
    eye pair (P2 eyes layer). Returns (character-R = viewer-left, character-L).

    The search window comes from the eye pair, not from the layer itself, so a layer drawn on one side
    only (one faint lower lash) lands whole on that side and the other half comes out empty. Columns are
    scored by pixels at alpha >= 16, the same threshold as the empty-file check; among equally empty
    columns the one closest to cx wins."""
    a = np.asarray(layer)[..., 3]
    lo, hi = max(0, int(cx - half_window)), min(a.shape[1], int(cx + half_window) + 1)
    if hi > lo:
        cols = (a[:, lo:hi] >= 16).sum(axis=0)
        best = lo + np.flatnonzero(cols == cols.min())
        cut = int(best[np.argmin(np.abs(best - cx))])
    else:
        cut = int(cx)
    arr = np.asarray(layer).copy()
    left, right = arr.copy(), arr.copy()
    left[:, cut:, 3] = 0
    right[:, :cut, 3] = 0
    return Image.fromarray(left), Image.fromarray(right)


def magenta_sheet(items, path, thumb=360):
    cols = 6
    rows = (len(items) + cols - 1) // cols
    sheet = Image.new("RGB", (cols * thumb, rows * (thumb + 18)), "white")
    d = ImageDraw.Draw(sheet)
    for i, (label, im) in enumerate(items):
        t = im.copy()
        t.thumbnail((thumb, thumb))
        bg = Image.new("RGBA", t.size, (255, 0, 255, 255))
        bg.alpha_composite(t)
        x, y = (i % cols) * thumb, (i // cols) * (thumb + 18)
        sheet.paste(bg.convert("RGB"), (x + (thumb - t.width) // 2, y))
        d.text((x + 4, y + thumb + 2), label, fill="black")
    sheet.save(path, quality=88)


def process(src_path, name, out_root, sem, key, rear_required=True, corrected=None):
    out = out_root / name
    raw = out / "raw"
    src = Image.open(src_path)
    if src.mode in ("RGBA", "LA", "P"):
        src = src.convert("RGBA")
        flat = Image.new("RGBA", src.size, (255, 255, 255, 255))
        flat.alpha_composite(src)
        src = flat.convert("RGB")
    else:
        src = src.convert("RGB")
    W, H = src.size
    fill = bg_color(src)
    status = {"name": name, "source": str(src_path), "size": [W, H], "passes": {}}

    # ---- P1: whole body, padded to the nearest supported aspect ratio
    aspect = pick_aspect(W, H)
    r = ASPECTS[aspect]
    PW, PH = (W, round(W / r)) if W / H > r else (round(H * r), H)
    ox, oy = (PW - W) // 2, (PH - H) // 2
    padded = Image.new("RGB", (PW, PH), fill)
    padded.paste(src, (ox, oy))
    scale_in = min(1.0, 2752 / max(PW, PH))
    p1_in = padded.resize((round(PW * scale_in), round(PH * scale_in)), Image.LANCZOS) if scale_in < 1 else padded
    t0 = time.time()
    p1 = call_api(p1_in, PROMPTS["p1_body"], aspect, raw / "p1_body", 6, name, sem, key)
    p1, rep = register_layers(p1, p1_in, name, "p1_body", use_layer0=False)
    status["passes"]["p1_body"] = {"aspect": aspect, "registration": rep}
    p1_full = [l.resize((PW, PH), Image.LANCZOS).crop((ox, oy, ox + W, oy + H)) for l in p1]

    # ---- head crop from the P1 head layer (+ headwear is excluded on purpose)
    hb = robust_bbox(p1_full[4])
    if hb is None:
        raise RuntimeError("P1 head layer is empty")
    hx0, hy0, hx1, hy1 = hb
    if hy0 > 0.5 * H or (hx1 - hx0) > 0.8 * W:
        raise RuntimeError(f"P1 head layer looks misplaced after registration: bbox {hb}")
    hw = hx1 - hx0
    hh = min(hy1 - hy0, 1.25 * hw)            # long side locks: keep the face end only
    side = max(hw, hh) * 1.15
    head_in, head_box = crop_square(src, (hx0 + hx1) / 2, hy0 + hh / 2, side, 1536, fill)
    status["head_box"] = head_box

    with ThreadPoolExecutor(2) as ex:
        f2 = ex.submit(call_api, head_in, PROMPTS["p2_face"], "1:1", raw / "p2_face", 5, name, sem, key)
        f3 = ex.submit(call_api, head_in, PROMPTS["p3_hair"], "1:1", raw / "p3_hair", 5, name, sem, key)
        p2 = f2.result()
        p2, rep = register_layers(p2, head_in, name, "p2_face", use_layer0=True)
        status["passes"]["p2_face"] = {"registration": rep}
        p2_full = [place(l, head_box, (W, H)) for l in p2]
        p3, rep = register_layers(f3.result(), head_in, name, "p3_hair", use_layer0=True)
        status["passes"]["p3_hair"] = {"registration": rep}
        p3_full = [place(l, head_box, (W, H)) for l in p3]
        if rear_required:
            back = read_layer(corrected, 1) if corrected else p1_full[1]
            p1_full[1], check = inspect_rear_hair(back, p2_full[1], out, None if corrected else p3_full[4])
            status["rear_hair"] = check
            if corrected:
                status["rear_hair_source"] = corrected.name
            log(name, f"Rear hair: {check['missing_pixels']} missing pixels. Inspect shadow in rear_hair.png "
                      f"(behind jaw {check['behind_jaw_luma']}, nearby {check['nearby_luma']}).")
            if check["status"] == "repair":
                raise ValueError(f"Rear hair needs repair before P4. See {out / 'rear_hair.png'}")
        else:
            status["rear_hair"] = {"status": "not_applicable"}
        # ---- eye crop from the P2 eyes layer
        eb = robust_bbox(p2_full[3])
        if eb is None:
            raise RuntimeError("P2 eyes layer is empty")
        ex0, ey0, ex1, ey1 = eb
        eside = max(ex1 - ex0, ey1 - ey0) * 1.4
        eyes_in, eye_box = crop_square(src, (ex0 + ex1) / 2, (ey0 + ey1) / 2, eside, 1536, fill)
        status["eye_box"] = eye_box
        status["eye_width_px_in_input"] = round((ex1 - ex0) / eside * 1536)
        p4 = call_api(eyes_in, PROMPTS["p4_eyes"], "1:1", raw / "p4_eyes", 6, name, sem, key)
        p4, rep = register_layers(p4, eyes_in, name, "p4_eyes", use_layer0=True)
        status["passes"]["p4_eyes"] = {"registration": rep}
    # long side locks / braids run past the head crop: continue them with the P1 head layer outside the box
    bx0, by0, bs = head_box
    tail = np.asarray(p1_full[4]).copy()
    keep = np.ones(tail.shape[:2], bool)
    inner = (max(bx0, 0), max(by0, 0), min(bx0 + bs, W), min(by0 + int(bs * 0.97), H))   # 3% overlap at the bottom edge
    keep[inner[1]:inner[3], inner[0]:inner[2]] = False
    tail[~keep, 3] = 0
    if (tail[..., 3] > 128).sum() > 200:
        cx = bx0 + bs // 2
        for idx, (lo, hi) in ((2, (0, cx)), (3, (cx, W))):
            part = tail.copy()
            part[:, :lo, 3] = 0
            part[:, hi:, 3] = 0
            ext = Image.fromarray(part)
            ext.alpha_composite(p3_full[idx])
            p3_full[idx] = ext
        status["side_hair_extended"] = True
    p4_full = [place(l, eye_box, (W, H)) for l in p4]
    by_pass = {"p1_body": p1_full, "p2_face": p2_full, "p3_hair": p3_full, "p4_eyes": p4_full}

    # ---- assemble final parts at canvas <= MAX_H tall
    k = min(1.0, MAX_H / H)
    CW, CH = round(W * k), round(H * k)
    parts_dir, ref_dir = out / "parts", out / "reference"
    parts_dir.mkdir(parents=True, exist_ok=True)
    ref_dir.mkdir(parents=True, exist_ok=True)
    finals, manifest = [], []
    for fname, ps, idx, lr in PARTS:
        lay = by_pass[ps][idx]
        if fname == "00_background":
            lay = lay.copy()
            lay.putalpha(255)
        if lr:
            half_r, half_l = split_lr(lay, (ex0 + ex1) / 2, 0.2 * (ex1 - ex0))   # viewer-left half is the character's right
            side = lambda s: fname.replace("eye_", f"eye_{s}_", 1) if "eye_" in fname else f"{fname}_{s}"
            outs = [(side("R"), half_r), (side("L"), half_l)]   # e.g. 06_eye_R_sclera, 11_brow_R
        else:
            outs = [(fname, lay)]
        for fn, im in outs:
            im = im.resize((CW, CH), Image.LANCZOS) if k < 1 else im
            if fn != "00_background" and np.asarray(im)[..., 3].max() < 16:
                manifest.append({"file": None, "part": fn, "note": "empty"})
                continue
            im.save(parts_dir / f"{fn}.png", optimize=True)
            finals.append((fn, im))
            manifest.append({"file": f"parts/{fn}.png", "part": fn, "pass": ps, "layer": idx, "bbox": robust_bbox(im) if fn != "00_background" else None})
    for fname, ps, idx in REFS:
        im = by_pass[ps][idx]
        im = im.resize((CW, CH), Image.LANCZOS) if k < 1 else im
        im.save(ref_dir / f"{fname}.png", optimize=True)

    # ---- restack check + contact sheet
    stack = Image.new("RGBA", (CW, CH), (0, 0, 0, 0))
    for fn, im in finals:
        stack.alpha_composite(im)
    stack.convert("RGB").save(out / "restack.jpg", quality=90)
    orig = np.asarray(src.resize((CW, CH), Image.LANCZOS), dtype=np.float32)
    diff = np.abs(np.asarray(stack.convert("RGB"), dtype=np.float32) - orig)
    fg = np.zeros((CH, CW), bool)
    for fn, im in finals:
        if fn != "00_background":
            fg |= np.asarray(im)[..., 3] > 128
    status["restack_diff_all"] = round(float(diff.mean()), 2)
    status["restack_diff_character"] = round(float(diff[fg].mean()), 2) if fg.any() else None
    side_by_side = Image.new("RGB", (CW * 2, CH), "white")
    side_by_side.paste(src.resize((CW, CH)), (0, 0))
    side_by_side.paste(stack.convert("RGB"), (CW, 0))
    side_by_side.thumbnail((1600, 1600))
    side_by_side.save(out / "compare.jpg", quality=85)
    magenta_sheet([(fn, im) for fn, im in finals if fn != "00_background"], out / "contact.jpg")
    status["parts"] = manifest
    status["seconds"] = round(time.time() - t0)
    (out / "manifest.json").write_text(json.dumps(status, ensure_ascii=False, indent=1), encoding="utf-8")
    log(name, f"REVIEW {len(finals)} parts, diff char {status['restack_diff_character']}, {status['seconds']}s")
    return status


def collect(src, exclude=()):
    src = pathlib.Path(src)
    files = [src] if src.is_file() else sorted(p for p in src.rglob("*") if p.is_file())
    items = []
    for p in files:
        if p.suffix.lower() not in (".png", ".jpg", ".jpeg", ".webp"):
            continue
        rel = p.relative_to(src).with_suffix("") if src.is_dir() else pathlib.Path(p.stem)
        name = re.sub(r"[^A-Za-z0-9._-]+", "-", "-".join(rel.parts)).strip("-").lower() or "image"
        if any(w.lower() in name for w in exclude):
            continue
        items.append((p, name))
    return items


def main():
    parser = argparse.ArgumentParser(description="Split character layers and inspect hidden rear hair.")
    parser.add_argument("chars", type=pathlib.Path)
    parser.add_argument("out_root", type=pathlib.Path)
    parser.add_argument("--workers", type=int, default=8)
    parser.add_argument("--only")
    parser.add_argument("--exclude", default="")
    parser.add_argument("--no-rear-hair", default="", help="Comma-separated names with intentionally exposed background behind the face")
    parser.add_argument("--rear-hair", type=pathlib.Path, help="Corrected full rear layer at source resolution, single character only")
    args = parser.parse_args()
    chars, out_root, workers = args.chars, args.out_root, args.workers
    if workers < 1:
        parser.error("--workers must be positive")
    only = set(args.only.split(",")) if args.only else None
    exclude = args.exclude.split(",")
    exceptions = set(args.no_rear_hair.split(","))
    items = [(p, n) for p, n in collect(chars, exclude) if not only or n in only]
    if args.rear_hair and (len(items) != 1 or args.no_rear_hair or not args.rear_hair.is_file()):
        parser.error("--rear-hair needs an existing PNG and exactly one character with rear hair")
    out_root.mkdir(parents=True, exist_ok=True)
    key = os.environ.get("GEMINI_API_KEY")
    sem = threading.Semaphore(workers)
    print(f"{len(items)} images, {workers} concurrent API calls", flush=True)
    results = {}

    def run(item):
        p, n = item
        try:
            results[n] = process(p, n, out_root, sem, key, n not in exceptions, args.rear_hair)
        except Blocked as e:
            log(n, f"BLOCKED by content filter: {e}")
            results[n] = {"name": n, "error": "blocked", "detail": str(e)}
        except Exception as e:
            log(n, f"FAILED: {e}")
            traceback.print_exc()
            results[n] = {"name": n, "error": "failed", "detail": str(e)}

    with ThreadPoolExecutor(min(workers, len(items) or 1)) as ex:
        list(ex.map(run, items))
    summary = [{"name": n, **{k: v for k, v in r.items() if k in ("error", "detail", "rear_hair", "restack_diff_character", "seconds")}} for n, r in sorted(results.items())]
    (out_root / "summary.json").write_text(json.dumps(summary, ensure_ascii=False, indent=1), encoding="utf-8")
    ok = sum(1 for s in summary if "error" not in s)
    print(f"finished: {ok}/{len(summary)} ready for visual review", flush=True)
    if not summary or ok != len(summary):
        sys.exit(1)


if __name__ == "__main__":
    main()
