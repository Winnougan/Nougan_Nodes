"""nougan_lora_shrink.py — Nougan suite by Winnougan

Three nodes:
  NouganLoraExtract       model/clip diff -> LoRA (SVD), with block + module filters
  NouganLoraShrink        shrink an existing LoRA: lower rank AND/OR drop whole blocks/modules
  NouganLoraShrinkBatch   run the shrink over EVERY LoRA in models/loras, one by one, never stopping on errors

Adapted from KJNodes' LoraExtractKJ / LoraReduceRankKJ (kijai) and kohya-ss sd-scripts
resize_lora.py (cloneofsimo / kohya-ss). Check those repos' LICENSE files and keep the
attribution if you publish this.

Changes vs the originals:
  * Node IDs are NouganLoraExtract / NouganLoraShrink, so they never clash with KJNodes.
  * Legacy-style node classes (INPUT_TYPES), so they register through the Nougan loader table.
  * Block range + include/exclude regex filters, with a "drop unmatched" switch. This is what
    turns "reduce rank" into real shrinking (e.g. keep blocks 22-33 only, w1/w3 only).
  * Shrink uses an exact factored SVD (thin QR + tiny SVD) for every layer, linear or conv.
  * Dynamic rank methods use one consistent meaning (see pick_rank).
  * Optional save straight into models/loras.
  * Batch shrink with per-file error isolation.
"""
import os
import re
import gc
import logging
import traceback

import numpy as np
import torch
from tqdm import tqdm

import folder_paths
import comfy.model_management
import comfy.utils
import comfy.lora
import comfy.model_patcher

log = logging.getLogger("nougan.lora_shrink")

CATEGORY = "Nougan/lora"
UNCHANGED_THRESHOLD = 1e-6   # skip tensors whose diff norm is below this fraction of the weight norm
MIN_SV = 1e-6
CLAMP_QUANTILE = 0.99
SHRUNK_MARKER = "_shrunk_"   # batch mode skips files whose name contains this

LORA_DOWN_UP_FORMATS = [
    ("lora_down", "lora_up"),  # sd-scripts / kohya
    ("lora_A", "lora_B"),      # PEFT
    ("down", "up"),            # ControlLoRA
]

_DTYPES = {"fp16": torch.float16, "bf16": torch.bfloat16, "fp32": torch.float32}

# "blocks.22.", "double_blocks.3.", "layers.7.", kohya style "lora_unet_blocks_22_" ...
_BLOCK_RE = re.compile(r"(?:blocks|layers|layer)[._](\d+)(?:[._]|$)")


def _device():
    return comfy.model_management.get_torch_device()


# ═════════════════════════════════════════════════════════════════════════════
# Filters
# ═════════════════════════════════════════════════════════════════════════════
def parse_block_range(text):
    """'22-33, 40' -> {22..33, 40}. Empty -> None (no block filter)."""
    if not text or not text.strip():
        return None
    out = set()
    for part in re.split(r"[,\s]+", text.strip()):
        if not part:
            continue
        if "-" in part:
            a, b = part.split("-", 1)
            a, b = int(a), int(b)
            if b < a:
                a, b = b, a
            out.update(range(a, b + 1))
        else:
            out.add(int(part))
    return out


def make_filter(block_range, include, exclude):
    """Returns keep(key) -> bool. A key with no block index fails a non-empty block range."""
    blocks = parse_block_range(block_range)
    try:
        inc = re.compile(include) if include and include.strip() else None
        exc = re.compile(exclude) if exclude and exclude.strip() else None
    except re.error as e:
        raise ValueError(f"Invalid regex: {e}")

    def keep(key):
        if blocks is not None:
            m = _BLOCK_RE.search(key)
            if not m or int(m.group(1)) not in blocks:
                return False
        if inc is not None and not inc.search(key):
            return False
        if exc is not None and exc.search(key):
            return False
        return True

    return keep


# ═════════════════════════════════════════════════════════════════════════════
# Rank selection
# ═════════════════════════════════════════════════════════════════════════════
def index_knee(S, sensitivity=1.0):
    """Kneedle on the singular value curve. sensitivity < 1 = lower rank, > 1 = higher."""
    n = S.numel()
    if n <= 2:
        return 1
    s = S.detach().cpu().float().numpy()
    x = np.linspace(0, 1, n)
    y = (s - s[-1]) / (s[0] - s[-1] + 1e-10)
    dist = y - (1.0 - sensitivity * x)
    return max(1, min(int(np.argmax(dist)) + 1, n))


def pick_rank(S, max_rank, method, param, total_energy=None):
    """Number of singular values to keep.
      ratio     keep S > S[0] * param
      quantile  smallest r with sum(S[:r]) >= param * sum(S)
      energy    smallest r with sum(S[:r]^2) >= param * total energy
      fro       smallest r with sqrt(sum(S[:r]^2) / total) >= param
      knee      elbow of the curve (param = sensitivity)
      None      just max_rank
    """
    n = S.numel()
    if method is None or n == 0:
        r = max_rank
    elif S[0] <= MIN_SV:
        r = 1
    elif method == "ratio":
        r = int((S > S[0] * param).sum().item())
    elif method == "quantile":
        r = int((torch.cumsum(S, 0) < param * S.sum()).sum().item()) + 1
    elif method in ("energy", "fro"):
        total = total_energy if total_energy is not None else S.pow(2).sum()
        target = param if method == "energy" else param ** 2
        r = int((torch.cumsum(S.pow(2), 0) < target * total).sum().item()) + 1
    elif method == "knee":
        r = index_knee(S, param)
    else:
        raise ValueError(f"Unknown rank method {method}")
    return max(1, min(r, max_rank, n))


# ═════════════════════════════════════════════════════════════════════════════
# Extract (model / clip diff -> LoRA)
# ═════════════════════════════════════════════════════════════════════════════
def extract_lora(diff, rank, algorithm, method, param, lowrank_iters=7, clamp_quantile=False):
    """SVD of a weight diff. Returns (lora_up, lora_down, fro_retained)."""
    out_dim = diff.shape[0]
    d2 = diff.flatten(start_dim=1).float()
    total = d2.pow(2).sum()

    if algorithm == "svd_lowrank":
        U, S, V = torch.svd_lowrank(d2, q=min(rank, *d2.shape), niter=lowrank_iters)
        Vh = V.t()
    else:
        U, S, Vh = torch.linalg.svd(d2, full_matrices=False)

    r = pick_rank(S, rank, method, param, total)
    fro = float(torch.sqrt(S[:r].pow(2).sum() / total)) if total > 0 else 1.0
    U = U[:, :r] * S[:r]
    Vh = Vh[:r]

    if clamp_quantile:
        dist = torch.cat([U.flatten(), Vh.flatten()])
        if dist.numel() > 200_000:
            dist = dist[torch.randperm(dist.numel(), device=dist.device)[:200_000]]
        hi = torch.quantile(dist, CLAMP_QUANTILE)
        U, Vh = U.clamp(-hi, hi), Vh.clamp(-hi, hi)

    U = U.reshape(out_dim, r, *[1] * (diff.ndim - 2))
    Vh = Vh.reshape(r, *diff.shape[1:])
    return U, Vh, fro


def _get_key_patches(patcher, filter_prefix):
    # Like ModelPatcher.get_key_patches(), but walks parameters: quantized layers serialize extras
    # (weight_scale, comfy_quant) that aren't module attributes and break get_key_weight.
    p = {}
    with patcher.use_ejected():
        for k, _ in patcher.model.named_parameters():
            if not k.startswith(filter_prefix) or not k.endswith((".weight", ".bias")):
                continue
            weight, _, convert_func = comfy.model_patcher.get_key_weight(patcher.model, k)
            if not isinstance(weight, torch.Tensor):
                continue
            bk = patcher.backup.get(k, None)
            if bk is not None:
                weight = bk.weight
            hbk = patcher.hook_backup.get(k, None)
            if hbk is not None:
                weight = hbk[0]
            if convert_func is None:
                convert_func = lambda a, **kwargs: a
            p[k] = [(weight, convert_func)] + patcher.patches.get(k, [])
    return p


def _materialize_weight(patch_list, key):
    # fp32 weight on the compute device with any patches (loras etc.) applied
    weight, convert_func = patch_list[0]
    weight = convert_func(
        comfy.model_management.cast_to_device(weight, _device(), torch.float32, copy=True), inplace=True)
    if len(patch_list) > 1:
        weight = comfy.lora.calculate_weight(patch_list[1:], weight, key)
    return weight


def calc_lora_model(finetuned_patches, original_patches, prefix_model, prefix_lora, output_sd,
                    rank, lora_type, algorithm, lowrank_iters, out_dtype, bias_diff, method,
                    param, clamp_quantile, keep):
    keys = [k for k in finetuned_patches if k.endswith(".weight") or (bias_diff and k.endswith(".bias"))]
    pbar = tqdm(total=len(keys), desc=f"Extracting LoRA ({prefix_lora.strip('.')})")
    cpbar = comfy.utils.ProgressBar(len(keys))
    stats, unchanged, mismatched, filtered = [], 0, [], 0

    for k in keys:
        try:
            if not keep(k):
                filtered += 1
                continue
            lora_key = prefix_lora + k[len(prefix_model):].rsplit(".", 1)[0]
            if k not in original_patches:
                mismatched.append(k)
                continue
            diff = _materialize_weight(finetuned_patches[k], k)
            original = _materialize_weight(original_patches[k], k)
            if diff.shape != original.shape:
                mismatched.append(k)
                continue
            onorm = torch.linalg.vector_norm(original)
            diff.sub_(original)
            del original
            dnorm = torch.linalg.vector_norm(diff)
            if dnorm <= UNCHANGED_THRESHOLD * onorm:
                unchanged += 1
                continue

            if k.endswith(".bias"):
                output_sd[f"{lora_key}.diff_b"] = diff.to(out_dtype).cpu()
            elif diff.ndim == 5:
                log.info(f"Skipping 5D tensor for key {k}")
            elif lora_type == "full":
                output_sd[f"{lora_key}.diff"] = diff.to(out_dtype).cpu()
            elif diff.ndim < 2:
                if bias_diff:
                    output_sd[f"{lora_key}.diff"] = diff.to(out_dtype).cpu()
            else:
                try:
                    up, down, fro = extract_lora(diff, rank, algorithm, method, param,
                                                 lowrank_iters, clamp_quantile)
                except Exception as e:
                    log.warning(f"Could not extract LoRA for {k}: {e}")
                    continue
                output_sd[f"{lora_key}.lora_up.weight"] = up.contiguous().to(out_dtype).cpu()
                output_sd[f"{lora_key}.lora_down.weight"] = down.contiguous().to(out_dtype).cpu()
                stats.append((k, up.shape[1], fro))
        finally:
            pbar.update(1)
            cpbar.update(1)
    pbar.close()

    name = prefix_lora.strip(".")
    if filtered:
        log.info(f"LoRA extraction ({name}): {filtered} tensors excluded by filters")
    if unchanged:
        log.info(f"LoRA extraction ({name}): skipped {unchanged} unchanged tensors")
    if mismatched:
        log.warning(f"LoRA extraction ({name}): {len(mismatched)} tensors missing/mismatched, "
                    f"e.g. {', '.join(mismatched[:5])}")
    if stats:
        fros = [s[2] for s in stats]
        log.info(f"LoRA extraction ({name}): {len(stats)} layers, mean rank "
                 f"{np.mean([s[1] for s in stats]):.1f}, fro retained mean {np.mean(fros):.1%}, "
                 f"min {min(fros):.1%}")
    comfy.model_management.soft_empty_cache()
    return output_sd


# ═════════════════════════════════════════════════════════════════════════════
# Shrink (existing LoRA -> lower rank and/or fewer layers)
# ═════════════════════════════════════════════════════════════════════════════
def _split_key(key):
    """'<base>.lora_down.weight' -> (base, down_name, up_name, suffix) or None."""
    for down, up in LORA_DOWN_UP_FORMATS:
        for suffix in (".weight", ""):
            tail = f".{down}{suffix}"
            if key.endswith(tail):
                return key[: -len(tail)], down, up, suffix
    return None


def _factored_svd(up2, down2):
    """Exact SVD of up2 @ down2 without forming the product.
    up @ down = Qu (Ru Rd^T) Qd^T, so the singular values are those of the small core."""
    Qu, Ru = torch.linalg.qr(up2)
    Qd, Rd = torch.linalg.qr(down2.transpose(0, 1))
    U, S, Vh = torch.linalg.svd(Ru @ Rd.transpose(0, 1), full_matrices=False)
    return Qu @ U, S, Vh @ Qd.transpose(0, 1)


def shrink_lora_sd(sd, max_rank, method, param, keep, drop_unmatched, save_dtype, device, verbose=True):
    out, consumed, stats = {}, set(), []
    kept_layers = dropped_layers = skipped_layers = 0

    for key in list(sd.keys()):
        if key in consumed:
            continue
        sp = _split_key(key)
        if sp is None:
            continue
        base, down_name, up_name, suffix = sp
        up_key = f"{base}.{up_name}{suffix}"
        alpha_key = f"{base}.alpha"
        if up_key not in sd:
            continue
        consumed.update((key, up_key))
        has_alpha = alpha_key in sd
        if has_alpha:
            consumed.add(alpha_key)

        if not keep(base):
            if drop_unmatched:
                dropped_layers += 1
            else:
                out[key], out[up_key] = sd[key], sd[up_key]
                if has_alpha:
                    out[alpha_key] = sd[alpha_key]
            continue

        down, up = sd[key], sd[up_key]
        old_rank = down.shape[0]
        if up.numel() != up.shape[0] * up.shape[1]:   # conv up with a real kernel: leave alone
            log.warning(f"{base}: up weight has a spatial kernel, left unchanged")
            out[key], out[up_key] = down, up
            if has_alpha:
                out[alpha_key] = sd[alpha_key]
            skipped_layers += 1
            continue

        scale = float(sd[alpha_key]) / old_rank if has_alpha else 1.0
        up2 = up.reshape(up.shape[0], up.shape[1]).to(device).float()
        down2 = down.reshape(down.shape[0], -1).to(device).float()
        Uf, S, Vf = _factored_svd(up2, down2)

        r = pick_rank(S, min(max_rank, old_rank), method, param)
        fro = float(torch.sqrt(S[:r].pow(2).sum() / S.pow(2).sum())) if S.pow(2).sum() > 0 else 1.0
        sq = torch.sqrt(S[:r])
        new_up = (Uf[:, :r] * sq).reshape(up.shape[0], r, *up.shape[2:])
        new_down = (sq.unsqueeze(1) * Vf[:r]).reshape(r, *down.shape[1:])

        out[key] = new_down.contiguous().to(save_dtype).cpu()
        out[up_key] = new_up.contiguous().to(save_dtype).cpu()
        out[alpha_key] = torch.tensor(scale * r, dtype=torch.float32)   # keeps alpha/rank scale
        stats.append((base, r, fro))
        kept_layers += 1
        if verbose:
            tqdm.write(f"{base:75} rank {old_rank:>4} -> {r:>3}  fro retained {fro:.1%}")

    # everything that wasn't part of a down/up pair (diff, diff_b, stray alphas, ...)
    for key in sd:
        if key in consumed:
            continue
        if drop_unmatched and not keep(key.rsplit(".", 1)[0]):
            continue
        out[key] = sd[key]

    summary = {"kept": kept_layers, "dropped": dropped_layers, "skipped": skipped_layers, "stats": stats}
    return out, summary


def _bytes(sd):
    return sum(v.numel() * v.element_size() for v in sd.values() if isinstance(v, torch.Tensor))


# ═════════════════════════════════════════════════════════════════════════════
# Output path helper
# ═════════════════════════════════════════════════════════════════════════════
def _out_path(save_to, name):
    """Returns the full output path."""
    name = os.path.basename(name)
    if save_to == "models/loras":
        folder = folder_paths.get_folder_paths("loras")[0]
        os.makedirs(folder, exist_ok=True)
        i = 1
        while os.path.exists(os.path.join(folder, f"{name}_{i:05}.safetensors")):
            i += 1
        return os.path.join(folder, f"{name}_{i:05}.safetensors")
    out_dir = folder_paths.get_output_directory()
    full, fname, counter, _sub, _pre = folder_paths.get_save_image_path(f"loras/{name}", out_dir)
    return os.path.join(full, f"{fname}_{counter:05}_.safetensors")


def shrink_one_file(lora_name, new_rank, dynamic_method, dynamic_param, keep, drop_unmatched,
                    output_dtype, save_to, verbose, block_range="", include="", exclude=""):
    """Shrink a single LoRA file. Shared by the single and batch nodes.
    Returns (output_filename, summary_message). Raises on any failure."""
    path = folder_paths.get_full_path("loras", lora_name)
    if path is None:
        raise FileNotFoundError(f"LoRA not found: {lora_name}")
    sd, metadata = comfy.utils.load_torch_file(path, return_metadata=True)
    sd = {k.replace(".default", ""): v for k, v in sd.items()}
    orig_bytes = _bytes(sd)

    if output_dtype == "match_original":
        first = next((k for k, v in sd.items()
                      if k.endswith(".weight") and isinstance(v, torch.Tensor)), None)
        if first is None:
            raise ValueError("No .weight tensors found; not a LoRA file?")
        save_dtype = sd[first].dtype
    else:
        save_dtype = _DTYPES[output_dtype]

    out, info = shrink_lora_sd(sd, new_rank, _SHRINK_MAP[dynamic_method], dynamic_param, keep,
                               drop_unmatched, save_dtype, _device(), verbose)
    if not info["stats"] and not out:
        raise ValueError("Nothing left: the filters removed every layer.")
    if not info["stats"] and not info["skipped"]:
        raise ValueError("No LoRA down/up pairs found in this file.")

    ranks = [s[1] for s in info["stats"]]
    fros = [s[2] for s in info["stats"]]
    metadata = dict(metadata or {})
    metadata["ss_network_dim"] = str(max(ranks)) if ranks else metadata.get("ss_network_dim", "")
    metadata["ss_network_alpha"] = "Dynamic" if dynamic_method != "disabled" else str(max(ranks or [0]))
    metadata["ss_training_comment"] = (
        f"Nougan Lora Shrink: rank<= {new_rank}, method {dynamic_method}, blocks '{block_range}', "
        f"include '{include}', exclude '{exclude}', drop_unmatched={drop_unmatched}; "
        f"{metadata.get('ss_training_comment', '')}")

    stem = os.path.splitext(os.path.basename(lora_name))[0]
    tag = f"r{new_rank}" if dynamic_method == "disabled" else f"dyn{int(np.mean(ranks)) if ranks else 0}"
    out_path = _out_path(save_to, f"{stem}{SHRUNK_MARKER}{tag}")
    comfy.utils.save_torch_file(out, out_path, metadata=metadata)

    msg = (f"{info['kept']} layers resized, {info['dropped']} dropped, {info['skipped']} unchanged | "
           f"{orig_bytes / 1e6:.2f} MB -> {_bytes(out) / 1e6:.2f} MB | "
           f"fro retained mean {np.mean(fros):.1%}" if fros else "no layers resized")
    return os.path.basename(out_path), msg


_EXTRACT_TYPES = ["standard", "full", "adaptive_ratio", "adaptive_quantile", "adaptive_energy", "adaptive_fro"]
_SHRINK_METHODS = ["disabled", "sv_ratio", "sv_cumulative", "sv_fro", "sv_knee"]
_SHRINK_MAP = {"disabled": None, "sv_ratio": "ratio", "sv_cumulative": "quantile",
               "sv_fro": "fro", "sv_knee": "knee"}

_FILTER_TIPS = {
    "block_range": "Keep only these block indices, e.g. '22-33' or '22-33, 40'. Empty = all blocks. "
                   "Keys with no block index are excluded when this is set.",
    "include": "Regex a key must match, e.g. 'w1|w3' or 'adaln'. Empty = no include filter.",
    "exclude": "Regex that removes a key, e.g. 'adaln'. Empty = no exclude filter.",
}


def _shrink_common_inputs():
    """Inputs shared by the single and batch shrink nodes (everything except the file picker)."""
    return {
        "new_rank": ("INT", {"default": 1, "min": 1, "max": 4096, "step": 1,
                             "tooltip": "Target rank, or the max rank when a dynamic method is set."}),
        "dynamic_method": (_SHRINK_METHODS, {"default": "disabled"}),
        "dynamic_param": ("FLOAT", {"default": 0.2, "min": 0.0, "max": 2.0, "step": 0.01,
                                    "tooltip": "sv_ratio: fraction of the largest singular value kept. "
                                               "sv_cumulative / sv_fro: fraction retained. "
                                               "sv_knee: sensitivity (<1 lower rank, >1 higher)."}),
        "block_range": ("STRING", {"default": "", "tooltip": _FILTER_TIPS["block_range"]}),
        "include": ("STRING", {"default": "", "tooltip": _FILTER_TIPS["include"]}),
        "exclude": ("STRING", {"default": "", "tooltip": _FILTER_TIPS["exclude"]}),
        "drop_unmatched": ("BOOLEAN", {
            "default": True,
            "tooltip": "ON: layers outside the filters are REMOVED from the file (real shrink). "
                       "OFF: they are kept untouched and only matched layers are rank-reduced."}),
        "output_dtype": (["match_original", "fp16", "bf16", "fp32"], {"default": "match_original"}),
        "save_to": (["output/loras", "models/loras"], {"default": "output/loras"}),
        "verbose": ("BOOLEAN", {"default": True}),
    }


# ═════════════════════════════════════════════════════════════════════════════
# Nodes
# ═════════════════════════════════════════════════════════════════════════════
class NouganLoraExtract:
    CATEGORY = CATEGORY
    FUNCTION = "execute"
    OUTPUT_NODE = True
    RETURN_TYPES = ()

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "filename_prefix": ("STRING", {"default": "nougan_extracted_lora"}),
                "rank": ("INT", {"default": 64, "min": 1, "max": 4096, "step": 1,
                                 "tooltip": "Rank for 'standard', or the max rank for adaptive types."}),
                "lora_type": (_EXTRACT_TYPES, {"default": "standard"}),
                "adaptive_param": ("FLOAT", {"default": 0.15, "min": 0.0, "max": 1.0, "step": 0.01,
                                             "tooltip": "ratio: fraction of the largest singular value. "
                                                        "quantile/energy/fro: fraction retained."}),
                "algorithm": (["svd_linalg", "svd_lowrank"], {
                    "default": "svd_linalg",
                    "tooltip": "svd_linalg is exact. svd_lowrank is faster but approximate "
                               "(avoid it for rank 1)."}),
                "lowrank_iters": ("INT", {"default": 7, "min": 1, "max": 100}),
                "output_dtype": (["fp16", "bf16", "fp32"], {"default": "bf16"}),
                "bias_diff": ("BOOLEAN", {"default": True}),
                "clamp_quantile": ("BOOLEAN", {"default": False}),
                "block_range": ("STRING", {"default": "", "tooltip": _FILTER_TIPS["block_range"]}),
                "include": ("STRING", {"default": "", "tooltip": _FILTER_TIPS["include"]}),
                "exclude": ("STRING", {"default": "", "tooltip": _FILTER_TIPS["exclude"]}),
                "save_to": (["output/loras", "models/loras"], {"default": "output/loras"}),
            },
            "optional": {
                "finetuned_model": ("MODEL",), "original_model": ("MODEL",),
                "finetuned_clip": ("CLIP",), "original_clip": ("CLIP",),
            },
        }

    def execute(self, filename_prefix, rank, lora_type, adaptive_param, algorithm, lowrank_iters,
                output_dtype, bias_diff, clamp_quantile, block_range, include, exclude, save_to,
                finetuned_model=None, original_model=None, finetuned_clip=None, original_clip=None):
        do_model = finetuned_model is not None and original_model is not None
        do_clip = finetuned_clip is not None and original_clip is not None
        if not (do_model or do_clip):
            raise ValueError("Connect a finetuned + original MODEL pair and/or a CLIP pair.")

        method = lora_type.replace("adaptive_", "") if lora_type.startswith("adaptive_") else None
        if algorithm == "svd_lowrank" and method == "quantile":
            raise ValueError("adaptive_quantile needs every singular value; use svd_linalg.")

        keep = make_filter(block_range, include, exclude)
        dtype = _DTYPES[output_dtype]
        sd = {}

        if do_model:
            calc_lora_model(_get_key_patches(finetuned_model, "diffusion_model."),
                            _get_key_patches(original_model, "diffusion_model."),
                            "diffusion_model.", "diffusion_model.", sd, rank, lora_type, algorithm,
                            lowrank_iters, dtype, bias_diff, method, adaptive_param, clamp_quantile, keep)
        if do_clip:
            calc_lora_model(_get_key_patches(finetuned_clip.patcher, ""),
                            _get_key_patches(original_clip.patcher, ""),
                            "", "text_encoders.", sd, rank, lora_type, algorithm,
                            lowrank_iters, dtype, bias_diff, method, adaptive_param, clamp_quantile,
                            lambda k: True)   # filters apply to the diffusion model only

        if not sd:
            raise ValueError("Nothing was extracted (models identical, or the filters removed everything).")

        rank_str = f"{lora_type}_{adaptive_param:.2f}" if method else str(rank)
        path = _out_path(save_to, f"{os.path.basename(filename_prefix)}_rank_{rank_str}_{output_dtype}")
        comfy.utils.save_torch_file(sd, path, metadata=None)
        msg = f"Saved {os.path.basename(path)} ({_bytes(sd) / 1e6:.2f} MB, {len(sd)} tensors)"
        log.info(msg)
        return {"ui": {"text": [msg]}, "result": ()}


class NouganLoraShrink:
    CATEGORY = CATEGORY
    FUNCTION = "execute"
    OUTPUT_NODE = True
    RETURN_TYPES = ()

    @classmethod
    def INPUT_TYPES(cls):
        required = {"lora_name": (folder_paths.get_filename_list("loras"),)}
        required.update(_shrink_common_inputs())
        return {"required": required}

    def execute(self, lora_name, new_rank, dynamic_method, dynamic_param, block_range, include,
                exclude, drop_unmatched, output_dtype, save_to, verbose):
        keep = make_filter(block_range, include, exclude)
        fname, msg = shrink_one_file(lora_name, new_rank, dynamic_method, dynamic_param, keep,
                                     drop_unmatched, output_dtype, save_to, verbose,
                                     block_range, include, exclude)
        log.info(f"{fname}: {msg}")
        return {"ui": {"text": [f"{fname}: {msg}"]}, "result": ()}


def _make_name_matcher(text):
    """Returns matches(relative_lora_name) -> bool. Accepts, in this order:
      a full folder path inside a loras root   D:\\ComfyUI\\models\\loras\\MOSS
      a folder relative to a loras root        MOSS  or  h3\\Chars
      a case-insensitive regex                 minimax|^h3/
    Empty matches everything."""
    text = (text or "").strip().strip("\"'").strip()
    if not text:
        return lambda name: True

    def norm(p):
        return p.replace("\\", "/").rstrip("/")

    def in_folder(rel):
        if rel in ("", "."):
            return lambda name: True
        prefix = norm(rel).lower() + "/"
        return lambda name: norm(name).lower().startswith(prefix)

    roots = folder_paths.get_folder_paths("loras")
    if os.path.isabs(text) or re.match(r"^[A-Za-z]:[\\/]", text):
        target = norm(os.path.normpath(text))
        for root in roots:
            r = norm(os.path.normpath(root))
            if target.lower() == r.lower():
                return in_folder("")
            if target.lower().startswith(r.lower() + "/"):
                return in_folder(target[len(r) + 1:])
        raise ValueError(f"{text} is not inside any of ComfyUI's LoRA folders: {roots}")

    plain = norm(text)
    if ".." not in plain.split("/"):
        for root in roots:
            if os.path.isdir(os.path.join(root, plain)):
                return in_folder(plain)

    try:
        rx = re.compile(text, re.IGNORECASE)
    except re.error as e:
        raise ValueError(f"name_filter is neither an existing folder nor a valid regex: {e}")
    return lambda name: bool(rx.search(norm(name)))


class NouganLoraShrinkBatch:
    """Shrinks every LoRA in models/loras (recursively) with the same settings.
    A failure on one file is logged and the loop moves on to the next."""
    CATEGORY = CATEGORY
    FUNCTION = "execute"
    OUTPUT_NODE = True
    RETURN_TYPES = ()

    @classmethod
    def INPUT_TYPES(cls):
        required = {
            "name_filter": ("STRING", {
                "default": "",
                "tooltip": "A folder (MOSS, or a full path inside models/loras, subfolders included) "
                           "or a regex (e.g. 'minimax|^h3/'). Empty = every LoRA."}),
            "skip_already_shrunk": ("BOOLEAN", {
                "default": True,
                "tooltip": f"Skip files with '{SHRUNK_MARKER}' in the name. Important when save_to is "
                           f"models/loras, otherwise outputs get shrunk again."}),
            "skip_if_output_exists": ("BOOLEAN", {
                "default": True,
                "tooltip": "Skip a LoRA if a '<name>_shrunk_*' file for it already exists in the "
                           "chosen save location. Lets you re-run after a crash without duplicates."}),
        }
        required.update(_shrink_common_inputs())
        return {"required": required}

    @staticmethod
    def _existing_outputs(save_to):
        """Stems of '<stem>_shrunk_*' files already in the save location."""
        if save_to == "models/loras":
            roots = folder_paths.get_folder_paths("loras")
        else:
            roots = [os.path.join(folder_paths.get_output_directory(), "loras")]
        found = set()
        for root in roots:
            for _dp, _dn, files in os.walk(root):
                for f in files:
                    if SHRUNK_MARKER in f and f.lower().endswith(".safetensors"):
                        found.add(f.split(SHRUNK_MARKER)[0])
        return found

    def execute(self, name_filter, skip_already_shrunk, skip_if_output_exists, new_rank,
                dynamic_method, dynamic_param, block_range, include, exclude, drop_unmatched,
                output_dtype, save_to, verbose):
        keep = make_filter(block_range, include, exclude)   # bad regex fails once, up front
        matches = _make_name_matcher(name_filter)

        # Snapshot the list now: outputs saved into models/loras must not extend this run.
        all_files = sorted(folder_paths.get_filename_list("loras"))
        files = [f for f in all_files if matches(f)]
        matched = len(files)
        if skip_already_shrunk:
            files = [f for f in files if SHRUNK_MARKER not in os.path.basename(f)]
        if not files:
            if matched:
                raise ValueError(f"All {matched} matching LoRAs have '{SHRUNK_MARKER}' in the name. "
                                 f"Turn off skip_already_shrunk to process them.")
            raise ValueError(f"name_filter {name_filter!r} matched 0 of the {len(all_files)} LoRAs ComfyUI "
                             f"can see. LoRA folders: {folder_paths.get_folder_paths('loras')}")
        existing = self._existing_outputs(save_to) if skip_if_output_exists else set()

        ok, skipped, failed = [], [], []
        pbar = comfy.utils.ProgressBar(max(len(files), 1))
        log.info(f"Batch shrink: {len(files)} LoRAs queued")

        for i, name in enumerate(files, 1):
            stem = os.path.splitext(os.path.basename(name))[0]
            try:
                if stem in existing:
                    skipped.append(name)
                    log.info(f"[{i}/{len(files)}] {name}: output already exists, skipped")
                    continue
                log.info(f"[{i}/{len(files)}] {name}")
                fname, msg = shrink_one_file(name, new_rank, dynamic_method, dynamic_param, keep,
                                             drop_unmatched, output_dtype, save_to, verbose,
                                             block_range, include, exclude)
                ok.append(fname)
                log.info(f"[{i}/{len(files)}] -> {fname}: {msg}")
            except comfy.model_management.InterruptProcessingException:
                raise   # the user pressed Cancel: stop for real
            except BaseException as e:   # includes torch OOM, bad files, anything else
                if isinstance(e, (KeyboardInterrupt, SystemExit)):
                    raise
                failed.append((name, f"{type(e).__name__}: {e}"))
                log.error(f"[{i}/{len(files)}] {name} FAILED: {type(e).__name__}: {e}")
                log.debug(traceback.format_exc())
            finally:
                gc.collect()
                comfy.model_management.soft_empty_cache()
                pbar.update(1)

        lines = [f"Batch done: {len(ok)} shrunk, {len(skipped)} skipped, {len(failed)} failed "
                 f"(of {len(files)})"]
        for name, err in failed:
            lines.append(f"FAILED {name}: {err}")
        for line in lines:
            log.info(line)
        return {"ui": {"text": ["\n".join(lines)]}, "result": ()}
