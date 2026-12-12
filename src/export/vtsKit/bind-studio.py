# Additional editable rig route for an existing local PSD2Live 3.8.2 installation.
# Uses the separate pinned vts-kit for tagging, modifier baking and VTS hotkey conventions.
from contextlib import closing, contextmanager
from itertools import product
from pathlib import Path
from tempfile import TemporaryDirectory
import argparse
import json
import os
import secrets
import shutil
import socket
import subprocess
import sys
import time

ROOT = Path(__file__).resolve().parent
KIT = ROOT / "vts-kit"
sys.dont_write_bytecode = True


def read(path):
    return json.loads(path.read_text(encoding="utf-8-sig"))


def write(path, obj):
    path.write_text(json.dumps(obj, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


@contextmanager
def workspace(app, temp):
    # Keep the headless session, history and credentials separate from any desktop instance.
    launch = app / "Contents/MacOS/PSD2Live" if app.suffix == ".app" else app
    install = app / "Contents" if app.suffix == ".app" else app.parent
    if "app-version=3.8.2" not in (install / "app/PSD2Live.cfg").read_text(encoding="utf-8"):
        raise ValueError("Expected PSD2Live 3.8.2")
    sys.path.insert(0, str(install / "app/resources"))
    from mcp_proxy import Client
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    token = secrets.token_urlsafe(36)
    env = dict(os.environ, HOME=str(temp), USERPROFILE=str(temp), TMPDIR=str(temp),
               JAVA_TOOL_OPTIONS=f'"-Duser.home={temp}" "-Djava.io.tmpdir={temp}" -Djava.awt.headless=true')
    proc = subprocess.Popen([launch, "mcp", "--port", str(port), "--token", token, "--store", temp / "store",
                             "--profile", "full"], env=env, cwd=temp, stdout=subprocess.DEVNULL)
    try:
        for _ in range(300):
            if proc.poll() is not None:
                raise RuntimeError("PSD2Live exited during startup")
            with socket.socket() as sock:
                if sock.connect_ex(("127.0.0.1", port)) == 0:
                    break
            time.sleep(0.2)
        with closing(Client(endpoint=f"http://127.0.0.1:{port}/mcp", token=token, timeout=300)) as client:
            yield client
    finally:
        proc.terminate()
        proc.wait(timeout=30)


def bind_grip(c, part, meshes, scale):
    # Insert a vertex in mesh-rest coordinates. Glue pulls the hand, never the held object.
    grip, box = part["grip"], part["bounds"]
    a, b = meshes[part["id"]], meshes[grip["part"]]
    x0, y0, x1, y1 = c.call("mesh_get_topology", {"target": "mesh:" + a})[0]["bounds"]
    x, y = grip["at"]
    anchor = {"x": x0 + (x - box["x"]) / box["w"] * (x1 - x0),
              "y": y0 + (y - box["y"]) / box["h"] * (y1 - y0)}
    hits = c.edit("canvas_topology", id=a, action="add_points", anchors=[anchor])["new_vertices"]
    if len(hits) != 1:
        raise ValueError("Grip needs one contact vertex: " + a)

    def edit(action, **options):
        return {"operation": "canvas_glue_edit", "request":
                dict(id="Grip" + a, mesh_a=a, mesh_b=b, action=action, **options)}

    c.edit("workspace_apply_edits", edits=[edit("brush", hits_a=hits, distance=2 * scale)])
    count = c.call("mesh_get_topology", {"target": "mesh:" + b})[0]["vertex_count"]
    c.edit("workspace_apply_edits", edits=[edit("weights", hits_a=hits, weight_mode="a", delta=0.5),
                                          edit("weights", hits_b=list(range(count)), weight_mode="b", delta=-0.5)])


def rounded_mouth(c, meshes, expressive):
    # Crossfade the normal mouth with the rounded layer and keep jaw movement during speech.
    puck, jaw, size = "ParamMouthPucker", "ParamMouthOpenY", "ParamMouthPoutSize"
    # Mask the whole group. A funnel blend shape can otherwise re-enable a hidden lip or tooth.
    regular = ["mesh:" + meshes[n] for n in ("mouth_cavity", "mouth_tongue", "mouth_teeth", "mouth_lip_open") if n in meshes]
    normal = c.edit("rig_create_warp", name="圆唇收口", targets=regular, rows=4, columns=4, fit_local=False)["target"]
    c.edit("author_axis", summary="Narrow regular lips before the switch", parameter={"id": puck},
           shapes=[{"target": normal, "value": 1 if expressive else 0.41, "operations": [stretch(0.60, 1.05)]}])
    # Sample the Studio smoothstep curves. Wide openings always retain the teeth and tongue.
    transition = [(0, 0), (0.41, 0), (0.48, 1), (1, 1)]
    opening = [(0, 1), (0.05, 1), (1, 1)]
    if expressive:
        transition = [(0, 0), (0.66, 0), (0.72, 0.15625), (0.78, 0.5), (0.84, 0.84375), (0.90, 1), (1, 1)]
        opening = [(0, 1), (0.05, 1), (0.4, 1), (0.4875, 0.84375), (0.575, 0.5), (0.6625, 0.15625), (0.75, 0), (1, 0)]
    target = "mesh:" + meshes["mouth_pout"]
    changes = []
    for (value, mix), (op, weight) in product(transition, opening):
        alpha = mix * weight
        # The expressive rig gates the entire mouth in mouth_contact. Leave its inner pout
        # available when a performer parts the lips manually at zero jaw opening.
        for obj, opacity in [(normal, 1 - alpha), (target, alpha if expressive or op else 0)]:
            changes.append({"op": "set", "target": obj, "key": {puck: value, jaw: op}, "channels": {"opacity": opacity}})
    c.edit("keyform_apply", changes=changes)
    c.edit("author_axis", parameter={"id": jaw}, summary="Drive rounded lips with the jaw", shapes=[
        {"target": target, "key": {puck: p, size: s}, "value": op, "operations": [stretch(1 - 0.18 * p, h, 0.17)]}
        for op, h in [(0.05, 0.35), (0.4, 0.82), (1, 1.3)] for p in (0, 1) for s in (0, 1)])
    closed = "mesh:" + meshes["mouth_closed"]
    axes = c.call("workspace_inspect", {"target": closed})[0]["axes"]
    c.edit("author_axis", parameter={"id": puck}, summary="Purse closed lips", shapes=[
        {"target": closed, "key": dict(zip(axes, values)), "value": 1, "operations": [stretch(0.7, 0.9)]}
        for values in product(*axes.values())])


def stretch(x, y, pivot=0.5):
    return {"type": "scale", "factors": [x, y], "pivot": [0.5, pivot]}


def lift(height):
    return {"type": "translate", "delta": [0, -height]}


def eye_opening(c, objects, side):
    # Copy the whole open edge, including the through-bangs duplicates and every brow combination.
    # A larger range with incomplete key grids can drop meshes from the compiled model.
    pid = "ParamEye" + side + "Open"
    c.edit("parameter_update", parameter_id=pid, max=1.25)
    wide = {"sclera": stretch(1, 1.135, 0.78), "lashes_lower": lift(-0.075),
            "lashes_upper": lift(0.105), "crease": lift(0.235)}
    copies, moves, transitions = [], [], []
    for obj in objects:
        layer = (obj.get("layerId") or "").split("#")[0]
        if not (layer.startswith("eye_" + side + "_") or layer == "brow_" + side):
            continue
        target = obj["target"]
        if layer.endswith("_closed"):
            copies.append({"op": "set", "target": target, "key": {pid: 1.25}, "channels": {"opacity": 0}})
            continue
        axes = c.call("workspace_inspect", {"target": target})[0]["axes"]
        if pid not in axes:
            continue
        part = layer.split("_", 2)[-1]
        if part in wide:
            if part != "sclera" and 0.06 in axes[pid]:
                transitions.append({"op": "interpolate", "target": target, "key": {pid: 0.06}, "parameter": pid})
            moves.append({"target": target, "key": {pid: 1.25}, "operations": [wide[part]]})
            for value in axes[pid]:
                if 0.1 < value < 1:
                    k = 0.68 if value < 0.3 else 0.47 if value < 0.6 else 0.16
                    lid = {"sclera": stretch(1, 1 - k, 0.68), "lashes_upper": lift(-k * 0.59),
                           "crease": lift(-k * 1.04), "lashes_lower": lift(k * 0.38)}
                    moves.append({"target": target, "key": {pid: value}, "operations": [lid[part]]})
        axes[pid] = [1]
        for values in product(*axes.values()):
            key = dict(zip(axes, values))
            copies.append({"op": "copy", "target": target, "from": key, "key": {**key, pid: 1.25}})
    c.edit("keyform_apply", changes=copies)
    c.edit("rig_deform", changes=moves)
    # Refit the 0.06 lid key between the closed and 0.15 shapes after the aperture adjustment.
    # Preserve lash opacity and the original closed-eye drawing.
    if transitions:
        c.edit("keyform_apply", changes=transitions)
    # A closed eyelash can still expose the iris through its deformed mask. Fade the existing
    # gaze group and eye white together, without overwriting the glint, star or gaze channels.
    eye = "eye_" + side + "_"
    owned = {o["name"]: o for o in objects if o["name"].startswith(eye)}
    parent = owned[eye + "iris"]["parentId"]
    if {o["name"] for o in objects if o.get("parentId") == parent} != {
            eye + part for part in ("iris", "highlight_main", "highlight_sub", "starry")}:
        raise ValueError("Unexpected gaze group for " + side)
    aperture = [(0, 0), (0.06, 0), (0.085, 0.08), (0.11, 0.46), (0.135, 0.89), (0.15, 1), (1.25, 1)]
    c.edit("keyform_apply", changes=[
        {"op": "set", "target": obj, "key": {pid: x}, "channels": {"opacity": a}}
        for obj in ("warp:" + parent, owned[eye + "sclera"]["target"]) for x, a in aperture])


def joint_eyelids(c, meshes, objects, side):
    """Retain the open artwork at full size. Compress it without folding its triangles on small blinks."""
    eye, pid, smile = "eye_" + side + "_", "ParamEye" + side + "Open", "ParamEye" + side + "Smile"
    layers = [(o["target"], (o.get("layerId") or "").split("#")[0], o["name"]) for o in objects
              if (o.get("layerId") or "").startswith(eye)]
    copies, moves = [], []
    for target, layer, _ in layers:
        if layer not in (eye + "lashes_upper", eye + "sclera"):
            continue
        white = layer == eye + "sclera"
        poses = ([(0.215, 0.635), (0.23, 0.672), (0.25, 0.717)] if white else
                 [(0.46, 0.625), (0.50, 0.69), (0.56, 0.82), (0.585, 0.72)])
        keys = c.call("workspace_inspect", {"target": target})[0]["axes"][pid]
        for key, (height, center) in zip(keys, poses):
            copies.append({"op": "copy", "target": target, "from": {pid: 1}, "key": {pid: key}, "channels": ["geometry"]})
            moves.append({"target": target, "key": {pid: key},
                          "operations": [stretch(0.76 if white else 1, height), lift(0.5 - center)]})
    c.edit("keyform_apply", changes=copies)
    c.edit("rig_deform", changes=moves)

    # Smile is keyed jointly with eye opening. A fixed additive lift can turn a thin mask inside out.
    white = "mesh:" + meshes[eye + "sclera"]
    shapes = []
    for part in ("sclera", "lashes_lower", "lashes_upper"):
        target = "mesh:" + meshes[eye + part]
        for key in c.call("workspace_inspect", {"target": target})[0]["axes"][pid]:
            if part == "lashes_upper":
                ops = [stretch(1, 0.93, 0.95)]
            elif part == "lashes_lower":
                ops = [lift(0.14), {"type": "curve", "axis": "y", "controls": [0, -0.71, -0.71, 0]}]
            elif key < 0.3:
                ops = [stretch(1, 0.80, 0.68)]
            elif key < 0.6:
                # Keep the inner corner inside the lid during a downward turn at the yaw limit.
                ops = [stretch(0.86, 0.78, 0.30)]
            else:
                ops = [stretch(1, 0.98, 0.15), {"type": "curve", "axis": "y", "controls": [0.02, -0.19, -0.19, 0.02],
                       "selection": {"rect": [-0.5, 0.35, 1.5, 1.5], "feather": 0.43}}]
            shapes.append({"target": target, "key": {pid: key}, "value": 1, "operations": ops})
    c.edit("author_axis", parameter={"id": smile, "min": 0, "default": 0, "max": 1},
           summary="Match smile to eyelid opening", shapes=shapes)

    # Fade the existing line at the same height as the incoming lashes, including the through-bangs copies.
    c.edit("author_axis", parameter={"id": pid}, summary="Follow the eyelid with the closed line", shapes=[
        {"target": target, "value": v, "operations": [stretch(1, height), lift(-dy)]}
        for target, layer, _ in layers if layer == eye + "closed"
        for v, height, dy in [(0, 1, 0), (0.06, 0.72, 0.075), (0.10, 0.61, 0.11)]])
    gaze = "warp:" + next(o["parentId"] for o in objects if o["name"] == eye + "iris")
    aperture = [(0, 0), (0.06, 0), (0.085, 0), (0.11, 0.055), (0.135, 0.33), (0.15, 0.7), (0.18, 1), (1, 1), (1.25, 1)]
    changes = [{"op": "set", "target": target, "key": {pid: v, smile: 1}, "channels": {"opacity": a}}
               for target in (white, gaze) for v, a in aperture]
    # Override the generated 0.06 switch explicitly. Leaving it between two new keys produces a flash.
    fade = [(0, 1, 0), (0.06, 1, 0), (0.08, 0.45, 0.55), (0.10, 0, 1), (1, 0, 1), (1.25, 0, 1)]
    for target, layer, name in layers:
        if layer not in (eye + "closed", eye + "lashes_upper", eye + "lashes_lower"):
            continue
        weight = 1 if name == layer else 0.5
        changes.extend({"op": "set", "target": target, "key": {pid: v},
                        "channels": {"opacity": weight * (shut if layer == eye + "closed" else opened)}}
                       for v, shut, opened in fade)
    c.edit("keyform_apply", changes=changes)


def seal_lips(c, meshes, objects):
    # PSD2Live's generated Funnel blend also forces the cavity open, even at jaw zero.
    # Replace it in this new project only, preserving the public ID, range and neutral value.
    funnel = "ParamMouthFunnel"
    regular = next(o["parentId"] for o in objects if o["target"] == "mesh:" + meshes["mouth_cavity"])
    c.edit("parameter_delete", parameter_id=funnel)
    c.edit("author_axis", parameter={"id": funnel, "name": "嘴 漏斗口", "min": 0, "max": 1, "default": 0,
                                      "kind": "blend_shape"}, summary="Narrow the lips without opening the jaw", shapes=[
        {"target": "warp:" + regular, "value": 1, "operations": [stretch(0.66, 1.15)]},
        {"target": "mesh:" + meshes["mouth_closed"], "value": 1, "operations": [stretch(0.68, 1)]}])
    # Full lip contact takes priority over live jaw and pout input. Keep pressure continuous
    # across the neutral mouth and the pre-existing manual split-lip channel.
    press = "ParamLipPress"
    fade = [(0, 0), (0.75, 0), (0.90, 0.28), (0.96, 0.78), (1, 1)]
    shapes, changes = [], []
    for label, layers in [("舌齿闭合", ["mouth_cavity", "mouth_teeth", "mouth_tongue", "mouth_lip_open"]),
                          ("收唇闭合", ["mouth_pout"]), ("闭口压唇", ["mouth_closed"])]:
        group = c.edit("rig_create_warp", name=label, targets=["mesh:" + meshes[n] for n in layers],
                       rows=2, columns=2, fit_local=False)["target"]
        closed = layers[0] == "mouth_closed"
        shapes.append({"target": group, "value": 1, "operations": [stretch(1.13, 0.66) if closed else stretch(1.08, 0.5)]})
        if not closed:
            changes += [{"op": "set", "target": group, "key": {press: p}, "channels": {"opacity": 1 - a}}
                        for p, a in fade]
    c.edit("author_axis", parameter={"id": press}, summary="Press open and closed lips", shapes=shapes)
    c.edit("keyform_apply", changes=changes)
    for p, a in fade[1:]:
        c.edit("keyform_apply", changes=[
            {"op": "set", "target": "mesh:" + meshes["mouth_closed"],
             "key": {"ParamMouthOpenY": jaw, "ParamMouthPressLipOpen": split, press: p},
             "channels": {"opacity": 1 if not jaw and split <= 0 else a}}
            for jaw in (0, 0.05, 1) for split in (-1, 0, 1)])


def add_controls(c, m, src):
    def shape(layer, *ops, **options):
        return dict(target="mesh:" + m[layer], value=1, operations=ops, **options)

    def axis(name, shapes):
        c.edit("author_axis", parameter={"id": name, "min": 0, "max": 1, "default": 0, "kind": "blend_shape"},
               summary="Studio " + name, shapes=shapes)

    enhanced = (src["rigUnits"].get("render") or {}).get("expressive")
    for side in "LR":
        eye = "eye_" + side + "_"
        if not enhanced and all(eye + p in m for p in ["sclera", "lashes_lower", "lashes_upper"]):
            axis("ParamEye" + side + "Smile", [
                shape(eye + "sclera", stretch(1, 0.98, 0.15),
                      {"type": "curve", "axis": "y", "controls": [0.02, -0.19, -0.19, 0.02],
                       "selection": {"rect": [-0.5, 0.35, 1.5, 1.5], "feather": 0.43}}),
                shape(eye + "lashes_lower", lift(0.14), {"type": "curve", "axis": "y", "controls": [0, -0.71, -0.71, 0]}),
                shape(eye + "lashes_upper", stretch(1, 0.93, 0.95))])
    if not enhanced:
        return

    parts = {p["id"]: p for p in src["parts"]}
    for side, sign in [("L", -1), ("R", 1)]:
        arm = "arm_" + side
        if arm not in m or parts[arm].get("grip"):
            continue
        b, pivot = parts[arm]["bounds"], parts[arm]["pivot"]
        axis_id = "ParamArm" + side
        center = [(pivot[0] - b["x"]) / b["w"], (pivot[1] - b["y"]) / b["h"]]
        c.edit("author_axis", parameter={"id": axis_id, "min": -1, "default": 0, "max": 1},
               summary="Rotate around the Studio shoulder", shapes=[
                   {"target": "mesh:" + m[arm], "value": v, "operations": [
                       {"type": "rotate", "degrees": 14.32 * sign * v, "pivot": center}]} for v in (-1, 1)])

    c.edit("author_axis", parameter={"id": "ParamCheekPuff"}, summary="Puff the cheeks with the jaw open or closed",
           shapes=[shape("face_base", stretch(1.072, 1.008), key={"ParamMouthOpenY": v},
                         selection={"rect": [-0.3, 0.53, 1.3, 1.05], "feather": 0.2}) for v in (0, 1)])
    colors = [{"op": "set", "target": "mesh:" + m["face_base"], "key": {"ParamCheek": 1, "ParamGloom": 0},
               "channels": {"multiplyColor": [1, 0.962, 0.983]}}]
    ears = [target for name, target in m.items() if name.startswith("cat_ear_")]
    if ears:
        c.edit("parameter_create", parameter_id="ParamCatEarGlow", name="猫耳灯光", min=0, max=1.5, default=0.9)
        colors += [{"op": "set", "target": "mesh:" + ear, "key": {"ParamCatEarGlow": key},
                    "channels": {"screenColor": color}}
                   for ear in ears for key, color in [(0, [0, 0, 0]), (0.9, [0.03, 0.09, 0.17]), (1.5, [0.08, 0.32, 0.47])]]
    c.edit("keyform_apply", changes=colors)
    axis("ParamLowerBite", [shape("mouth_teeth", lift(-0.30))])
    axis("ParamTongueUp", [shape("mouth_tongue", lift(0.25))])
    c.edit("parameter_create", parameter_id="ParamLipPress", name="ParamLipPress", min=0, max=1, default=0)
    for side, border in [("L", 0.5), ("R", -0.5)]:
        axis("ParamMouthSmile" + side, [
            shape(layer, lift(0.17), selection={"rect": [border, -0.5, border + 1, 1.5], "feather": 0.46})
            for layer in ["mouth_closed", "mouth_lip_open", "mouth_cavity"]])
    # The neutral lip is already a smile. Bend only the negative forms, across the full jaw/rounding grid.
    lip = "mesh:" + m["mouth_closed"]
    axes = c.call("workspace_inspect", {"target": lip})[0]["axes"]
    changes = []
    for values in product(*axes.values()):
        key = dict(zip(axes, values))
        frown = -key.get("ParamMouthForm", 0)
        drop = 0.5 * min(frown, 0.5) + 0.28 * max(0, frown - 0.5)
        if drop > 0:
            changes.append({"target": lip, "key": key, "operations": [
                {"type": "curve", "axis": "y", "controls": [drop, -0.28 * drop, -0.28 * drop, drop]}]})
    # Keep the far ear rooted in the crown at combined yaw and upward pitch. Roll is inherited.
    extremes, tuck = [], []
    for side, sign in [("L", -1), ("R", 1)]:
        if "cat_ear_" + side not in m:
            continue
        ear = "mesh:" + m["cat_ear_" + side]
        axes = c.call("workspace_inspect", {"target": ear})[0]["axes"]
        for values in product(*axes.values()):
            key = dict(zip(axes, values))
            if -sign * key.get("ParamAngleX", 0) > 30:
                # The generated 45-degree key folds two triangles. Extend the last safe shape instead.
                extremes.append({"op": "copy", "target": ear, "from": {**key, "ParamAngleX": -sign * 30}, "key": key})
                tuck.append({"target": ear, "key": key, "operations": [
                    {"type": "translate", "delta": [sign * 0.21, 0]}]})
                continue
            weight = min(1, -sign * key.get("ParamAngleX", 0) / 30) * max(0, key.get("ParamAngleY", 0) / 30)
            if weight > 0:
                changes.append({"target": ear, "key": key, "operations": [
                    {"type": "translate", "delta": [sign * 0.328 * weight, 0.014 * weight]}]})
    if changes:
        c.edit("rig_deform", changes=changes)
    from p2l_review import paged
    objects = paged(c, "objects")
    for side in "LR":
        eye_opening(c, objects, side)
    if extremes:
        c.edit("keyform_apply", changes=extremes)
        c.edit("rig_deform", changes=tuck)
    seal_lips(c, m, objects)
    for side in "LR":
        joint_eyelids(c, m, objects, side)


def mouth_contact(c, meshes):
    # Keep U as a rounding input. Its generated additive shape can invert the lip when
    # combined with tracked pucker. VoiceU and the Studio preset still use Pucker.
    # Replace only the affected mesh bindings. Deleting the parameter would erase its Talk track.
    c.edit("keyform_apply", changes=[
        {"op": "delete", "target": "mesh:" + meshes[n], "parameter": "ParamU"}
        for n in ("mouth_cavity", "mouth_lip_open", "mouth_tongue", "mouth_teeth", "mouth_closed")])
    c.edit("author_axis", parameter={"id": "ParamU"}, summary="Preserve rounded U", shapes=[
        {"target": "mesh:" + meshes["mouth_closed"], "value": 1, "operations": [stretch(0.85, 0.93)]},
        {"target": "mesh:" + meshes["mouth_pout"], "value": 1, "operations": [stretch(0.86, 1.12)]}])
    jaw, split, press = "ParamMouthOpenY", "ParamMouthPressLipOpen", "ParamLipPress"
    # Sample the native smoothstep(0.045, 0.145). Keep manual lip separation and
    # microphone-only phonemes live while the closed line yields to the open group.
    ramp = [(0, 0), (0.045, 0), (0.05, 0.00725), (0.07, 0.15625), (0.095, 0.5),
            (0.12, 0.84375), (0.145, 1), (1, 1)]
    layers = ["mouth_cavity", "mouth_lip_open", "mouth_tongue"]
    for label, group in [("闭合保护", ["mouth_cavity", "mouth_teeth", "mouth_tongue", "mouth_lip_open"]),
                         ("圆唇闭合", ["mouth_pout"])]:
        guard = c.edit("rig_create_warp", name=label, targets=["mesh:" + meshes[n] for n in group],
                       rows=2, columns=2, fit_local=False)["target"]
        c.edit("keyform_apply", changes=[
            {"op": "set", "target": guard, "key": {jaw: j, split: s}, "channels": {"opacity": 1 if s == 1 else a}}
            for j, a in ramp for s in (-1, 0, 0.5, 1)])
        if "mouth_cavity" in group:
            for vowel in "AIEO":
                threshold = {"I": 0.76, "E": 0.65}.get(vowel, 0.48)
                c.edit("keyform_apply", changes=[
                    {"op": "set", "target": guard, "key": {jaw: 0, split: 0, "Param" + vowel: v},
                     "channels": {"opacity": a}} for v, a in [(threshold, 0), (0.82, 0.9), (1, 1)]])
    for p, weight in [(0, 0), (0.75, 0), (0.9, 0.28), (0.96, 0.78), (1, 1)]:
        c.edit("keyform_apply", changes=[
            {"op": "set", "target": "mesh:" + meshes["mouth_closed"], "key": {jaw: j, split: s, press: p},
             "channels": {"opacity": weight if s == 1 else 1 - a * (1 - weight)}}
            for j, a in ramp for s in (-1, 0, 0.5, 1)])
    # Fit from the open mesh, preserving each corner shape. Never replace the hidden
    # neutral reference used to evaluate the existing additive expressions.
    for layer in layers:
        target = "mesh:" + meshes[layer]
        axes = c.call("workspace_inspect", {"target": target})[0]["axes"]
        axes[jaw] = [0, 0.05, 0.25]
        keys = [dict(zip(axes, values)) for values in product(*axes.values())]
        keys = [key for key in keys if key[jaw] or key[split] > 0]
        c.edit("keyform_apply", changes=[
            {"op": "copy", "target": target, "from": {**key, jaw: 1}, "key": key, "channels": ["geometry"]}
            for key in keys])
        if layer == "mouth_lip_open":
            # Give the lip rim room for the generated O at maximum negative mouth form.
            c.edit("rig_deform", changes=[
                {"target": target, "key": key, "operations": [stretch(1.08, 1.12)]}
                for key in keys if key["ParamMouthForm"] == -1 and key[jaw] > 0])
    # Compress the three layers together in their parent's space. Teeth retain their upper anchor.
    cage = c.edit("rig_create_warp", name="自然开合", targets=["mesh:" + meshes[n] for n in layers],
                  rows=2, columns=2, fit_local=False)["target"]
    heights = [(0, 0.45), (0.05, 0.18), (0.25, 0.36), (0.375, 0.586), (0.45, 0.796), (0.5, 1), (1, 1)]
    c.edit("keyform_apply", changes=[{"op": "seed", "target": cage, "key": {jaw: j}} for j, _ in heights])
    c.edit("rig_deform", changes=[{"target": cage, "key": {jaw: j}, "operations": [stretch(1, h, 0.397)]}
                                  for j, h in heights if j < 1])
    c.edit("author_axis", parameter={"id": "ParamU"}, summary="Round the regular cavity with the U track",
           shapes=[{"target": cage, "value": 1, "operations": [stretch(0.8, 1)]}])


def build(c, src, out):
    from p2l_review import paged
    import p2l_steps as steps
    psd = (ROOT / src["psd"]).resolve()
    if psd.parent != ROOT or psd.suffix != ".psd":
        raise ValueError("Expected one local layered PSD")
    c.call("project_import_psd", {"state": c.state(), "path": str(psd), "discard_unsaved": True, "modifiers": "recommended"})
    rows = steps.tag_and_generate(c, src)
    write(out / "tags.json", rows)
    if steps.bake(c)[1] or steps.plain_ids(c)[1]:
        raise ValueError("Unbaked modifiers or refused identifiers")
    meshes = steps.meshes_by_layer(c)
    missing = {p["id"] for p in src["parts"]} - meshes.keys()
    if missing:
        raise ValueError(f"Missing meshes: {sorted(missing)}")
    masks = [{"action": "static", "kind": "mesh", "id": meshes[p["id"]], "masked_by": [meshes[p["clipBy"]]],
              "invert_mask": False} for p in src["parts"] if p["clipBy"]]
    for i in range(0, len(masks), 64):
        c.edit("rig_edit_structure", edits=masks[i:i + 64])
    for p in src["parts"]:
        if p.get("grip"):
            bind_grip(c, p, meshes, src["scale"])
    if steps.rig_pout(c, meshes):
        rounded_mouth(c, meshes, (src["rigUnits"].get("render") or {}).get("expressive", False))
    add_controls(c, meshes, src)
    if (src["rigUnits"].get("render") or {}).get("expressive"):
        mouth_contact(c, meshes)
    params = paged(c, "parameters")
    write(out / "parameters.json", params)
    c.call("project_save_as", {"state": c.state(), "path": str(out / "studio.psd2live")})
    for target in ["cmo3", "vtube-studio"]:
        folder = out / target
        folder.mkdir()
        settings = steps.EXPORT_SETTINGS if target == "vtube-studio" else {}
        c.call("project_export_target", {"state": c.state(), "target": target, "output_directory": str(folder), "settings": settings})
    return params


def idle_motions(folder, refs, config, known):
    # Reuse the authored timing and easing, never camera-driven eyelids or lips during normal tracking.
    original = read(folder / refs["Motions"]["Idle"][0]["File"])
    base = {c["Id"]: c for c in original["Curves"] if c["Target"] == "Parameter"}
    for lost in (False, True):
        curves = []
        segments = points = 0

        def add(pid, gain=1, bias=0, source=None):
            nonlocal segments, points
            if pid not in known or (source or pid) not in base:
                return
            values = list(base[source or pid]["Segments"])
            i = 0
            while i < len(values):
                if i:
                    n = 3 if values[i] == 1 else 1
                    i += 1
                    segments += 1
                else:
                    n = 1
                for _ in range(n):
                    values[i + 1] = values[i + 1] * gain + bias
                    i += 2
                    points += 1
            curves.append({"Target": "Parameter", "Id": pid, "Segments": values})

        add("ParamArmL", 0.048, -0.024, "ParamBreath")
        add("ParamArmR", 0.041, -0.0205, "ParamBreath")
        add("ParamCatEarGlow", 0.12, 0.84, "ParamBreath")
        for coord in ("X", "Y", "Z"):
            for prefix in ("ParamAngle", "ParamBodyAngle"):
                add(prefix + coord, 0.5 if lost else 0.18)
        if lost:
            for pid in ("ParamBreath", "ParamEyeLOpen", "ParamEyeROpen", "ParamEyeBallX", "ParamEyeBallY"):
                add(pid)
            add("ParamMouthOpenY", 0, 0, "ParamBreath")
        if not curves:
            raise ValueError("No compatible idle animation curves")
        meta = dict(original["Meta"], Loop=True, FadeInTime=0.45, FadeOutTime=0.35, CurveCount=len(curves),
                    TotalSegmentCount=segments, TotalPointCount=points, UserDataCount=0, TotalUserDataSize=0)
        name = "TrackingLost" if lost else "StudioIdle"
        file = name + ".motion3.json"
        write(folder / file, {"Version": 3, "Meta": meta, "Curves": curves})
        refs["Motions"][name] = [{"File": file}]
        field = "IdleAnimationWhenTrackingLost" if lost else "IdleAnimation"
        config["FileReferences"][field] = file
    config.setdefault("GeneralSettings", {})["TimeUntilTrackingLostIdleAnimation"] = 0.0


def tracking_profiles(out, filename, config, known):
    # VTS allows only one driver per output. Each opt-in profile replaces the complete settings file.
    base = {s["OutputLive2D"]: dict(s, UseBlinking=False) for s in config["ParameterSettings"]}
    if "ParamLowerBite" in known and "ParamAngleX" in base:
        base["ParamAngleX"].update(ClampInput=True, ClampOutput=True, OutputRangeLower=-30, OutputRangeUpper=30)
    for name in ("Webcam", "iPhone", "VBridger"):
        settings = base.copy()

        def connect(source, target, low=0, high=1, start=0, end=1):
            if target in known:
                settings[target] = dict(base["ParamMouthOpenY"], Name=source, Input=source, OutputLive2D=target,
                                        ClampInput=True, ClampOutput=True, InputRangeLower=low, InputRangeUpper=high,
                                        OutputRangeLower=start, OutputRangeUpper=end, Smoothing=6)

        if name == "Webcam":
            for key in ("ParamMouthX", "ParamCheekPuff"):
                settings.pop(key, None)
        else:
            connect("TongueOut", "ParamTongueUp")
        if name == "VBridger":
            for side in "LR":
                connect(side + "EyeSquint", "ParamEye" + side + "Smile")
                connect("mouthSmile" + side, "ParamMouthSmile" + side)
            connect("MouthFunnel", "ParamMouthFunnel")
            connect("MouthPucker", "ParamMouthPucker")
            connect("MouthRollLower", "ParamLowerBite")
            connect("MouthPressLipOpen", "ParamLipPress", -1, 0, 1, 0)
        else:
            for v in "AIE":
                connect("Voice" + v, "Param" + v)
            connect("VoiceO", "ParamMouthFunnel")
            connect("VoiceU", "ParamMouthPucker")
        profile = dict(config, ParameterSettings=list(settings.values()))
        path = out / "profiles" / name
        path.mkdir(parents=True)
        write(path / filename, profile)
        if name == "Webcam":
            write(out / "model" / filename, profile)


def expression_offsets(rows, source_defaults, target_defaults):
    # Studio omits zero offsets. A neutral blush can still need a nonzero offset on another rig.
    vals = {p["Id"]: p["Value"] for p in rows}
    for pid in ("ParamMouthForm", "ParamCheek"):
        if pid in source_defaults and pid in target_defaults:
            vals[pid] = round(vals.get(pid, 0) + source_defaults[pid] - target_defaults[pid], 6)
    return vals


def expression_rows(values, known, tracking=False):
    rows = []
    for pid, value in values.items():
        if pid not in known or tracking and (pid.startswith("ParamMouth") or pid in
                                             ("ParamCheekPuff", "ParamLowerBite", "ParamTongueUp", "ParamLipPress")):
            continue
        # A tracked half-blink scales with the preset. A fully closed eye always stays closed.
        eye = pid in ("ParamEyeLOpen", "ParamEyeROpen")
        if pid == "ParamMouthOpenY":
            value = min(value, 0.90)  # Leave room for jaw motion during laughter.
        rows.append({"Id": pid, "Value": 1 + value if eye else value, "Blend": "Multiply" if eye else "Add"})
    return rows


def assemble(out, src, params):
    from assemble import MOTION_NAMES, _hotkey, _id
    target = out / "vtube-studio"
    model_file, = target.glob("*.model3.json")
    vt_file, = target.glob("*.vtube.json")
    model, config = read(model_file), read(vt_file)
    refs = model["FileReferences"]
    names = {m["File"]: MOTION_NAMES.get(k, k) for k, items in refs.get("Motions", {}).items() for m in items}
    keys = [_hotkey(name, "TriggerAnimation", file, 0) for file, name in names.items()]
    for n, key in enumerate(keys[:5], 13):
        key["Triggers"]["Trigger1"] = "F" + str(n)
    installed = out / "model"
    installed.mkdir()
    for file in [refs["Moc"], *refs["Textures"], refs["Physics"], refs["DisplayInfo"], *names]:
        (installed / file).parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(target / file, installed / file)
    source_defaults = {p["id"]: p["default"] for p in read(ROOT / "parameters.json")["parameters"]}
    target_defaults = {p["id"]: p["default"] for p in params}
    known = set(target_defaults)
    refs["Expressions"] = []
    missing = set()
    omitted = set()
    enhanced = (src["rigUnits"].get("render") or {}).get("expressive")
    variants = out / "profiles/Expressions"
    if enhanced:
        for mode in ("Performance", "Tracking"):
            (variants / mode).mkdir(parents=True)

    def expression(label, file, values, is_preset=True):
        omitted.update(values.keys() - known)
        rows = expression_rows(values, known)
        if not rows:
            raise ValueError("No targets for " + label)
        clip = {"Type": "Live2D Expression", "FadeInTime": 0.25, "FadeOutTime": 0.25, "Parameters": rows}
        write(installed / file, clip)
        if enhanced and is_preset:
            live = expression_rows(values, known, tracking=True)
            if not live:
                raise ValueError("No non-speech targets for " + label)
            write(variants / "Performance" / file, clip)
            write(variants / "Tracking" / file, dict(clip, Parameters=live))
        refs["Expressions"].append({"Name": label, "File": file})
        n = len(refs["Expressions"])
        key = _hotkey(label, "ToggleExpression", file, n if n < 8 else 0)
        if is_preset and 8 <= n <= 25:
            key["Triggers"].update(Trigger1="RightShift" if n < 17 else "RightControl", Trigger2=f"Numpad{1 + (n - 8) % 9}")
        keys.append(key)

    for item in read(ROOT / "reference/expressions.json")["expressions"]:
        source = (ROOT / item["file"]).resolve()
        if source.parent != ROOT / "expressions":
            raise ValueError("Expected a local expression")
        vals = expression_offsets(read(source)["Parameters"], source_defaults, target_defaults)
        # This rig keys the rounded layer against jaw openness. Preserve live motion on all three mouth axes.
        if "ParamMouthPoutSize" in known:
            u, o = vals.get("ParamMouthPucker", 0), vals.get("ParamMouthFunnel", 0)
            if (u >= 0.66 if enhanced else max(u, o) >= 0.5):
                vals["ParamMouthPucker"] = u if enhanced else 1
                vals["ParamMouthPoutSize"] = min(0, max(-1, (0.72 + o * 0.40 - u * 0.20 - 1) / 0.38))
        expression(item["nameZh"], "studio_" + source.name, vals)
    for tag in read(out / "tags.json"):
        if tag["variant"] and tag["variant"][1].startswith("ParamShow"):
            toggle = tag["variant"][1]
            expression(tag["layer"], "show_" + toggle + ".exp3.json", {toggle: 1}, is_preset=False)
    clips = read(ROOT / "reference/gestures.json")["gestures"] if enhanced else []
    if enhanced and (len(clips) != 12 or len({item["id"] for item in clips}) != 12):
        raise ValueError("Expected twelve distinct Studio gestures")
    limits = {p["id"]: (p["min"], p["max"]) for p in params}
    for n, item in enumerate(clips, 1):
        source = (ROOT / item["file"]).resolve()
        if source.parent != ROOT / "gestures" or source.name != item["id"] + ".motion3.json":
            raise ValueError("Unexpected gesture " + str(item["id"]))
        motion = read(source)
        if not motion["Curves"] or motion["Meta"]["Loop"] or motion["Meta"]["Duration"] != item["duration"]:
            raise ValueError("Invalid gesture duration or curves " + item["id"])
        for curve in motion["Curves"]:
            pid = curve["Id"]
            if pid not in known or not pid.startswith(("ParamAngle", "ParamBodyAngle", "ParamEyeBall", "ParamArm")):
                raise ValueError("Unmapped gesture parameter " + pid)
            lo, hi = limits[pid]
            values = curve["Segments"]
            if (values[:2] != [0, 0] or values[-2:] != [item["duration"], 0] or (len(values) - 2) % 7
                    or any(not lo <= values[i] <= hi for i in range(1, len(values), 7))):
                raise ValueError("Out-of-range gesture parameter " + pid)
        file = "gesture_" + source.name
        shutil.copyfile(source, installed / file)
        refs["Motions"]["Gesture_" + item["id"]] = [{"File": file}]
        key = _hotkey("动作 · " + item["nameZh"], "TriggerAnimation", file, 0)
        key["Triggers"].update(Trigger1="RightShift", Trigger2=f"F{n}")
        keys.append(key)
    keys.append(_hotkey("清除表情", "RemoveAllExpressions", "", 8))
    config.update(Name=src["character"], ModelID=_id(src["packId"] + src["rigHash"]), Hotkeys=keys)
    idle_motions(installed, refs, config, known)
    write(installed / model_file.name, model)
    tracking_profiles(out, vt_file.name, config, known)
    grid = read(ROOT / "reference/poses-1960.json")
    required = set(grid["controls"] + grid["expressiveControls"])
    required.update(k for row in grid["cases"] for k in row["parameters"])
    required.update(k for row in read(ROOT / "reference/pose-checks.json")["cases"] for k in row["values"])
    missing.update(required - known)
    missing.update(omitted - {"ParamCatEarGlow"} if "ParamCatEarGlow" not in required else omitted)
    write(out / "binding-report.json", {
        "packId": src["packId"], "rigHash": src["rigHash"], "parameters": len(params),
        "missing": sorted(missing), "omitted": sorted(omitted), "expressions": len(refs["Expressions"]), "motions": len(names),
        "grips": [p["id"] for p in src["parts"] if p.get("grip")], "automaticMotions": 2, "gestures": len(clips),
        "profiles": ["Webcam", "iPhone", "VBridger"],
        "core": "UNVERIFIED", "vts": "UNVERIFIED", "visual": "UNVERIFIED",
    })
    if missing:
        raise SystemExit("Missing controls. Review binding-report.json: " + ", ".join(sorted(missing)))
    print("Model candidate generated. Check the rig, facial motion, Core and VTS separately.")


def main():
    parser = argparse.ArgumentParser(description="Build editable projects and a VTS candidate with a local PSD2Live 3.8.2.")
    parser.add_argument("app", type=Path, help="Path to PSD2Live.app or PSD2Live.exe")
    args = parser.parse_args()
    if (KIT / "VERSION").read_text(encoding="utf-8").strip() != "0.1.0":
        raise ValueError("Run get-vts-kit.py for v0.1.0 first")
    sys.path.insert(0, str(KIT / "lib"))
    src = read(ROOT / "parts.json")
    folder = ROOT / "studio-build"
    folder.mkdir(exist_ok=True)
    n = 1
    while (folder / f"run-{n:02d}").exists():
        n += 1
    out = folder / f"run-{n:02d}"
    out.mkdir()
    print(out, flush=True)
    with TemporaryDirectory(dir=out) as temp, workspace(args.app.resolve(), Path(temp)) as c:
        params = build(c, src, out)
    assemble(out, src, params)


if __name__ == "__main__":
    main()
