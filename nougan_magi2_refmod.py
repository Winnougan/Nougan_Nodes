"""MAGI-2 RefMod files, Loader and Apply for the Nougan suite.

File format is compatible with HearmemanAI's MAGI-2-RefMods (`magi2-refmod-1`), so files baked
here also load in HmAI's MAGI-2 RefMod loader, and files baked there load here.

Format/container and prompt-tag helpers adapted from MAGI-2-RefMods by HearmemanAI:
MIT License, Copyright (c) 2026 HearmemanAI. Permission is hereby granted, free of charge, to
any person obtaining a copy of this software and associated documentation files (the "Software"),
to deal in the Software without restriction, including without limitation the rights to use, copy,
modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit
persons to whom the Software is furnished to do so, subject to the following conditions: the above
copyright notice and this permission notice shall be included in all copies or substantial
portions of the Software. THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS
OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A
PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE
LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR
OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS
IN THE SOFTWARE.
"""
from __future__ import annotations

import hashlib
import importlib
import io
import json
import os
import re
import sys
from dataclasses import dataclass, field, replace
from pathlib import Path

import numpy as np
import torch
from PIL import Image

FORMAT = "magi2-refmod-1"
MAX_PICTURE = 2048          # longest side kept for the text encoder's pictures
NONE = "(none)"
AUTO = "auto"
DEFAULT_VAE = "Wan2.2_VAE.pth"


@dataclass(frozen=True)
class RefMod:
    name: str
    images: tuple              # [H, W, 3] uint8 each
    latents: tuple             # [48, 1, h, w] each (Wan 2.2 VAE)
    size: int = 0              # longest side given to the VAE; 0 = full
    description: str = ""
    path: str = field(default="", compare=False)

    @property
    def tokens(self):
        return sum(int(z.shape[1]) * int(z.shape[2]) * int(z.shape[3]) for z in self.latents)

    @property
    def key(self):
        digest = hashlib.sha256()
        for image in self.images:
            digest.update(image.tobytes())
        return digest.hexdigest()


# ── format helpers (pure, testable without ComfyUI) ──────────────────────────

def shrink(frames, size):
    """[1, H, W, 3] uint8 with longest side <= size on a 16 px grid. size 0 = unchanged."""
    h, w = frames.shape[1:3]
    if not size or max(h, w) <= size:
        return frames
    k = size / max(h, w)
    fit = [max(16, round(x * k / 16) * 16) for x in (w, h)]
    return np.asarray(Image.fromarray(frames[0]).resize(fit, Image.Resampling.LANCZOS)).copy()[None]


def weaken(latent, strength):
    """Blend a latent with a blurred copy. 1 = untouched, 0 = blur."""
    if strength >= 1:
        return latent
    z = latent.float()
    size = z.shape[1:]
    blur = torch.nn.functional.adaptive_avg_pool3d(
        z[None], (1, max(1, size[1] // 8), max(1, size[2] // 8)))
    blur = torch.nn.functional.interpolate(blur, size=size, mode="trilinear", align_corners=False)[0]
    return (strength * z + (1 - strength) * blur).to(latent.dtype)


def to_uint8(batch):
    """ComfyUI IMAGE [N, H, W, C] -> list of [H, W, 3] uint8, longest side <= MAX_PICTURE."""
    out = []
    for image in batch:
        a = (image[..., :3].detach().cpu().float().clamp(0, 1) * 255).round().to(torch.uint8).numpy()
        out.append(_limit(Image.fromarray(a)))
    return out


def _limit(image):
    if max(image.size) > MAX_PICTURE:
        image = image.copy()
        image.thumbnail((MAX_PICTURE, MAX_PICTURE), Image.Resampling.LANCZOS)
    return np.asarray(image.convert("RGB")).copy()


def clean_name(name):
    name = re.sub(r"[^\w\- ]+", "_", str(name or "")).strip(" _")
    if not name:
        raise ValueError("Give the RefMod a name.")
    return name[:80]


def output_path(root, name, subfolder=""):
    parts = [clean_name(p) for p in re.split(r"[\\/]+", subfolder or "") if p.strip(" ._")]
    root = Path(root).resolve()
    path = root.joinpath(*parts, clean_name(name) + ".safetensors").resolve()
    if os.path.commonpath((str(root), str(path))) != str(root):
        raise ValueError("RefMod path leaves the magi2_refmods folder.")
    return path


def save(mod, path, extra_metadata=None):
    from safetensors.torch import save_file

    tensors = {}
    for i, (image, latent) in enumerate(zip(mod.images, mod.latents)):
        png = io.BytesIO()
        Image.fromarray(image).save(png, "PNG")
        tensors[f"image.{i}"] = torch.frombuffer(bytearray(png.getvalue()), dtype=torch.uint8)
        tensors[f"latent.{i}"] = latent.detach().cpu().float().contiguous().clone()
    meta = {"format": FORMAT, "name": mod.name, "count": str(len(mod.images)),
            "size": str(mod.size), "description": mod.description or ""}
    if extra_metadata:
        meta.update({k: str(v) for k, v in extra_metadata.items()})
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    part = path.with_name(path.name + f".{os.getpid()}.part")
    try:
        save_file(tensors, str(part), metadata=meta)
        os.replace(part, path)
    finally:
        if part.exists():
            try:
                part.unlink()
            except OSError:
                pass
    return replace(mod, path=str(path))


def load(path):
    from safetensors import safe_open

    with safe_open(str(path), "pt") as f:
        meta = f.metadata() or {}
        if meta.get("format") != FORMAT:
            raise ValueError(f"{Path(path).name} is not a MAGI-2 RefMod. MiniMax H3 and image RefMods use "
                             "different VAE latents: bake this character with model = MAGI-2.")
        count = int(meta["count"])
        images = []
        for i in range(count):
            with Image.open(io.BytesIO(f.get_tensor(f"image.{i}").numpy().tobytes())) as im:
                images.append(np.asarray(im.convert("RGB")).copy())
        latents = tuple(f.get_tensor(f"latent.{i}") for i in range(count))
    return RefMod(meta.get("name", Path(path).stem), tuple(images), latents,
                  int(meta.get("size", "0") or 0), meta.get("description", ""), str(path))


def is_refmod(path):
    try:
        with open(path, "rb") as f:
            raw = f.read(8)
            if len(raw) != 8:
                return False
            n = int.from_bytes(raw, "little")
            if not 2 <= n < 1 << 20:
                return False
            return json.loads(f.read(n)).get("__metadata__", {}).get("format") == FORMAT
    except (OSError, ValueError, AttributeError):
        return False


def _roots():
    import folder_paths
    roots = []
    try:
        roots.extend(Path(p) for p in folder_paths.get_folder_paths("magi2_refmods"))
    except Exception:
        pass
    roots.append(Path(folder_paths.models_dir) / "magi2_refmods")
    out, seen = [], set()
    for r in roots:
        key = str(r).lower()
        if key not in seen:
            seen.add(key)
            out.append(r)
    return out


def find(roots=None):
    """{"people/zara": Path} for every MAGI-2 RefMod in the magi2_refmods folders."""
    found = {}
    for root in (roots if roots is not None else _roots()):
        root = Path(root)
        if root.is_dir():
            for p in sorted(root.rglob("*.safetensors")):
                if is_refmod(p):
                    found.setdefault(p.relative_to(root).with_suffix("").as_posix(), p)
    return dict(sorted(found.items(), key=lambda kv: kv[0].lower()))


def names(refmods):
    lines = []
    for m, _ in refmods:
        count = len(m.images)
        line = f"<{m.name}>: {count} picture{'s' if count != 1 else ''}."
        if m.description and m.description.strip():
            line += f" {' '.join(m.description.split())}"
        lines.append(line)
    return "\n".join(lines)


def fill_names(prompt, refmods, first=1):
    """"<zara>" -> "figure_1 and figure_2". Returns (prompt, unmentioned RefMod names)."""
    prompt = prompt or ""
    missing = []
    for mod, _ in refmods:
        figures = [f"figure_{first + i}" for i in range(len(mod.images))]
        first += len(figures)
        text = " and ".join(filter(None, [", ".join(figures[:-1]), figures[-1]]))
        prompt, hits = re.subn(rf"<\s*{re.escape(mod.name)}\s*>", text, prompt, flags=re.IGNORECASE)
        if not hits:
            missing.append(mod.name)
    return prompt, missing


def unknown_names(prompt):
    return [m.group(0) for m in re.finditer(r"<[^<>\n]{1,64}>", prompt or "")]


def labels(refmods, first=1):
    lines = []
    for mod, _ in refmods:
        figs = [f"figure_{first + i}" for i in range(len(mod.images))]
        first += len(figs)
        lines.append(f"{mod.name} = {', '.join(figs)}")
    return "\n".join(lines)


# ── HmAI Magi2-ComfyUI-HmAI bridge (looked up at run time, never at import) ──

def _hm():
    import nodes as comfy_nodes
    cls = comfy_nodes.NODE_CLASS_MAPPINGS.get("HmAIMagi2References")
    if cls is None:
        raise RuntimeError(
            "MAGI-2 RefMods need Magi2-ComfyUI-HmAI installed for the MAGI-2 model and reference types: "
            "https://github.com/Hearmeman24/Magi2-ComfyUI-HmAI")
    mod_name = cls.__module__
    base = mod_name.rpartition(".")[0]

    def sub(path):
        return importlib.import_module(f"{base}.{path}" if base else path)

    hnodes = sys.modules.get(mod_name) or importlib.import_module(mod_name)
    return hnodes, sub("backend.media"), sub("backend.vae2_2"), sub("backend.references")


def magi2_vae_choices():
    """Wan2.2 .pth VAE names from HmAI's models/magi2 folder (empty if HmAI is not installed)."""
    try:
        import nodes as comfy_nodes
        cls = comfy_nodes.NODE_CLASS_MAPPINGS.get("HmAIMagi2References")
        if cls is None:
            return []
        mod = sys.modules.get(cls.__module__)
        return list(mod._choices("vae")[0] or [])
    except Exception:
        return []


def _comfy_vae(name):
    import nodes as comfy_nodes
    return comfy_nodes.VAELoader().load_vae(name)[0]


def _magi2_standard_vae(vae_name):
    """Load a VAE from models/vae into a Comfy VAE socket (for .safetensors VAE files)."""
    import folder_paths
    full = folder_paths.get_full_path("vae", vae_name)
    if not full or not os.path.isfile(full):
        raise FileNotFoundError(f"VAE {vae_name!r} was not found in models/vae.")
    return _comfy_vae(vae_name)


def _vae_from_socket(vae_socket, rgb_u8):
    """Encode prepared [H, W, 3] uint8 with a connected Comfy VAE -> [48, 1, h, w]."""
    rgb = torch.from_numpy(np.asarray(rgb_u8, dtype=np.float32) / 255.0).unsqueeze(0)
    lat = vae_socket.encode(rgb)
    z = lat.detach().cpu().float()
    if z.ndim == 5 and z.shape[0] == 1 and z.shape[2] == 1:
        z = z[0]                                   # [1,48,1,h,w] -> [48,1,h,w]
    elif z.ndim == 4 and z.shape[0] == 1 and z.shape[1] == 48:
        z = z[0].unsqueeze(1)                      # [1,48,h,w] -> [48,1,h,w]
    elif z.ndim == 3 and z.shape[0] == 48:
        z = z.unsqueeze(1)                         # [48,h,w] -> [48,1,h,w]
    if z.ndim != 4 or z.shape[0] != 48 or z.shape[1] != 1 or min(z.shape[2:]) < 1:
        raise ValueError(f"MAGI-2 needs a Wan 2.2 VAE producing [48, 1, h, w] latents; the VAE produced {tuple(z.shape)}.")
    return z


def bake(name, stills, vae_socket=None, vae_name=AUTO, compress=False, size=512,
         subfolder="", overwrite=False, description="", card_meta=None):
    """Bake a MAGI-2 RefMod from [1,H,W,C] tensors. Returns (saved_path_str, details_str)."""
    import folder_paths
    hnodes, media, vae2, refs = _hm()
    sub = (subfolder or "").strip() or "people"
    path = output_path(_roots()[0], clean_name(name), sub)
    if path.exists() and not overwrite:
        existing = load(path)
        return str(path), f"{existing.name} already exists, kept as is. Turn on overwrite or rename.\n{path}"

    images = []
    for s in stills:
        images.extend(to_uint8(s))
    max_images = int(getattr(refs, "MAX_REFERENCE_IMAGES", 50))
    if not images:
        raise ValueError("MAGI-2 RefMod needs at least one picture: connect `images`, drop pictures on the node, "
                         "or enter an image `folder`.")
    if len(images) > max_images:
        raise ValueError(f"{len(images)} pictures; MAGI-2 supports at most {max_images} reference images per RefMod.")

    size = int(size) if compress else 0
    latents = []
    with torch.inference_mode():
        if vae_socket is not None:
            for image in images:
                prepared = shrink(refs.prepare_reference_image(image), size)[0]
                latents.append(_vae_from_socket(vae_socket, prepared))
        else:
            # Decide the VAE source BEFORE encoding so an explicit bad pick gives a clear error.
            pth_path, socket_vae = None, None
            choices = magi2_vae_choices()
            if vae_name and vae_name != AUTO:
                if vae_name in choices:
                    pth_path = hnodes._path("vae", vae_name)
                else:
                    full = folder_paths.get_full_path("vae", vae_name)
                    if not full or not os.path.isfile(full):
                        raise FileNotFoundError(
                            f"MAGI-2 VAE {vae_name!r} was not found in models/magi2 or models/vae. "
                            "Pick Wan2.2_VAE.pth, leave vae_name on auto, or connect a VAE socket.")
                    if str(full).lower().endswith(".pth"):
                        pth_path = full
                    else:
                        socket_vae = _magi2_standard_vae(vae_name)
            else:
                # auto: HmAI's preferred Wan2.2 .pth first, then a wan2.2 VAE in models/vae.
                try:
                    ordered = list(hnodes._choices("vae")[0])
                    chosen = next((c for c in ordered if c == DEFAULT_VAE), ordered[0] if ordered else None)
                    if chosen:
                        pth_path = hnodes._path("vae", chosen)
                except Exception:
                    pth_path = None
                if pth_path is None:
                    try:
                        cand = sorted(
                            n for n in folder_paths.get_filename_list("vae")
                            if "wan" in n.lower() and "2" in n and "vae" in n.lower() and n != "pixel_space")
                        if cand:
                            socket_vae = _magi2_standard_vae(cand[0])
                    except Exception:
                        socket_vae = None
            if pth_path is None and socket_vae is None:
                raise ValueError(
                    "MAGI-2 needs its Wan 2.2 VAE: connect a VAE socket, pick Wan2.2_VAE.pth in vae_name, "
                    f"or put {DEFAULT_VAE} in models/magi2.")

            if pth_path is not None:
                device, interrupt = hnodes._prepare(4)
                try:
                    encoder = vae2.load_encoder(str(pth_path), device)
                except Exception as exc:
                    raise ValueError(f"Could not load Wan 2.2 VAE from {pth_path}: {exc}") from exc
                try:
                    for image in images:
                        interrupt()
                        prepared = shrink(refs.prepare_reference_image(image), size)
                        frames = media._vae_frames_input(prepared)
                        latents.append(encoder(frames[:, :, 0].to(device))[0].cpu().clone())
                finally:
                    del encoder
            else:
                for image in images:
                    prepared = shrink(refs.prepare_reference_image(image), size)[0]
                    latents.append(_vae_from_socket(socket_vae, prepared))

    mod = RefMod(clean_name(name), tuple(images), tuple(latents), size, description or "")
    mod = save(mod, path, extra_metadata=card_meta)
    mode = f"compressed to {size} px" if size else "full"
    details = (f"{mod.name}: {len(images)} picture(s), {mod.tokens} tokens ({mode})\n{mod.path}\n"
               f"Use it with Nougan Magi-2 RefMod Loader -> Apply, or HmAI's MAGI-2 RefMod nodes.")
    print(f"[Nougan MAGI-2 RefMod] {details}")
    return str(path), details


# ── Nodes ────────────────────────────────────────────────────────────────────

SLOTS = 4
STRENGTH_TIP = ("1 = the pictures as they are. Lower values blur them so likeness fades; 0 leaves the character out. "
                "Uses VAE latents only, so changing strength keeps the seed/noise behaviour.")


class NouganMagi2RefModLoader:
    CATEGORY = "Nougan/RefMod"
    FUNCTION = "load"
    RETURN_TYPES = ("HMAI_MAGI2_REFMODS", "STRING")
    RETURN_NAMES = ("refmods", "names")
    DESCRIPTION = ("Load up to 4 MAGI-2 RefMods (or leave any slot on (none)). Reads models/magi2_refmods. "
                   "Works with HmAI-baked files too. Wire `refmods` into Nougan Magi-2 RefMod Apply.")

    @classmethod
    def INPUT_TYPES(cls):
        opts = [NONE, *find().keys()]
        required = {}
        for i in range(1, SLOTS + 1):
            required[f"refmod_{i}"] = (opts, {"default": NONE, "tooltip": "RefMod folder/name. Press R to refresh."})
            required[f"strength_{i}"] = ("FLOAT", {"default": 1.0, "min": 0.0, "max": 1.0, "step": 0.01,
                                                    "tooltip": STRENGTH_TIP})
        return {"required": required, "optional": {
            "refmods": ("HMAI_MAGI2_REFMODS", {"tooltip": "Optional: another loader's RefMods to put first."}),
        }}

    @classmethod
    def VALIDATE_INPUTS(cls, **kwargs):
        return True

    @classmethod
    def IS_CHANGED(cls, **kwargs):
        files = find()
        parts = []
        for k, v in kwargs.items():
            if k.startswith("refmod_") and v in files:
                try:
                    parts.append(f"{v}:{files[v].stat().st_mtime_ns}")
                except OSError:
                    parts.append(f"{v}:missing")
        return "|".join(parts)

    def load(self, refmods=None, **kwargs):
        files, out = find(), list(refmods or [])
        for i in range(1, SLOTS + 1):
            name = kwargs.get(f"refmod_{i}", NONE)
            strength = float(kwargs.get(f"strength_{i}", 1.0))
            if not name or name == NONE or strength <= 0:
                continue
            if name not in files:
                raise FileNotFoundError(f"MAGI-2 RefMod {name!r} was not found in models/magi2_refmods. "
                                        "Press R or check the folder.")
            out.append((load(files[name]), max(0.0, min(1.0, strength))))
        return out, names(out)


class NouganMagi2RefModApply:
    CATEGORY = "Nougan/RefMod"
    FUNCTION = "apply"
    RETURN_TYPES = ("HMAI_MAGI2_REFS", "STRING", "STRING")
    RETURN_NAMES = ("references", "labels", "prompt")
    DESCRIPTION = ("Attach MAGI-2 RefMods to references. Wire `references` to BOTH Magi-2 Text Encode and Sampler. "
                   "Write <name> in your prompt and connect the `prompt` output to Text Encode.")

    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {
            "refmods": ("HMAI_MAGI2_REFMODS",),
            "strength": ("FLOAT", {"default": 1.0, "min": 0.0, "max": 1.0, "step": 0.01,
                                   "tooltip": "Master strength, multiplied with each RefMod's own strength."}),
        }, "optional": {
            "references": ("HMAI_MAGI2_REFS", {"tooltip": "Optional plain references (e.g. from HmAI References). "
                                                        "These are numbered first."}),
            "prompt": ("STRING", {"forceInput": True,
                                  "tooltip": "Prompt containing <character_name>. Replaced with figure_N names."}),
        }}

    def apply(self, refmods, strength=1.0, references=None, prompt=""):
        hnodes, _media, _vae2, refs = _hm()
        prompt = prompt or ""
        bundle, latents, key = references or (
            refs.ReferenceBundle(), refs.ReferenceLatents(audio_normalized=False), "")
        if strength > 0 and refmods:
            groups, images = list(bundle.groups), list(latents.images)
            first = len(images) + 1
            text = labels(refmods, first)
            prompt, missing = fill_names(prompt, refmods, first)
            unknown = unknown_names(prompt)
            if unknown:
                raise ValueError(
                    f"The prompt mentions {', '.join(unknown)}, but no loaded RefMod has that name. "
                    f"Loaded: {', '.join('<' + m.name + '>' for m, _ in refmods)}. "
                    "Rename or remove the placeholder if it was meant literally.")
            if missing and prompt:
                text += "".join(
                    f"\nNote: <{name}> is not in the prompt, so MAGI-2 won't know which pictures are {name}."
                    for name in missing)
            for mod, own in refmods:
                for a in mod.images:
                    groups.append(refs.ReferenceGroup(kind="image", image=a))
                images.extend(weaken(z, own * strength) for z in mod.latents)
                key += mod.key
            refs.check_limits(groups)
            bundle = refs.ReferenceBundle(tuple(groups))
            latents = refs.ReferenceLatents(
                audios=list(latents.audios), images=images, videos=list(latents.videos),
                audio_parents=list(latents.audio_parents), audio_normalized=latents.audio_normalized)
            refs.validate_reference_latents(latents)
        else:
            text = "no RefMods used" if not refmods else "strength 0: no RefMods used"
        return {"ui": {"text": [text]}, "result": ((bundle, latents, key) if bundle else None, text, prompt)}


NODE_CLASS_MAPPINGS = {
    "NouganMagi2RefModLoader": NouganMagi2RefModLoader,
    "NouganMagi2RefModApply": NouganMagi2RefModApply,
}
NODE_DISPLAY_NAME_MAPPINGS = {
    "NouganMagi2RefModLoader": "Nougan Magi-2 RefMod Loader 🧬",
    "NouganMagi2RefModApply": "Nougan Magi-2 RefMod Apply 🎯",
}
