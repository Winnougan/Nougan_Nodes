"""Nougan RefMod: one Bake and one Apply for MiniMax H3 (video + image), Qwen 2.1, Ideogram 4.6,
Flux 3 and MAGI-2. The older nougan_refmod* modules are used as libraries and are not registered."""
from __future__ import annotations

import os
import re

import numpy as np
import torch
from PIL import Image, ImageOps

import folder_paths

H3_VIDEO, MAGI2 = "MiniMax H3 Video", "MAGI-2"
IMAGE_MODELS = {
    "Ideogram 4.6": "ideogram46",
    "Qwen 2.1": "qwen21",
    "Fibo 2": "fibo2",
    "Flux 3": "flux3",
    "MiniMax H3 Image": "minimaxh3image",
}
MODELS = [H3_VIDEO, "MiniMax H3 Image", "Qwen 2.1", "Ideogram 4.6", "Flux 3", MAGI2]

AUTO = "auto"
NONE = "(none)"
IMAGE_EXTS = (".png", ".jpg", ".jpeg", ".webp", ".bmp")
AUDIO_EXTS = (".wav", ".mp3", ".flac", ".ogg", ".m4a", ".mp4", ".opus")


# ── input helpers ────────────────────────────────────────────────────────────

def _inputs(*exts):
    """Files in ComfyUI/input and ComfyUI/input/nougan_refmod with the given extensions."""
    root, found = folder_paths.get_input_directory(), []
    for sub in ("", "nougan_refmod"):
        d = os.path.join(root, sub)
        if os.path.isdir(d):
            found.extend(f"{sub}/{f}" if sub else f for f in os.listdir(d) if f.lower().endswith(exts))
    return [NONE] + sorted(found, key=str.lower)


def _safe_common(root, path):
    try:
        return os.path.commonpath((root, path)) == root
    except ValueError:
        return False


def _input_path(rel):
    clean = (rel or "").strip()
    if clean.endswith(" [input]"):
        clean = clean[:-8]
    root = os.path.realpath(folder_paths.get_input_directory())
    path = os.path.realpath(os.path.join(root, clean))
    if not _safe_common(root, path) or not os.path.isfile(path):
        raise ValueError(f"File not found in ComfyUI/input: {rel!r}")
    return path


def _folder_path(folder):
    text = (folder or "").strip().strip('"')
    if not text:
        raise ValueError("Empty folder path.")
    root = os.path.realpath(folder_paths.get_input_directory())
    path = os.path.realpath(text if os.path.isabs(text) else os.path.join(root, text))
    if not _safe_common(root, path) and not os.path.isabs(text):
        raise ValueError(f"Folder {folder!r} must stay inside ComfyUI/input, or be a full absolute path.")
    if not os.path.isdir(path):
        raise ValueError(f"Folder does not exist: {folder!r}")
    return path


def _tensor_from_pil(img):
    arr = np.asarray(img, dtype=np.float32) / 255.0
    return torch.from_numpy(arr.copy())[None]


def _picked_images(image_list):
    out = []
    for rel in filter(None, (line.strip() for line in (image_list or "").splitlines())):
        with Image.open(_input_path(rel)) as im:
            img = ImageOps.exif_transpose(im).convert("RGB")
        out.append(_tensor_from_pil(img))
    return out


def _folder_images(folder, max_items):
    """Still images from a folder for non-video bakers. Returns (tensors, total_image_count)."""
    base = _folder_path(folder)
    files = sorted((fn for fn in os.listdir(base)
                    if fn.lower().endswith(IMAGE_EXTS) and not fn.startswith(".")),
                   key=str.casefold)
    tensors = []
    for fn in files[:max(1, int(max_items))]:
        with Image.open(os.path.join(base, fn)) as im:
            img = ImageOps.exif_transpose(im).convert("RGB")
            if max(img.size) > 2048:
                img.thumbnail((2048, 2048), Image.Resampling.LANCZOS)
            tensors.append(_tensor_from_pil(img))
    return tensors, len(files)


class _Frames:
    """Adapter so a list of same- or mixed-size [1,H,W,C] tensors works with both image/H3 bakers."""
    def __init__(self, frames):
        self.frames = list(frames)
        self.shape = (len(self.frames),)

    def __len__(self):
        return len(self.frames)

    def __getitem__(self, s):
        if isinstance(s, slice):
            return self.frames[s.start or 0]
        return self.frames[s]


def _load_audio_file(rel):
    from comfy_extras.nodes_audio import load
    wave, rate = load(_input_path(rel))
    return {"waveform": wave.unsqueeze(0), "sample_rate": rate}


# ── VAE selection ────────────────────────────────────────────────────────────

def _standard_vaes():
    try:
        return [n for n in folder_paths.get_filename_list("vae") if n and n != "pixel_space"]
    except Exception:
        return []


def _visual_vae_choices():
    names = [AUTO, *_standard_vaes()]
    from .nougan_magi2_refmod import magi2_vae_choices
    for name in magi2_vae_choices():
        if name not in names:
            names.append(name)
    return names


def _audio_vae_choices():
    return [AUTO, *_standard_vaes()]


def _norm_file(name):
    return os.path.splitext(os.path.basename(name))[0].lower().replace("-", "_").replace(".", "_")


def _vae_score(name, kind):
    """Positive score only on a plausible model-family match; never guess random VAEs."""
    s = _norm_file(name)
    if s.startswith("tae") or "taehv" in s or "lighttae" in s:
        return 0
    if kind == "audio":
        if "audio" not in s:
            return 0
        score = 10
        if "minimax" in s:
            score += 20
        if "h3" in s:
            score += 10
        if "fp32" in s:
            score += 2
        return score
    if "audio" in s:
        return 0
    if kind == "qwen21":
        if "qwen" not in s or "vae" not in s:
            return 0
        return 30 + (10 if "2_1" in s or "2p1" in s else 0) + (5 if "image" in s else 0)
    if kind == "ideogram46":
        return 45 if "ideogram" in s and "vae" in s else 40 if "flux2" in s or "flux_2" in s else 0
    if kind in ("fibo2", "flux3"):
        if "vae" not in s and "flux" not in s:
            return 0
        score = 0
        if "flux2" in s or "flux_2" in s:
            score = 40
        if "flux3" in s or "flux_3" in s:
            score = 45
        if "fibo" in s:
            score = max(score, 40)
        return score
    if kind in ("minimaxh3image", "h3_video"):
        if "minimax" not in s and "h3" not in s:
            return 0
        score = 20 + (15 if "minimax" in s else 0)
        if kind == "h3_video" and "video" in s:
            score += 10
        if kind == "minimaxh3image" and "image" in s:
            score += 10
        return score
    return 0


def _load_comfy_vae(name):
    import nodes
    return nodes.VAELoader().load_vae(name)[0]


def _resolve_vae(socket, name, kind, label):
    if socket is not None:
        return socket                         # connected socket always wins
    if name and name != AUTO:
        return _load_comfy_vae(name)          # explicit built-in pick
    candidates = [( _vae_score(n, kind), -len(n), n) for n in _standard_vaes()]
    candidates = [c for c in candidates if c[0] > 0]
    if not candidates:
        raise ValueError(
            f"{label} needs a video VAE to encode pictures. Connect `vae`, or pick one in `vae_name` "
            "(auto could not find a matching VAE filename in models/vae).")
    best = sorted(candidates, reverse=True)[0][2]
    return _load_comfy_vae(best)


def _resolve_audio_vae(socket, name):
    if socket is not None:
        return socket
    if name and name != AUTO:
        return _load_comfy_vae(name)
    candidates = [(_vae_score(n, "audio"), -len(n), n) for n in _standard_vaes()]
    candidates = [c for c in candidates if c[0] > 0]
    if not candidates:
        raise ValueError("Audio is being baked, but no audio VAE is available. Connect `audio_vae`, "
                         "or pick the MiniMax H3 audio VAE in `audio_vae_name`.")
    best = sorted(candidates, reverse=True)[0][2]
    return _load_comfy_vae(best)


def _stat_sig(path):
    try:
        st = os.stat(path)
        return f"{os.path.basename(path)}:{st.st_size}:{st.st_mtime_ns}"
    except OSError:
        return f"{path}:missing"


def _estimate_still_tokens(stills, ref_resolution):
    """Conservative estimate of H3 encode-mode visual tokens (12% headroom over the latent grid)."""
    total = 0
    for s in stills:
        h, w = int(s.shape[1]), int(s.shape[2])
        scale = min(1.0, float(ref_resolution) / max(1, min(h, w))) if ref_resolution else 1.0
        lh, lw = max(2, round(h * scale / 16)), max(2, round(w * scale / 16))
        total += (lh // 2) * (lw // 2)
    return int(total * 1.12)


# ── Ideogram 4.6 ─────────────────────────────────────────────────────────────
# Same 128-channel Flux 2 latents as Flux 3, attached as reference_latents on the positive only.
from . import nougan_refmods as _image


@_image.register
class Ideogram46(_image.Flux3):
    key = "ideogram46"
    label = "Ideogram 4.6"
    format = "nougan_ideogram46_refmod"
    meta_key = "nougan_ideogram46"
    subfolder = "ideogram46"
    accent = "#f472b6"

    def encode_frame(self, frame, vae, resolution):
        image = frame[:1][..., :3]
        h, w = image.shape[1:3]
        scale = resolution / (w * h) ** 0.5 if resolution > 0 else 1.0
        nw, nh = (max(32, round(x * scale / 32) * 32) for x in (w, h))     # multiples of 32
        if (nw, nh) != (w, h):
            image = _image.comfy.utils.common_upscale(image.movedim(-1, 1), nw, nh, "lanczos", "disabled").movedim(1, -1)
        lat = vae.encode(image)
        if lat.ndim != 4 or lat.shape[1] != self.latent_channels:
            raise ValueError(f"Expected a 128-channel latent, got {tuple(lat.shape)}. Use flux2-vae.")
        return {"lat": lat, "img": None, "size": (nw, nh)}

    def apply(self, c):
        pos = c.need_positive()
        lats = [r["lat"].to(c.device) for r in c.refs]
        _image._tokens_check(len(lats), self.max_refs, self.label)
        pos = _image._schedule(_image._attach(pos, lats), pos, c.ref_strength)
        return pos, (c.negative if c.negative is not None else pos), _image._empty_latent(lats, 128, c.device)


# ── node ─────────────────────────────────────────────────────────────────────

class NouganRefModStudio:
    CATEGORY = "Nougan/RefMod"
    FUNCTION = "bake"
    OUTPUT_NODE = True
    RETURN_TYPES = ("STRING", "STRING")
    RETURN_NAMES = ("saved_path", "info")
    DESCRIPTION = ("One Bake for MiniMax H3 (video and image), Qwen 2.1, Ideogram 4.6, Flux 3 and MAGI-2. "
                   "Audio is used by H3 Video only.")

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "model": (MODELS, {"default": H3_VIDEO, "tooltip": "Which model family this RefMod is for."}),
                "name": ("STRING", {"default": "my_character", "tooltip": "Saved file name."}),
                "vae_name": (_visual_vae_choices(), {
                    "default": AUTO,
                    "tooltip": "auto picks the model's VAE from models/vae (or models/magi2 for MAGI-2). "
                               "Pick a VAE here to choose manually, or connect `vae` to override this."}),
                "audio_vae_name": (_audio_vae_choices(), {
                    "default": AUTO,
                    "tooltip": "H3 audio VAE. auto finds it when audio is included; `audio_vae` socket overrides."}),
                "image_list": ("STRING", {"default": "", "tooltip": "Pictures dropped onto the node (managed by the panel)."}),
                "audio_file": (_inputs(*AUDIO_EXTS), {
                    "default": NONE,
                    "tooltip": "Optional built-in audio file. Used automatically when audio is used by the model. "
                               "A connected `audio` socket takes priority."}),
                "overwrite": ("BOOLEAN", {"default": False,
                                          "tooltip": "Off = an existing file with this name is kept (and baking is skipped)."}),
                "subfolder": ("STRING", {"default": "",
                                          "tooltip": "Optional subfolder. Empty = characters (H3), people (MAGI-2), or the model's folder."}),
                "folder": ("STRING", {"default": "",
                                      "tooltip": "Optional fallback folder of pictures/videos. Used ONLY when images socket and "
                                                 "dropped pictures are empty (priority: images socket > dropped > folder)."}),
                "image_resolution": ("INT", {"default": 1024, "min": 256, "max": 2048, "step": 64,
                                              "tooltip": "Target resolution. Image models: ~resolution² px. "
                                                         "H3 video: short edge. MAGI-2 compressed: longest side."}),
                "max_visual_tokens": ("INT", {"default": 16384, "min": 0, "max": 2147483647, "step": 512,
                                               "tooltip": "H3 video only. Maximum visual tokens (0 = no cap)."}),
                "visual_budget": (["error", "truncate"], {
                    "default": "truncate",
                    "tooltip": "H3 video only: truncate = resample to fit max_visual_tokens (never throws the bake away); "
                               "error = stop if over budget."}),
                "magi2_compress": ("BOOLEAN", {"default": False,
                                                "tooltip": "MAGI-2 only. On = shrink pictures to image_resolution before VAE encoding "
                                                           "(fewer tokens, faster clips). Text encoder still sees full pictures."}),
            },
            "optional": {
                "images": ("IMAGE", {"tooltip": "Optional reference images. When connected, this is the still source and "
                                                "dropped pictures / folder are ignored (priority: socket > dropped > folder)."}),
                "video_frames": ("IMAGE", {"tooltip": "H3 Video only. Optional video frame batch [T,H,W,C]."}),
                "vae": ("VAE", {"tooltip": "Optional VAE override. If connected, vae_name is not loaded."}),
                "audio": ("AUDIO", {"tooltip": "Optional H3 voice/music audio. Used automatically when connected."}),
                "audio_vae": ("VAE", {"tooltip": "Optional H3 audio VAE override."}),
                # Appended LAST so earlier widgets keep their saved positions.
                "folder_max_items": ("INT", {"default": 8, "min": 1, "max": 256,
                    "tooltip": "Max media files read from `folder` (H3 video). 8 stills at 1024 fit the default 16,384 token budget; "
                               "raising this into dozens of 1024px images costs more tokens than the budget holds."}),
            },
        }

    @classmethod
    def VALIDATE_INPUTS(cls, **kwargs):
        # Saved dropdown values that disappeared from disk must not block a connected socket override.
        return True

    @classmethod
    def IS_CHANGED(cls, folder="", image_list="", audio_file=NONE, **_):
        parts = []
        for line in (image_list or "").splitlines():
            line = line.strip()
            if line:
                try:
                    parts.append(_stat_sig(_input_path(line)))
                except ValueError:
                    parts.append(f"{line}:missing")
        for rel in (audio_file,):
            if rel and rel != NONE:
                try:
                    parts.append(_stat_sig(_input_path(rel)))
                except ValueError:
                    parts.append(f"{rel}:missing")
        if folder and folder.strip():
            try:
                base = _folder_path(folder)
                fns = sorted(os.listdir(base))[:256]
                parts.extend(_stat_sig(os.path.join(base, fn)) for fn in fns
                             if os.path.isfile(os.path.join(base, fn)))
            except ValueError as exc:
                parts.append(str(exc))
        return "|".join(parts)

    def bake(self, model, name, vae_name=AUTO, image_list="", audio_vae_name=AUTO, audio_file=NONE,
             overwrite=False, subfolder="", folder="", image_resolution=1024,
             max_visual_tokens=16384, visual_budget="truncate", magi2_compress=False,
             images=None, video_frames=None, vae=None, audio=None, audio_vae=None,
             folder_max_items=8, **_old):
        model = model or H3_VIDEO
        name = (name or "").strip()
        subfolder = (subfolder or "").strip()
        folder = (folder or "").strip()
        notes = []

        # One still source at a time, matching socket > built-in override used by VAE/audio/card:
        # images socket -> dropped pictures (image_list) -> folder. Lower-priority sources are never read.
        folder_used = ""
        if images is not None:
            stills = [images[i:i + 1] for i in range(images.shape[0])]
            still_source = f"{len(stills)} from `images` socket"
            ignored = []
            if (image_list or "").strip():
                ignored.append("dropped pictures")
            if folder:
                ignored.append(f"folder '{folder}'")
            if ignored:
                notes.append(f"using images socket only; ignored {', '.join(ignored)} (priority: socket > dropped > folder)")
        elif (image_list or "").strip():
            stills = _picked_images(image_list)
            still_source = f"{len(stills)} dropped pictures"
            if folder:
                notes.append(f"using {len(stills)} dropped pictures; ignored folder '{folder}' (priority: socket > dropped > folder)")
        else:
            stills, still_source = [], "none"
            if folder and model == H3_VIDEO:
                folder_used = folder
                still_source = f"folder '{folder}' (up to {int(folder_max_items)} files)"
            elif folder and model not in (H3_VIDEO,):
                if model in IMAGE_MODELS:
                    from .nougan_refmods import HANDLERS
                    max_items = HANDLERS[IMAGE_MODELS[model]].max_refs
                else:
                    max_items = 50
                stills, total = _folder_images(folder, max_items)
                still_source = f"{len(stills)} from folder '{folder}'"
                if total > len(stills):
                    notes.append(f"folder has {total} images; using the first {len(stills)} for {model}")

        if model != H3_VIDEO and (audio is not None or (audio_file and audio_file != NONE)):
            notes.append(f"audio is only used by {H3_VIDEO} (ignored here)")
        if model != H3_VIDEO and video_frames is not None:
            notes.append(f"video_frames is only used by {H3_VIDEO} (ignored here)")

        if model == MAGI2:
            from . import nougan_magi2_refmod as m2
            # Let m2.bake handle overwrite short-circuit before any VAE/pack check if HmAI is present;
            # parse VAE lazily inside it. card_meta is stored as harmless extra safetensors metadata.
            saved, details = m2.bake(
                name, stills, vae_socket=vae, vae_name=vae_name, compress=bool(magi2_compress),
                size=int(image_resolution), subfolder=subfolder, overwrite=bool(overwrite),
                description="")
            return self._done(saved, details.split("\n") + notes)

        if model in IMAGE_MODELS:
            from .nougan_refmods import NouganUnifiedRefModBake, HANDLERS, _save_path
            key = IMAGE_MODELS[model]
            h = HANDLERS[key]
            path = _save_path(name, subfolder or h.subfolder)
            if os.path.exists(path) and not overwrite:
                return self._done(path, [f"{os.path.basename(path)} already exists, skipped. "
                                         "Turn on overwrite or pick another name.", *notes])
            if not stills:
                raise ValueError(f"{model} needs at least one picture: connect `images`, drop pictures on the node, "
                                 "or enter an image `folder`.")
            if len(stills) > h.max_refs:
                raise ValueError(f"{len(stills)} pictures; {h.label} supports at most {h.max_refs} per RefMod.")
            resolved = _resolve_vae(vae, vae_name, key, model)
            r = NouganUnifiedRefModBake().bake(
                key, _Frames(stills), name, int(image_resolution), subfolder, bool(overwrite), vae=resolved)
            saved = r["result"][0]
            return self._done(saved, [*r["ui"]["text"], *notes], extra_ui=r.get("ui"))

        # ── MiniMax H3 Video ──
        from .nougan_refmod import NouganRefModBake, _upstream
        up = _upstream()
        sub = subfolder or "characters"
        clean = up.nodes._sanitize_name(name)
        base = up.common.mod_output_path(clean, sub)
        if os.path.isfile(base + ".safetensors") and not overwrite:
            return self._done(base + ".safetensors", [
                f"{clean} already exists, kept as is. Turn on overwrite or pick another name.", *notes])

        voice = audio
        if voice is None and audio_file and audio_file != NONE:
            voice = _load_audio_file(audio_file)
        has_visual = bool(stills) or video_frames is not None or bool(folder_used)
        if not has_visual and voice is None:
            return self._done("", ["MiniMax H3 Video: no pictures, video_frames, folder or audio provided - "
                                   "skipped (nothing saved). Delete or bypass this node if it is unused."])

        src_parts = [f"stills: {still_source}"]
        if video_frames is not None:
            src_parts.append(f"+ video_frames ({int(video_frames.shape[0])} frames)")
        src_msg = f"active visual source: {', '.join(src_parts)}"
        print(f"[Nougan RefMod Studio] {src_msg}")
        notes.append(src_msg)

        # Budget check BEFORE any VAE load/encode. truncate pre-selects the fitting subset;
        # error fails immediately (0.1s) instead of after encoding every still on the GPU.
        budget = int(max_visual_tokens)
        if stills and video_frames is None and budget > 0:
            est = _estimate_still_tokens(stills, int(image_resolution))
            if est > budget and visual_budget == "error":
                raise ValueError(
                    f"MiniMax H3 Video: {len(stills)} stills at resolution {int(image_resolution)} need ~{est:,} visual "
                    f"tokens, over max_visual_tokens ({budget:,}). Checked BEFORE encoding. Lower image_resolution "
                    "(e.g. 512), raise max_visual_tokens, or switch visual_budget to truncate. Nothing was encoded or saved.")
            if est > budget and visual_budget == "truncate":
                keep = max(1, int(budget // max(1.0, est / len(stills))))
                if keep < len(stills):
                    idx = sorted(set(torch.linspace(0, len(stills) - 1, keep).round().long().tolist()))
                    old_count = len(stills)
                    stills = [stills[i] for i in idx]
                    msg = (f"pre-budget: {old_count} stills (~{est:,} est. tokens) > {budget:,} budget -> "
                           f"encoding only {len(stills)} evenly spaced stills instead of encoding all {old_count} first")
                    print(f"[Nougan RefMod Studio] {msg}")
                    notes.append(msg)

        video_vae = _resolve_vae(vae, vae_name, "h3_video", H3_VIDEO) if has_visual else None
        resolved_audio_vae = _resolve_audio_vae(audio_vae, audio_vae_name) if voice is not None else None

        r = NouganRefModBake().bake(
            clean, video_vae,
            images=_Frames(stills) if stills else None,
            video_frames=video_frames, folder=folder_used, audio=voice, audio_vae=resolved_audio_vae,
            ref_resolution=int(image_resolution), max_visual_tokens=budget,
            visual_budget=visual_budget, folder_max_items=int(folder_max_items),
            subfolder=sub, overwrite=bool(overwrite))
        result = r["result"]
        info = "\n".join([str(result[2]), *notes])
        ui = dict(r.get("ui", {}))
        ui["studio_info"] = [info]
        ui["text"] = [info]
        return {"ui": ui, "result": (str(result[1]), info)}

    @staticmethod
    def _done(path, lines, extra_ui=None):
        info = "\n".join(str(x) for x in lines if x is not None and str(x) != "")
        print(f"[Nougan RefMod Studio] {info}")
        ui = dict(extra_ui or {})
        ui["studio_info"] = [info]
        ui["text"] = [info]
        return {"ui": ui, "result": (str(path), info)}


# ── universal Apply ──────────────────────────────────────────────────────────
APPLY_SLOTS = 4


def _refmod_library():
    """{"<model> | <file>": (family, file)} across all three kinds of RefMod."""
    from . import nougan_refmod as video, nougan_refmods as image, nougan_magi2_refmod as magi
    out, images = {}, {}
    strip = lambda n: n[:-12] if n.endswith(".safetensors") else n
    try:
        images = {rel: h for rel, _path, h, _meta in image._scan()}
    except Exception as e:
        print(f"[Nougan RefMod] image library: {e}")
    taken = {strip(r) for r in images}
    for rel in video._mod_names():
        if rel != NONE and strip(rel) not in taken:
            out[f"H3 Video | {rel}"] = ("video", rel)
    for rel, h in images.items():
        out[f"{h.label} | {rel}"] = ("image", rel)
    try:
        for rel in magi.find():
            out[f"MAGI-2 | {rel}"] = ("magi", rel)
    except Exception as e:
        print(f"[Nougan RefMod] MAGI-2 library: {e}")
    return out


class NouganRefModApplyUniversal:
    CATEGORY = "Nougan/RefMod"
    FUNCTION = "apply"
    RETURN_TYPES = ("CONDITIONING", "CONDITIONING", "LATENT", "STRING", "HMAI_MAGI2_REFS", "STRING")
    RETURN_NAMES = ("positive", "negative", "latent", "prompt", "magi2_references", "info")
    DESCRIPTION = ("One Apply for every RefMod; the model is read from the file. "
                   "H3 Video / Flux 3 / Ideogram 4.6: connect positive. Qwen 2.1 / H3 Image: connect clip and type "
                   "the prompt. MAGI-2: use the magi2_references and prompt outputs. Press R to refresh the list.")

    @classmethod
    def INPUT_TYPES(cls):
        names, required = [NONE, *_refmod_library()], {}
        for i in range(1, APPLY_SLOTS + 1):
            required[f"refmod_{i}"] = (names,)
            required[f"strength_{i}"] = ("FLOAT", {"default": 1.0, "min": 0.0, "max": 1.0, "step": 0.01,
                "tooltip": "H3 Video and MAGI-2: this character's strength. Image models: 0 = off, else on."})
        fl = lambda d, tip: ("FLOAT", {"default": d, "min": 0.0, "max": 1.0, "step": 0.01, "tooltip": tip})
        required["strength"] = fl(1.0, "Image models and MAGI-2: overall strength.")
        required["h3_retention"] = fl(0.85, "H3 Video only.")
        required["h3_face"] = fl(1.0, "H3 Video only.")
        required["h3_voice"] = fl(1.0, "H3 Video only.")
        return {"required": required, "optional": {
            "positive": ("CONDITIONING",), "negative": ("CONDITIONING",),
            "latent": ("LATENT", {"tooltip": "H3 Video: passed straight through."}),
            "clip": ("CLIP",),
            "prompt": ("STRING", {"multiline": True, "default": ""}),
            "negative_prompt": ("STRING", {"multiline": True, "default": ""}),
            "magi2_references": ("HMAI_MAGI2_REFS",),
        }}

    @classmethod
    def VALIDATE_INPUTS(cls, **kwargs):
        return True

    @classmethod
    def IS_CHANGED(cls, **kwargs):
        return float("nan") if any(str(v).startswith("H3 Video |") for v in kwargs.values()) else \
            "|".join(str(os.path.getmtime(p)) for p in cls._files(kwargs) if os.path.isfile(p))

    @staticmethod
    def _files(kwargs):
        from . import nougan_refmods as image, nougan_magi2_refmod as magi
        lib, found = _refmod_library(), []
        for i in range(1, APPLY_SLOTS + 1):
            family, rel = lib.get(kwargs.get(f"refmod_{i}"), (None, None))
            if family == "image":
                found.append(str(image._resolve(rel)))
            elif family == "magi":
                found.append(str(magi.find().get(rel, "")))
        return found

    def apply(self, strength=1.0, h3_retention=0.85, h3_face=1.0, h3_voice=1.0, positive=None, negative=None,
              latent=None, clip=None, prompt="", negative_prompt="", magi2_references=None, **slots):
        lib, picked = _refmod_library(), []
        for i in range(1, APPLY_SLOTS + 1):
            choice, s = slots.get(f"refmod_{i}", NONE), float(slots.get(f"strength_{i}", 1.0))
            if not choice or choice == NONE or s <= 0:
                continue
            if choice not in lib:
                raise ValueError(f"RefMod not found: {choice}. Press R to refresh.")
            picked.append((*lib[choice], s))
        families = {p[0] for p in picked}
        if len(families) > 1:
            raise ValueError("Those RefMods are for different models. Pick RefMods from one model.")
        if not picked:
            return (positive, negative, latent, prompt, magi2_references, "no RefMods selected")
        family = families.pop()

        if family == "video":
            from .nougan_refmod import NouganRefModApply, NONE as EMPTY
            if positive is None:
                raise ValueError("H3 Video: connect `positive` from the MiniMax H3 node.")
            kw = {}
            for i in range(1, APPLY_SLOTS + 1):
                rel, s = picked[i - 1][1:] if i <= len(picked) else (EMPTY, 1.0)
                kw.update({f"mod_{i}": rel, f"strength_{i}": s, f"visual_strength_{i}": h3_face,
                           f"audio_strength_{i}": h3_voice, f"copies_{i}": 1, f"components_{i}": "All"})
            r = NouganRefModApply().apply(positive, retention=h3_retention, **kw)
            cond, hint, info = (r["result"] if isinstance(r, dict) else r)[:3]
            return (cond, negative, latent, hint, None, info)

        if family == "magi":
            from . import nougan_magi2_refmod as magi
            files = magi.find()
            mods = [(magi.load(files[rel]), s) for _f, rel, s in picked]
            r = magi.NouganMagi2RefModApply().apply(mods, strength, magi2_references, prompt)
            refs, text, out_prompt = r["result"]
            return (positive, negative, latent, out_prompt, refs, text)

        from . import nougan_refmods as image
        import comfy.model_management
        handler, refs = None, []
        for _f, rel, _s in picked:
            h, got = image.load_refmod(rel)
            if handler is not None and h.key != handler.key:
                raise ValueError(f"Mixed models: {handler.label} and {h.label}. Pick one model.")
            handler = h
            refs.extend(got)
        ctx = image.Ctx(handler=handler, refs=refs, clip=clip, prompt=prompt, negative_prompt=negative_prompt,
                        positive=positive, negative=negative, extra_image=None, vae=None,
                        extra_image_resolution=1024, ref_strength=float(strength), ref_on_negative=True,
                        device=comfy.model_management.intermediate_device())
        r = handler.apply(ctx)
        pos, neg, lat = (r["result"] if isinstance(r, dict) else r)[:3]
        return (pos, neg, lat, prompt, None, f"{handler.label}: {len(refs)} reference(s) from {len(picked)} RefMod(s)")
