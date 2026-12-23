"""Nougan Prompt Batch Loader: one prompt per run from a numbered and/or blank-line separated list."""
import re

MODES = ["auto", "numbered", "blank lines", "one per line"]

# Matches "1. text", "2) text", "3: text", "4 - text", "#5. text", "Prompt 6: text",
# or a number alone on its line. "1girl", "8k" and "1.5x zoom" do not match.
_NUMBER = re.compile(
    r"^\s*(?:prompt\s*)?#?\s*\d+\s*(?:(?:[.):\]]|\s-)(?:\s+|$)|$)", re.IGNORECASE)


def parse_prompts(text, mode="auto"):
    prompts, current = [], []

    def flush():
        joined = " ".join(current).strip()
        if joined:
            prompts.append(joined)
        current.clear()

    for line in (text or "").lstrip("\ufeff").splitlines():
        if mode == "one per line":
            flush()
            current.append(_NUMBER.sub("", line).strip())
            continue
        if not line.strip():
            if mode in ("auto", "blank lines"):
                flush()
            continue
        marker = _NUMBER.match(line) if mode in ("auto", "numbered") else None
        if marker:
            flush()
            line = line[marker.end():]
        if line.strip():
            current.append(line.strip())
    flush()
    return prompts


class NouganPromptBatchLoader:
    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {
            "prompts_text": ("STRING", {"multiline": True, "default": "", "dynamicPrompts": False}),
            "split_mode": (MODES, {"default": "auto"}),
            "prompt_number": ("INT", {"default": 1, "min": 1, "max": 100000}),
        }}

    RETURN_TYPES = ("STRING", "INT", "INT", "STRING")
    RETURN_NAMES = ("prompt", "number", "total", "filename_prefix")
    FUNCTION = "load"
    CATEGORY = "Nougan"

    def load(self, prompts_text, split_mode, prompt_number):
        prompts = parse_prompts(prompts_text, split_mode)
        total = len(prompts)
        if not total:
            raise ValueError("No prompts found. Load a .txt file or paste prompts into the box.")
        if prompt_number > total:
            raise ValueError(f"prompt_number is {prompt_number} but there are only {total} prompts.")
        print(f"[Nougan] Prompt {prompt_number}/{total}")
        return (prompts[prompt_number - 1], prompt_number, total, f"prompt_{prompt_number:04d}")


try:
    from server import PromptServer
    from aiohttp import web

    @PromptServer.instance.routes.post("/nougan/prompt_batch/count")
    async def _count(request):
        data = await request.json()
        return web.json_response({"total": len(parse_prompts(data.get("text", ""), data.get("mode", "auto")))})
except Exception:
    pass
