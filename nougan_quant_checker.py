"""Nougan Quant Checker: shows which format every layer of a model got."""
import json
import os
import random
import struct
from collections import OrderedDict

import numpy as np
import torch
from PIL import Image, ImageDraw, ImageFont

import folder_paths

FOLDERS = ["diffusion_models", "checkpoints", "text_encoders"]
COLORS = {"w3": (239, 68, 68), "w4": (249, 140, 34), "w5": (240, 210, 40), "w6": (52, 211, 92),
          "w8": (56, 160, 255), "fp8": (165, 110, 255), "mxfp8": (205, 120, 255),
          "nvfp4": (255, 110, 185), "w4a4": (210, 60, 140), "awq": (170, 110, 50),
          "full": (140, 145, 160)}

# comfy_quant "format" -> (name, weight bits, activation bits)
FORMATS = {
    "w3a8_int8": ("w3", 3, 8), "asym_w4a8_int8": ("w4", 4, 8),
    "w5a8_int8": ("w5", 5, 8), "w6a8_int8": ("w6", 6, 8),
    "int8_tensorwise": ("w8", 8, 8), "float8_e4m3fn": ("fp8", 8, 16),
    "mxfp8": ("mxfp8", 8, 8), "nvfp4": ("nvfp4", 4, 4),
    "convrot_w4a4": ("w4a4", 4, 4), "awq_w4a16": ("awq", 4, 16),
}


def read_file(path):
    with open(path, "rb") as f:
        size = struct.unpack("<Q", f.read(8))[0]
        header = json.loads(f.read(size))
        meta = header.pop("__metadata__", None) or {}
        records = {}
        if "_quantization_metadata" in meta:
            records.update(json.loads(meta["_quantization_metadata"]).get("layers", {}))
        for key, info in header.items():
            if key.endswith(".comfy_quant"):
                start, end = info["data_offsets"]
                f.seek(8 + size + start)
                records[key[: -len(".comfy_quant")]] = json.loads(f.read(end - start))
    return header, records


def nbytes(info):
    return info["data_offsets"][1] - info["data_offsets"][0]


def inspect(path):
    header, records = read_file(path)
    layers = OrderedDict()
    order = sorted(header, key=lambda k: [int(p) if p.isdigit() else 0 for p in k.split(".")])
    for key in order:
        if not key.endswith(".weight"):
            continue
        layer, info = key[: -len(".weight")], header[key]
        record = records.get(layer)
        if record:
            fmt = record.get("format", "?")
            name, bits, act = FORMATS.get(fmt, (fmt, None, None))
            if record.get("full_precision_matrix_mult"):
                act = 16
            label = f"{name}a{act}"
            if name in ("fp8", "mxfp8", "nvfp4", "awq", "w4a4"):
                label = name + ("a16" if record.get("full_precision_matrix_mult") else "")
            rot = "convrot" if record.get("convrot") or fmt == "convrot_w4a4" else ""
        elif len(info["shape"]) == 2:
            name, label, rot = "full", info["dtype"].lower(), ""
            bits = {"BF16": 16, "F16": 16, "F32": 32}.get(info["dtype"])
        else:
            continue  # norms and other 1-D / conv weights
        params = nbytes(info) * 8 / bits if bits else 0
        layers[layer] = (name, label, rot, params, nbytes(info))
    return layers


def font(size):
    try:
        return ImageFont.load_default(size=size)
    except TypeError:  # older Pillow
        return ImageFont.load_default()


def totals_of(layers):
    totals = OrderedDict()
    for name, label, _, params, size in layers.values():
        t = totals.setdefault(label, [name, 0, 0, 0])
        t[1] += 1
        t[2] += params
        t[3] += size
    return OrderedDict(sorted(totals.items()))


def block_rows(layers, per_row=8):
    """Group layers by block: everything up to the first number in the name."""
    groups = OrderedDict()
    for key, value in layers.items():
        parts = key.split(".")
        cut = next((i + 1 for i, p in enumerate(parts) if p.isdigit()), max(len(parts) - 1, 1))
        groups.setdefault(".".join(parts[:cut]), []).append((".".join(parts[cut:]) or parts[-1], value))
    rows = []
    for block, items in groups.items():
        for i in range(0, len(items), per_row):
            rows.append((block if i == 0 else "", items[i:i + per_row]))
    return rows


def draw_report(title, layers, max_rows=200):
    totals, rows = totals_of(layers), block_rows(layers)
    width, label_w, cell_w, cell_h = 1400, 280, 136, 40
    shown = rows[:max_rows]
    height = 110 + 30 * len(totals) + len(shown) * (cell_h + 6) + 60
    img = Image.new("RGB", (width, height), (14, 17, 27))
    d = ImageDraw.Draw(img)
    big, mid, small = font(26), font(16), font(12)
    d.text((20, 18), title[:90], font=big, fill=(242, 244, 250))
    all_params = sum(t[2] for t in totals.values()) or 1
    y = 66
    for label, (name, count, params, size) in totals.items():
        color = COLORS.get(name, (255, 255, 255))
        share = params / all_params
        d.rectangle([20, y, 40, y + 20], fill=color)
        d.text((50, y), label, font=mid, fill=color)
        d.rectangle([150, y + 3, 150 + int(share * 600), y + 17], fill=color)
        d.text((770, y), f"{count} layers   {share:.1%} of weights   {size / 1e6:,.1f} MB",
               font=mid, fill=(185, 192, 212))
        y += 30
    y += 24
    for block, items in shown:
        d.text((20, y + 12), block[-36:], font=small, fill=(185, 192, 212))
        for i, (short, (name, label, *_)) in enumerate(items):
            x = label_w + i * cell_w
            d.rectangle([x, y, x + cell_w - 6, y + cell_h], fill=COLORS.get(name, (255, 255, 255)))
            d.text((x + 6, y + 4), label, font=mid, fill=(10, 12, 18))
            d.text((x + 6, y + 24), short[-18:], font=small, fill=(10, 12, 18))
        y += cell_h + 6
    if len(rows) > max_rows:
        d.text((20, y + 8), f"{len(rows) - max_rows} more rows, see the text report.",
               font=mid, fill=(242, 244, 250))
    return img


def text_report(title, layers):
    lines = [title, ""]
    lines += [f"{v[1]:<8} {v[2]:<8}{v[4] / 1e6:9.2f} MB  {k}" for k, v in layers.items()]
    lines += ["", "Summary"]
    lines += [f"{label:<8} {t[1]:>5} layers  {t[3] / 1e6:10.1f} MB" for label, t in totals_of(layers).items()]
    quant = [v for v in layers.values() if v[0] != "full" and v[3]]
    if quant:
        avg = sum(v[4] * 8 for v in quant) / sum(v[3] for v in quant)
        lines.append(f"Average weight bits (quantized layers): {avg:.2f}")
    return "\n".join(lines)


def files_in(folder):
    try:
        names = folder_paths.get_filename_list(folder)
    except Exception:
        names = []
    return ["None"] + sorted(n for n in names if n.lower().endswith(".safetensors"))


def resolve_path(source, diffusion_model, checkpoint, text_encoder, custom_path):
    if source == "custom path":
        path = custom_path.strip().strip("\"'")
    else:
        name = dict(zip(FOLDERS, (diffusion_model, checkpoint, text_encoder)))[source]
        path = folder_paths.get_full_path(source, name) if name != "None" else None
    if not path or not os.path.isfile(path):
        raise ValueError(f"Nougan Quant Checker: no file for source '{source}'.")
    return path


class NouganQuantChecker:
    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {
            "source": (FOLDERS + ["custom path"], {"default": "diffusion_models"}),
            "diffusion_model": (files_in("diffusion_models"),),
            "checkpoint": (files_in("checkpoints"),),
            "text_encoder": (files_in("text_encoders"),),
            "custom_path": ("STRING", {"default": "", "placeholder": "path to a .safetensors file"}),
        }}

    RETURN_TYPES = ("IMAGE", "STRING")
    RETURN_NAMES = ("map", "report")
    FUNCTION = "check"
    CATEGORY = "Nougan/Model Tools"
    OUTPUT_NODE = True

    @classmethod
    def IS_CHANGED(cls, **kwargs):
        try:
            path = resolve_path(**kwargs)
            return f"{path}:{os.path.getmtime(path)}"
        except Exception:
            return float("nan")

    def check(self, source, diffusion_model, checkpoint, text_encoder, custom_path):
        path = resolve_path(source, diffusion_model, checkpoint, text_encoder, custom_path)
        layers = inspect(path)
        if not layers:
            raise ValueError("Nougan Quant Checker: no 2-D weights or quant records found.")
        title = os.path.basename(path)
        img = draw_report(title, layers)
        name = f"nougan_quant_{random.randrange(10**9)}.png"
        temp = folder_paths.get_temp_directory()
        os.makedirs(temp, exist_ok=True)
        img.save(os.path.join(temp, name))
        tensor = torch.from_numpy(np.asarray(img).astype(np.float32) / 255.0)[None]
        return {"ui": {"images": [{"filename": name, "subfolder": "", "type": "temp"}]},
                "result": (tensor, text_report(title, layers))}


NODE_CLASS_MAPPINGS = {"NouganQuantChecker": NouganQuantChecker}
NODE_DISPLAY_NAME_MAPPINGS = {"NouganQuantChecker": "Nougan Quant Checker 🔬"}
