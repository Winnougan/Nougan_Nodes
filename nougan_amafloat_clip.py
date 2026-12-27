"""Nougan AmaFloat CLIP nodes (experimental): compress, save, load.

Drop into ComfyUI/custom_nodes. Needs ComfyUI-AmaFloat installed: it reuses that
pack's internal helpers, so an AmaFloat update can break this file.
INT8 (int8_tensorwise, incl. ConvRot) and BF16 linear layers only; embeddings,
lm_head and vision layers are left uncompressed.

INT8 weights are compressed losslessly for disk, but Load CLIP unpacks them back
into native ComfyUI INT8 modules so inference runs on ComfyUI's native INT8
kernels and dynamic VRAM. Only BF16 files run live-compressed through AmaFloat.
"""
import json
import logging
import os
import sys

import torch

import comfy.model_management
import comfy.sd
import comfy.utils
import folder_paths

SKIP = ("embed", "lm_head", "visual")
MIN_NUMEL = 1 << 16
SUFFIX = ".amaf.safetensors"


def _ama_nodes():
    for mod in list(sys.modules.values()):
        ns = getattr(mod, "__dict__", {})
        if "AmaFloatCompress" in ns and "_install" in ns:
            return mod
    raise RuntimeError("ComfyUI-AmaFloat is not loaded. Install it and restart ComfyUI.")


def _bind_main_hook(cm):
    """Make AmaFloat's budget/profiling hook fire during Generate Text.

    AmaFloat puts its end-of-pass hook on `te` (cond_stage_model), which runs for
    prompt encoding. clip.generate() bypasses it: it calls transformer.generate()
    and inner `.forward()` methods directly, so cm.profiling stays True forever and
    budget_mb (0 / N / -1) is never applied. Hook the last main-model linear that
    is still called via nn.Module.__call__ on every main forward pass instead.
    """
    entries = [
        e for e in cm.entries
        if not any(s in e.name.split(".") for s in ("mtp", "dflash", "visual", "vision"))
    ] or list(cm.entries)
    if not entries:
        return
    if getattr(cm, "root_hook", None) is not None:
        cm.root_hook.remove()
    cm.root_hook = entries[-1].module.register_forward_hook(cm._after_forward)


def _unpack_int8_to_native(ama, cm, int8_templates, mods):
    """Decode i8 entries from `cm` into native INT8 QuantizedTensors and detach cm.

    Keeps each native MixedPrecision Linear module, its class, scales and quant
    config, with the original bit-exact int8 codes restored. Decodes one entry at
    a time through a temporary GPU buffer and stages codes on CPU, so peak extra
    VRAM is one layer rather than the whole encoder.
    """
    dev = cm.device
    stream = torch.cuda.current_stream(dev)
    staged = []
    for e in cm.entries:
        if e.src != "i8":
            raise RuntimeError("Mixed INT8/BF16 AmaFloat CLIP files are not supported.")
        blob_cpu = e.blob
        e.blob = blob_cpu.to(dev, non_blocking=False)
        out = torch.empty(e.padded(), dtype=torch.int8, device=dev)
        cm._decode_one(e, out, stream)  # synchronizes `stream` before returning
        codes = out[:e.n].cpu().reshape(e.shape)  # contiguous CPU tensor of exact size
        staged.append((e.name, [t for t, _ in e.tied], codes))
        e.blob = blob_cpu
        del out
    torch.cuda.empty_cache()

    # Detach cm without calling cm.offload()/remove(), which would rewrite weights.
    for h in list(getattr(cm, "hooks", ())):
        h.remove()
    cm.hooks = []
    if getattr(cm, "root_hook", None) is not None:
        cm.root_hook.remove()
        cm.root_hook = None
    root = cm.root
    if getattr(root, "_amafloat", None) is cm:
        delattr(root, "_amafloat")

    for name, tied_names, codes in staged:
        qt = ama._Int8Wrap(int8_templates[name])(codes)  # QuantizedTensor on CPU
        for n in [name] + tied_names:
            m = mods[n]
            m.__dict__.pop("weight", None)
            comfy.utils.set_attr_param(m, "weight", qt)


class NouganAmaFloatCompressCLIP:
    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {
            "clip": ("CLIP",),
            "budget_mb": ("INT", {"default": -1, "min": -1, "max": 1 << 20}),
            "reserve_mb": ("INT", {"default": 1024, "min": 0, "max": 1 << 20}),
            "host_streaming": (["auto", "on", "off"], {"default": "auto"}),
        }}

    RETURN_TYPES = ("CLIP",)
    FUNCTION = "run"
    CATEGORY = "Nougan/AmaFloat"

    def run(self, clip, budget_mb, reserve_mb, host_streaming):
        ama = _ama_nodes()
        out = clip.clone()
        if out.patcher.patches:
            raise RuntimeError("Text encoder LoRAs are not supported here yet. Remove them first.")
        te = out.cond_stage_model
        cm = getattr(te, "_amafloat", None)
        if cm is None:
            int8, sources = {}, {}
            for name, m in te.named_modules():
                if any(s in name for s in SKIP):
                    continue
                w = m._parameters.get("weight")
                q = ama._int8_weight(m)
                if q is not None and q._qdata.numel() >= MIN_NUMEL:
                    int8[name] = type(q)(q._qdata.to("meta"), q._layout_cls, q._params)
                    sources[name] = lambda m=m: m._parameters["weight"]._qdata
                elif (ama._compressible_module(m) and not isinstance(m, torch.nn.Embedding)
                      and type(w) in (torch.Tensor, torch.nn.Parameter)
                      and w.dtype == torch.bfloat16 and w.numel() >= MIN_NUMEL):
                    sources[name] = lambda m=m: m._parameters["weight"]
            if not sources:
                raise RuntimeError("AmaFloat CLIP: no INT8 or BF16 linear layers found in this text encoder.")
            cm = ama.amafloat.compress_from(
                te, sources, device=comfy.model_management.get_torch_device(), offloaded=True,
                host_streaming=ama._host_streaming(host_streaming), **ama._pin_args())
            for entry in cm.entries:
                if entry.name in int8:
                    ama._adopt_int8(cm, entry, int8[entry.name])
            ama._detach_from_comfy_ops(cm)
            st = cm.stats()
            logging.info("Nougan AmaFloat CLIP: %d layers (%d INT8), %.0f -> %.0f MiB", st["layers"],
                         len(int8), st["bf16_bytes"] / 2**20, st["compressed_bytes"] / 2**20)
            if int8:
                logging.info("Nougan AmaFloat CLIP: INT8 files are unpacked to native ComfyUI INT8 by Load CLIP.")
        _bind_main_hook(cm)
        ama._install(out.patcher, cm, budget_mb, reserve_mb)
        return (out,)


class NouganAmaFloatSaveCLIP:
    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {"clip": ("CLIP",), "filename": ("STRING", {"default": "qwen_int8"})}}

    RETURN_TYPES = ()
    FUNCTION = "run"
    OUTPUT_NODE = True
    CATEGORY = "Nougan/AmaFloat"

    def run(self, clip, filename):
        ama = _ama_nodes()
        te = clip.cond_stage_model
        if getattr(te, "_amafloat", None) is None:
            raise RuntimeError("Connect this after AmaFloat Compress CLIP.")
        if clip.patcher.patches:
            raise RuntimeError("Remove text encoder LoRAs before saving.")
        name = filename if filename.endswith(SUFFIX) else filename + SUFFIX
        path = os.path.join(folder_paths.get_folder_paths("text_encoders")[0], name)
        ama.amafloat.save(te, path)
        logging.info("Nougan AmaFloat CLIP: saved %s", path)
        return ()


class NouganAmaFloatLoadCLIP:
    @classmethod
    def INPUT_TYPES(cls):
        files = [f for f in folder_paths.get_filename_list("text_encoders") if f.endswith(SUFFIX)]
        types = [t.name.lower() for t in comfy.sd.CLIPType]
        return {"required": {
            "clip_name": (files,),
            "type": (types, {"default": "stable_diffusion"}),
            "budget_mb": ("INT", {"default": -1, "min": -1, "max": 1 << 20}),
            "reserve_mb": ("INT", {"default": 1024, "min": 0, "max": 1 << 20}),
            "host_streaming": (["auto", "on", "off"], {"default": "auto"}),
        }}

    RETURN_TYPES = ("CLIP",)
    FUNCTION = "run"
    CATEGORY = "Nougan/AmaFloat"

    def run(self, clip_name, budget_mb, reserve_mb, host_streaming, **inputs):
        # The input is called "type"; taking it by name would hide Python's type().
        type_name = inputs["type"]
        from safetensors import safe_open

        ama = _ama_nodes()
        path = folder_paths.get_full_path_or_raise("text_encoders", clip_name)
        ours = (ama.BLOB_PREFIX, ama.EXC_IDX_PREFIX, ama.EXC_VAL_PREFIX)
        with safe_open(path, framework="pt", device="cpu") as f:
            meta = json.loads(f.metadata()[ama.META_KEY])
            sd = {k: f.get_tensor(k) for k in f.keys() if not k.startswith(ours)}

        # Stand-ins with the right shape and dtype so ComfyUI can build the encoder.
        # expand() keeps them at one element in memory.
        for name, md in meta.items():
            dtype = ama.SRC_DTYPE[md.get("src", "bf16")]
            for n in [name] + md.get("tied", []):
                sd[n + ".weight"] = torch.zeros((1,) * len(md["shape"]), dtype=dtype).expand(md["shape"])

        # Saved keys look like "<encoder>.transformer.<key>"; ComfyUI's loader wants "<key>".
        plain = {k.split(".transformer.", 1)[1]: v for k, v in sd.items() if ".transformer." in k}
        # ComfyUI recognises Qwen 3.5 by its original "model.language_model." names,
        # which it renames to "model." on load, so put them back before detection.
        if "model.layers.0.linear_attn.A_log" in plain:
            plain = {("model.language_model." + k[len("model."):]
                      if k.startswith("model.") and not k.startswith("model.lm_head.") else k): v
                     for k, v in plain.items()}
        clip_type = getattr(comfy.sd.CLIPType, type_name.upper(), comfy.sd.CLIPType.STABLE_DIFFUSION)
        # Keep ComfyUI's normal patcher (dynamic VBAR when enabled): it coexists with
        # KVCacheModel during generation. Classic ModelPatcher partially unloads and
        # detaches the CLIP mid-generation when KVCacheModel loads.
        clip = comfy.sd.load_text_encoder_state_dicts(
            state_dicts=[plain], clip_type=clip_type, model_options={}, disable_dynamic=False,
            embedding_directory=folder_paths.get_folder_paths("embeddings"))

        te = clip.cond_stage_model
        mods = dict(te.named_modules())
        missing = [n for n in meta if n not in mods]
        if missing:
            raise RuntimeError(f"Wrong CLIP type for this file? Missing layers, e.g. {missing[:3]}")

        # Capture native INT8 weight templates BEFORE amafloat.load() overwrites weights.
        has_i8 = any(md.get("src") == "i8" for md in meta.values())
        int8_templates = {}
        if has_i8:
            for name, md in meta.items():
                if md.get("src") == "i8":
                    q = ama._int8_weight(mods[name])
                    if q is None:
                        raise RuntimeError(f"{name} did not load as an int8_tensorwise layer")
                    int8_templates[name] = q

        cm = ama.amafloat.load(te, path, device=comfy.model_management.get_torch_device(), offloaded=True,
                               state=False, host_streaming=ama._host_streaming(host_streaming), **ama._pin_args())

        if has_i8:
            # INT8 already runs at native hardware-kernel speed and AmaFloat's
            # _Int8Linear wrapper breaks Qwen3.5's direct weight reads / VBAR. Unpack
            # losslessly back to native INT8 modules; budget/streaming unused here.
            _unpack_int8_to_native(ama, cm, int8_templates, mods)
            logging.info("Nougan AmaFloat CLIP: unpacked %d INT8 layers to native ComfyUI INT8 (lossless, native VBAR/kernels)",
                         len(int8_templates))
            return (clip,)

        ama._detach_from_comfy_ops(cm)
        cm._comfy_running = True
        _bind_main_hook(cm)
        ama._install(clip.patcher, cm, budget_mb, reserve_mb)
        st = cm.stats()
        logging.info("Nougan AmaFloat CLIP: loaded %d BF16 layers (%.0f MiB compressed, host_streaming=%s, budget=%d MB)",
                     st["layers"], st["compressed_bytes"] / 2**20, st["host_streaming"], budget_mb)
        return (clip,)


NODE_CLASS_MAPPINGS = {
    "NouganAmaFloatCompressCLIP": NouganAmaFloatCompressCLIP,
    "NouganAmaFloatSaveCLIP": NouganAmaFloatSaveCLIP,
    "NouganAmaFloatLoadCLIP": NouganAmaFloatLoadCLIP,
}
NODE_DISPLAY_NAME_MAPPINGS = {
    "NouganAmaFloatCompressCLIP": "AmaFloat Compress CLIP (Nougan)",
    "NouganAmaFloatSaveCLIP": "AmaFloat Save CLIP (Nougan)",
    "NouganAmaFloatLoadCLIP": "AmaFloat Load CLIP (Nougan)",
}
