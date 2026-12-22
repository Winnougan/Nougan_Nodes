"""Nougan Layer Rules Advisor: drafts layer_rules from a model's structure."""
import re
from collections import OrderedDict

from .nougan_quant_checker import FOLDERS, files_in, read_file, resolve_path

# style -> widths for (end blocks, middle mlp, middle attention, middle modulation)
STYLES = {"cautious": ("w6", "w5", "w5", "w6"),
          "balanced": ("w5", "w4", "w4", "w6"),
          "aggressive": ("w4", "w3", "w4", "w4")}


def category(name):
    low = name.lower()
    if any(t in low for t in ("adaln", "modulation")):
        return "modulation"
    if any(t in low for t in ("attn", "attention")):
        return "attention"
    if any(t in low for t in ("mlp", "feed_forward", "ffn")):
        return "mlp"
    return "other"


def analyse(path):
    """{stack prefix: {layer type: [block numbers, shape, total params]}}"""
    header, records = read_file(path)
    if records:
        raise ValueError("This model is already quantized. Point the advisor at the bf16 original.")
    stacks = OrderedDict()
    for key, info in header.items():
        m = re.match(r"^(.*?(?:blocks|layers)\.)(\d+)\.(.+)\.weight$", key)
        if not m or len(info["shape"]) != 2:
            continue
        prefix, number, kind = m.groups()
        entry = stacks.setdefault(prefix, OrderedDict()).setdefault(kind, [set(), info["shape"], 0])
        entry[0].add(int(number))
        entry[2] += info["shape"][0] * info["shape"][1]
    if not stacks:
        raise ValueError("No numbered blocks or layers found in this model.")
    return stacks


def draft_rules(stacks, style):
    ends, mlp, attn, mod = STYLES[style]
    # the biggest stack is the main model; small side stacks (refiners etc.) are left alone
    prefix = max(stacks, key=lambda p: sum(e[2] for e in stacks[p].values()))
    lines = [f"# {style} draft for {prefix}* (not measured, A/B it)"]
    for kind in sorted(stacks[prefix]):
        cat = category(kind)
        if cat == "other":
            continue
        middle = {"mlp": mlp, "attention": attn, "modulation": mod}[cat]
        edge = "w8" if cat == "modulation" else ends
        if edge != middle:
            lines.append(f"{prefix}{{0-8%}}.{kind} = {edge}")
            lines.append(f"{prefix}{{90-100%}}.{kind} = {edge}")
        lines.append(f"{prefix}{{0-100%}}.{kind} = {middle}")
    return "\n".join(lines)


def llm_prompt(stacks, style, draft):
    table = []
    for prefix, kinds in stacks.items():
        for kind, (numbers, shape, params) in kinds.items():
            table.append(f"{prefix}N.{kind} | {len(numbers)} blocks | {shape[0]}x{shape[1]} | "
                         f"{params / 1e6:.0f}M weights")
    return f"""You write per-layer quantization rules for a diffusion or text model.

Syntax, one rule per line, first match wins:
prefix.{{0-8%}}.layer_name = w4     (first 8% of blocks)
prefix.{{6-42}}.layer_name = w3     (block numbers, inclusive)
prefix.{{0-100%}}.layer_name = w6   (every block, put these last)
Formats: w3 w4 w5 w6 w8 bf16. Fewer bits means smaller and less accurate.

Guidelines (heuristics, not measurements): keep first and last blocks wider, keep
modulation layers wider, leave small refiner or vision stacks out, spend the
savings on the largest layer types. Target style: {style}.

Model layers:
{chr(10).join(table)}

Draft to improve:
{draft}

Reply with rule lines only. No explanation."""


class NouganRulesAdvisor:
    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {
            "source": (FOLDERS + ["custom path"], {"default": "diffusion_models"}),
            "diffusion_model": (files_in("diffusion_models"),),
            "checkpoint": (files_in("checkpoints"),),
            "text_encoder": (files_in("text_encoders"),),
            "custom_path": ("STRING", {"default": ""}),
            "style": (list(STYLES), {"default": "balanced"}),
        }}

    RETURN_TYPES = ("STRING", "STRING")
    RETURN_NAMES = ("layer_rules", "llm_prompt")
    FUNCTION = "advise"
    CATEGORY = "Nougan/Model Tools"

    def advise(self, source, diffusion_model, checkpoint, text_encoder, custom_path, style):
        path = resolve_path(source, diffusion_model, checkpoint, text_encoder, custom_path)
        stacks = analyse(path)
        draft = draft_rules(stacks, style)
        return (draft, llm_prompt(stacks, style, draft))


NODE_CLASS_MAPPINGS = {"NouganRulesAdvisor": NouganRulesAdvisor}
NODE_DISPLAY_NAME_MAPPINGS = {"NouganRulesAdvisor": "Nougan Layer Rules Advisor 🧭"}
