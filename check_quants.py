"""Nougan Quant Checker: see which format every layer of a .safetensors file got.

Usage: python check_quants.py [path]     (or run it and paste the path)
Standard library only. Reads the header and the small comfy_quant records.
"""
import json
import os
import struct
import sys
from collections import OrderedDict

os.system("")  # turns on ANSI colours in Windows terminals
sys.stdout.reconfigure(encoding="utf-8", errors="replace")

# label prefix -> 256-colour code
COLORS = {"w3": 196, "w4": 208, "w5": 226, "w6": 46, "w8": 39,
          "fp8": 135, "mxfp8": 171, "nvfp4": 205, "w4a4": 162, "awq": 130,
          "full": 245}
# comfy_quant "format" -> (name, weight bits, activation bits)
FORMATS = {
    "w3a8_int8": ("w3", 3, 8), "asym_w4a8_int8": ("w4", 4, 8),
    "w5a8_int8": ("w5", 5, 8), "w6a8_int8": ("w6", 6, 8),
    "int8_tensorwise": ("w8", 8, 8), "float8_e4m3fn": ("fp8", 8, 16),
    "mxfp8": ("mxfp8", 8, 8), "nvfp4": ("nvfp4", 4, 4),
    "convrot_w4a4": ("w4a4", 4, 4), "awq_w4a16": ("awq", 4, 16),
}


def paint(text, name):
    return f"\033[38;5;{COLORS.get(name, 255)}m{text}\033[0m"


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


def report(path):
    layers = inspect(path)
    if not layers:
        print("No 2-D weights or quant records found.")
        return
    width = min(max(len(k) for k in layers), 70)
    print(f"\n{os.path.basename(path)}  ({os.path.getsize(path) / 1e9:.2f} GB)\n")
    for layer, (name, label, rot, params, size) in layers.items():
        print(f"{paint('██', name)} {layer[-width:]:<{width}}  "
              f"{paint(f'{label:<7}', name)} {rot:<8}{size / 1e6:9.2f} MB")

    print("\nLayer map (one block per layer, in model order)")
    blocks = [paint("█", v[0]) for v in layers.values()]
    for i in range(0, len(blocks), 64):
        print("  " + "".join(blocks[i:i + 64]))

    totals = OrderedDict()
    for name, label, _, params, size in layers.values():
        t = totals.setdefault(label, [name, 0, 0, 0])
        t[1] += 1
        t[2] += params
        t[3] += size
    all_params = sum(t[2] for t in totals.values()) or 1
    print("\nSummary            layers   share of weights       MB")
    for label, (name, count, params, size) in sorted(totals.items()):
        share = params / all_params
        print(f"  {paint(f'{label:<8}', name)} {count:>12}   {share:6.1%} "
              f"{paint('▇' * round(share * 20), name):<1}  {size / 1e6:10.1f}")

    quant = [v for v in layers.values() if v[0] != "full" and v[3]]
    if quant:
        avg = sum(v[4] * 8 for v in quant) / sum(v[3] for v in quant)
        print(f"\nAverage weight bits (quantized layers): {avg:.2f}")


if __name__ == "__main__":
    target = sys.argv[1] if len(sys.argv) > 1 else None
    while True:
        path = (target or input("\nPaste model path (Enter to quit): ")).strip().strip("\"'")
        if not path:
            break
        try:
            report(path)
        except Exception as e:
            print(f"Couldn't read it: {e}")
        if target:
            break
        target = None
