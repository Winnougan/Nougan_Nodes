"""nougan_scene_chain.py — seamless MiniMax H3 clip chaining.

Scene Chain Continue : pins the previous clip's video+audio latent tail onto the new latent
Scene Chain Save     : saves the sampled AV latent as clip N of a chain
Scene Chain Stitch   : decodes the chain one clip at a time into one MP4

Uses ComfyUI's native H3 noise masks (0 = keep, 1 = generate). No model patching.
Chains live in ComfyUI/output/nougan_chain/<chain_name>/clip_001.safetensors
"""
import os
import re
import uuid

import torch
from safetensors import safe_open
from safetensors.torch import save_file

import comfy.nested_tensor
import comfy.utils
import folder_paths

FPS = 24
AUDIO_LATENT_FPS = 40
CHAIN_TYPE = "NOUGAN_CHAIN"
CATEGORY = "Nougan/H3 Scene Chain"


# ── helpers ──────────────────────────────────────────────────────────────────
def _safe_name(name):
    name = re.sub(r"[^\w\-. ]+", "_", str(name)).strip(" .")
    return name or "scene"


def _chain_dir(name):
    return os.path.join(folder_paths.get_output_directory(), "nougan_chain", _safe_name(name))


def _clip_path(name, index):
    return os.path.join(_chain_dir(name), f"clip_{index:03d}.safetensors")


def _latent_t(frames):
    return 2 if frames <= 5 else ((frames - 5) // 17) * 5 + 2


def _frames_from_latent_t(t):
    return ((t - 2) // 5) * 17 + 5


def _split_av(latent):
    samples = latent["samples"]
    if not getattr(samples, "is_nested", False):
        raise ValueError("Scene Chain needs a MiniMax H3 AV latent (video + audio).")
    video, audio = samples.unbind()[:2]
    if video.ndim != 5 or video.shape[1] != 24 or audio.ndim != 4:
        raise ValueError("This doesn't look like a MiniMax H3 AV latent.")
    return video, audio


def _read_meta(path):
    with safe_open(path, framework="pt", device="cpu") as f:
        return f.metadata() or {}


def _load_clip(path):
    with safe_open(path, framework="pt", device="cpu") as f:
        return f.get_tensor("video"), f.get_tensor("audio"), (f.metadata() or {})


# ── Continue ─────────────────────────────────────────────────────────────────
class NouganSceneChainContinue:
    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {
            "latent": ("LATENT", {"tooltip": "The new, empty H3 AV latent (from Ref2VA / RefMod Apply)."}),
            "chain_name": ("STRING", {"default": "scene01"}),
            "clip_index": ("INT", {"default": 1, "min": 1, "max": 999,
                                   "tooltip": "The clip you are making now. 1 = fresh start."}),
            "overlap_frames": (["39", "22", "56", "90"], {"default": "39",
                               "tooltip": "Frames carried over. 39 and 90 line up exactly with the audio grid."}),
        }}

    RETURN_TYPES = ("LATENT", CHAIN_TYPE, "INT")
    RETURN_NAMES = ("latent", "chain", "new_frames")
    FUNCTION = "run"
    CATEGORY = CATEGORY

    @classmethod
    def IS_CHANGED(cls, chain_name, clip_index, **_):
        # re-run when the previous clip on disk is re-rolled
        if clip_index <= 1:
            return "start"
        path = _clip_path(chain_name, clip_index - 1)
        return os.path.getmtime(path) if os.path.isfile(path) else float("nan")

    def run(self, latent, chain_name, clip_index, overlap_frames):
        overlap = int(overlap_frames)
        video, audio = _split_av(latent)
        total = _frames_from_latent_t(video.shape[2])
        chain = {"name": _safe_name(chain_name), "index": clip_index,
                 "overlap": 0, "parent": ""}

        if clip_index == 1:
            return (latent, chain, total)

        prev_path = _clip_path(chain_name, clip_index - 1)
        if not os.path.isfile(prev_path):
            raise FileNotFoundError(f"Clip {clip_index - 1} isn't saved yet: {prev_path}")
        p_video, p_audio, meta = _load_clip(prev_path)

        if p_video.shape[3:] != video.shape[3:]:
            raise ValueError(
                f"Resolution mismatch. Clip {clip_index - 1} is "
                f"{p_video.shape[4] * 16}x{p_video.shape[3] * 16}, this one is "
                f"{video.shape[4] * 16}x{video.shape[3] * 16}.")

        t_over = _latent_t(overlap)
        a_over = round(overlap * AUDIO_LATENT_FPS / FPS)
        if t_over >= video.shape[2] or t_over > p_video.shape[2]:
            raise ValueError(f"Clips must be longer than the {overlap} frame overlap.")

        video, audio = video.clone(), audio.clone()
        # Both clips sit on the 17k+5 grid, so this slice starts on a 5-latent chunk boundary.
        video[:, :, :t_over] = p_video[:, :, -t_over:].to(video)
        audio[..., :a_over] = p_audio[..., -a_over:].to(audio)

        v_mask = torch.ones((1, 1, video.shape[2], video.shape[3], video.shape[4]))
        a_mask = torch.ones((1, 1, audio.shape[2], audio.shape[3]))
        v_mask[:, :, :t_over] = 0.0
        a_mask[..., :a_over] = 0.0

        out = latent.copy()
        out["samples"] = comfy.nested_tensor.NestedTensor((video, audio))
        out["noise_mask"] = comfy.nested_tensor.NestedTensor((v_mask, a_mask))
        chain.update(overlap=overlap, parent=meta.get("clip_id", ""))
        print(f"[Nougan] Scene Chain: clip {clip_index} continues clip {clip_index - 1} "
              f"({overlap} frames pinned, {total - overlap} new)")
        return (out, chain, total - overlap)


# ── Save ─────────────────────────────────────────────────────────────────────
class NouganSceneChainSave:
    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {
            "latent": ("LATENT", {"tooltip": "The SAMPLED latent."}),
            "chain": (CHAIN_TYPE,),
        }}

    RETURN_TYPES = ("LATENT", CHAIN_TYPE)
    RETURN_NAMES = ("latent", "chain")
    FUNCTION = "run"
    OUTPUT_NODE = True
    CATEGORY = CATEGORY

    def run(self, latent, chain):
        video, audio = _split_av(latent)
        path = _clip_path(chain["name"], chain["index"])
        os.makedirs(os.path.dirname(path), exist_ok=True)
        meta = {"clip_id": uuid.uuid4().hex,
                "parent": chain["parent"],
                "overlap": str(chain["overlap"])}
        tmp = path + ".tmp"
        save_file({"video": video.detach().float().cpu().contiguous(),
                   "audio": audio.detach().float().cpu().contiguous()}, tmp, metadata=meta)
        os.replace(tmp, path)
        print(f"[Nougan] Scene Chain: saved {path}")
        return (latent, chain)


# ── Stitch ───────────────────────────────────────────────────────────────────
class NouganSceneChainStitch:
    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "vae": ("VAE",),
                "audio_vae": ("VAE",),
                "chain_name": ("STRING", {"default": "scene01"}),
                "video_crossfade": ("INT", {"default": 4, "min": 0, "max": 22}),
                "audio_crossfade_ms": ("INT", {"default": 15, "min": 0, "max": 500}),
                "crf": ("INT", {"default": 17, "min": 0, "max": 40}),
            },
            "optional": {
                "chain": (CHAIN_TYPE, {"tooltip": "Wire from Save so stitching runs after it."}),
            },
        }

    RETURN_TYPES = ("STRING", "STRING")
    RETURN_NAMES = ("video_path", "seam_report")
    FUNCTION = "run"
    OUTPUT_NODE = True
    CATEGORY = CATEGORY

    @classmethod
    def IS_CHANGED(cls, **_):
        return float("nan")

    @staticmethod
    def _collect(name):
        paths, overlaps, prev_id = [], [], None
        index = 1
        while os.path.isfile(_clip_path(name, index)):
            path = _clip_path(name, index)
            meta = _read_meta(path)
            if index > 1 and meta.get("parent") != prev_id:
                raise ValueError(
                    f"Clip {index} was made from an older version of clip {index - 1}. "
                    f"Re-render clip {index}, or delete it and everything after it.")
            prev_id = meta.get("clip_id")
            paths.append(path)
            overlaps.append(int(meta.get("overlap", 0)))
            index += 1
        if not paths:
            raise FileNotFoundError(f"No clips found in {_chain_dir(name)}")
        return paths, overlaps

    @staticmethod
    def _decode_audio(audio_vae, paths):
        waves = []
        for path in paths:
            _, audio, _ = _load_clip(path)
            waves.append(audio_vae.decode(audio).movedim(-1, 1)[0].float().cpu())
        # ONE gain for the whole chain (same rule as VAE Decode Audio, which is per clip
        # and would make the loudness jump at seams).
        std = torch.cat(waves, dim=-1).std().item() * 5.0
        return [w / max(std, 1.0) for w in waves]

    def run(self, vae, audio_vae, chain_name, video_crossfade, audio_crossfade_ms, crf, chain=None):
        import av

        name = chain["name"] if chain else _safe_name(chain_name)
        paths, overlaps = self._collect(name)
        rate = int(getattr(audio_vae, "audio_sample_rate_output",
                           getattr(audio_vae, "audio_sample_rate", 32000)))
        waves = self._decode_audio(audio_vae, paths)

        out_dir = _chain_dir(name)
        n = 1
        while os.path.exists(os.path.join(out_dir, f"{name}_stitched_{n:05d}.mp4")):
            n += 1
        filename = f"{name}_stitched_{n:05d}.mp4"
        out_path = os.path.join(out_dir, filename)

        report, audio_parts = [], []
        held_video, held_audio = None, None
        total_frames = 0
        bar = comfy.utils.ProgressBar(len(paths))

        with av.open(out_path, "w") as container:
            v_stream = a_stream = None

            def write(frames):
                nonlocal total_frames
                for frame in frames:
                    rgb = (frame[..., :3].clamp(0, 1) * 255).round().to(torch.uint8).numpy()
                    for packet in v_stream.encode(av.VideoFrame.from_ndarray(rgb, format="rgb24")):
                        container.mux(packet)
                    total_frames += 1

            for i, path in enumerate(paths):
                video, _, _ = _load_clip(path)
                images = vae.decode(video)
                if images.ndim == 5:
                    images = images.reshape(-1, *images.shape[-3:])
                images = images.cpu()

                if v_stream is None:
                    v_stream = container.add_stream("libx264", rate=FPS)
                    v_stream.width, v_stream.height = images.shape[2], images.shape[1]
                    v_stream.pix_fmt = "yuv420p"
                    v_stream.options = {"crf": str(crf)}
                    a_stream = container.add_stream("aac", rate=rate, layout="stereo")

                wave = waves[i]
                want = round(images.shape[0] * rate / FPS)
                if wave.shape[-1] < want:
                    wave = torch.nn.functional.pad(wave, (0, want - wave.shape[-1]))
                wave = wave[:, :want]

                over = overlaps[i] if i else 0
                next_over = overlaps[i + 1] if i + 1 < len(paths) else 0
                if images.shape[0] < over + next_over:
                    raise ValueError(f"Clip {i + 1} is shorter than its overlaps.")

                if over:
                    if held_video.shape[0] != over:
                        raise ValueError("Overlap mismatch between saved clips.")
                    head = images[:over]
                    diff = (held_video - head).abs().mean().item()
                    verdict = "held" if diff < 0.04 else "CHECK THIS SEAM"
                    report.append(f"seam {i} -> {i + 1}: overlap diff {diff:.4f} ({verdict})")

                    k = min(video_crossfade, over)
                    if k:
                        alpha = torch.linspace(0, 1, k + 2)[1:-1].view(k, 1, 1, 1)
                        held_video[-k:] = held_video[-k:] * (1 - alpha) + head[-k:] * alpha
                    write(held_video)

                    a_over = round(over * rate / FPS)
                    f = min(round(rate * audio_crossfade_ms / 1000), a_over)
                    if f:
                        ramp = torch.linspace(0, 1, f)
                        held_audio[:, -f:] = (held_audio[:, -f:] * (1 - ramp)
                                              + wave[:, a_over - f:a_over] * ramp)
                    audio_parts.append(held_audio)
                    images, wave = images[over:], wave[:, a_over:]

                if next_over:
                    a_next = round(next_over * rate / FPS)
                    write(images[:-next_over])
                    held_video = images[-next_over:].clone()
                    audio_parts.append(wave[:, :-a_next])
                    held_audio = wave[:, -a_next:].clone()
                else:
                    write(images)
                    audio_parts.append(wave)

                del images
                bar.update(1)

            for packet in v_stream.encode():
                container.mux(packet)

            full = torch.cat(audio_parts, dim=-1).clamp(-1, 1)
            if full.shape[0] == 1:
                full = full.repeat(2, 1)
            a_frame = av.AudioFrame.from_ndarray(full[:2].contiguous().numpy(),
                                                 format="fltp", layout="stereo")
            a_frame.sample_rate = rate
            a_frame.pts = 0
            for packet in a_stream.encode(a_frame):
                container.mux(packet)
            for packet in a_stream.encode():
                container.mux(packet)

        summary = f"{len(paths)} clips, {total_frames} frames, {total_frames / FPS:.1f}s"
        report = "\n".join([summary] + report)
        print(f"[Nougan] Scene Chain stitched -> {out_path}\n{report}")
        subfolder = os.path.relpath(out_dir, folder_paths.get_output_directory()).replace(os.sep, "/")
        return {"ui": {"images": [{"filename": filename, "subfolder": subfolder, "type": "output"}],
                       "animated": (True,)},
                "result": (out_path, report)}
