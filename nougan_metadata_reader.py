"""nougan_metadata_reader.py — read prompts, sampler settings and the workflow out of images and videos.

Reads ComfyUI metadata from PNG, WebP, JPEG, GIF, AVIF and video containers (MP4 / MOV / WebM / MKV),
plus the A1111 / Forge "parameters" text. Frontend: web/nougan_metadata_reader.js
"""
import json
import os
import re

from PIL import Image

try:
    import folder_paths
except Exception:
    folder_paths = None

IMAGE_EXTS = {".png", ".webp", ".jpg", ".jpeg", ".gif", ".avif"}
VIDEO_EXTS = {".mp4", ".mov", ".webm", ".mkv", ".m4v"}


# ── reading raw metadata ─────────────────────────────────────────────────────
def _loads(text):
    """JSON -> dict, or None. ComfyUI prompts can contain NaN, which browsers can't parse."""
    if isinstance(text, (bytes, bytearray)):
        text = text.decode("utf-8", "replace")
    try:
        data = json.loads(str(text).strip().strip("\x00"), parse_constant=lambda _: None)
    except Exception:
        return None
    return data if isinstance(data, dict) else None


def _decode_user_comment(raw):
    """EXIF UserComment: an 8-byte charset header followed by the text."""
    if isinstance(raw, str):
        return raw
    head, body = bytes(raw[:8]), bytes(raw[8:])
    if head.startswith(b"UNICODE"):
        enc = "utf-16-be" if body[:1] == b"\x00" else "utf-16-le"
        return body.decode(enc, "replace").strip("\x00")
    return (body if head.startswith(b"ASCII") or head == b"\x00" * 8 else bytes(raw)).decode("utf-8", "replace").strip("\x00")


def _absorb(found, key, value):
    """File one metadata entry under workflow / prompt / parameters."""
    if isinstance(value, (bytes, bytearray)):
        value = value.decode("utf-8", "replace")
    if not isinstance(value, str) or not value.strip():
        return
    text = value.strip().strip("\x00")
    name = str(key).lower()

    # ComfyUI's WebP / AVIF savers write "workflow:{...}" and "prompt:{...}" into EXIF string tags
    m = re.match(r"^(workflow|prompt)\s*:\s*(\{.*)$", text, re.I | re.S)
    if m:
        name, text = m.group(1).lower(), m.group(2)

    data = _loads(text)
    if data is not None:
        if "nodes" in data and isinstance(data["nodes"], list):
            found.setdefault("workflow", data)
        elif any(isinstance(v, dict) and "class_type" in v for v in data.values()):
            found.setdefault("prompt", data)
        else:                            # wrapper, e.g. VHS stores {"prompt":..., "workflow":...} in comment
            for k, v in data.items():
                if str(k).lower() in ("prompt", "workflow"):
                    _absorb(found, k, v if isinstance(v, str) else json.dumps(v))
    elif "Steps:" in text and (name in ("parameters", "usercomment", "comment", "description")):
        found.setdefault("parameters", text)


def _read_image(path, found):
    with Image.open(path) as img:
        found["width"], found["height"] = img.size
        for key, value in img.info.items():
            _absorb(found, key, value)
        exif = img.getexif()
        for tag, value in exif.items():
            _absorb(found, "exif", value)
        for tag, value in exif.get_ifd(0x8769).items():       # Exif sub-IFD
            if tag == 0x9286:
                _absorb(found, "usercomment", _decode_user_comment(value))


def _read_video(path, found):
    import av
    with av.open(path) as container:
        stream = next((s for s in container.streams if s.type == "video"), None)
        if stream is None:
            raise ValueError("No video stream in this file.")
        found["width"], found["height"] = stream.codec_context.width, stream.codec_context.height
        for source in (container.metadata, stream.metadata):
            for key, value in source.items():
                _absorb(found, key, value)


def read_metadata(path):
    found = {}
    ext = os.path.splitext(path)[1].lower()
    if ext in VIDEO_EXTS:
        _read_video(path, found)
    else:
        _read_image(path, found)
    return found


# ── understanding a ComfyUI prompt graph ─────────────────────────────────────
def _is_link(v):
    return isinstance(v, list) and len(v) == 2 and isinstance(v[1], int)


class _Graph:
    def __init__(self, prompt):
        self.nodes = {str(k): v for k, v in prompt.items() if isinstance(v, dict) and "class_type" in v}

    def node(self, link):
        return self.nodes.get(str(link[0])) if _is_link(link) else None

    def value(self, v, keys=(), depth=0):
        """Resolve a widget value that may be wired from a primitive / switch / reroute node."""
        if not _is_link(v):
            return v
        node = self.node(v)
        if node is None or depth > 12:
            return None
        inputs = node.get("inputs", {})
        if "on_true" in inputs and "switch" in inputs:
            on = self.value(inputs["switch"], depth=depth + 1)
            return self.value(inputs.get("on_true" if on else "on_false"), keys, depth + 1)
        for key in (*keys, "value", "int", "float", "string", "text", "prompt", "seed", "noise_seed"):
            if key in inputs:
                return self.value(inputs[key], keys, depth + 1)
        if len(inputs) == 1:
            return self.value(next(iter(inputs.values())), keys, depth + 1)
        return None

    def text(self, link, role, depth=0):
        """Follow a conditioning link back to the prompt text. role = positive | negative."""
        node = self.node(link)
        if node is None or depth > 24:
            return ""
        cls, inputs = node.get("class_type", ""), node.get("inputs", {})
        if "ZeroOut" in cls:
            return ""
        for key in ("text", "prompt", "text_g", "clip_l", "t5xxl", "caption"):
            if key in inputs:
                value = self.value(inputs[key], ("text", "string", "prompt"))
                if isinstance(value, str):
                    other = self.value(inputs.get("t5xxl")) if key == "clip_l" else None
                    return other if isinstance(other, str) and other else value
        # pass-through nodes (guidance, ControlNet, area, combine ...)
        ordered = [role, "conditioning", "conditioning_1", "conditioning_to", "cond", "guider"]
        for key in ordered + [k for k in inputs if "cond" in k.lower()]:
            if _is_link(inputs.get(key)):
                return self.text(inputs[key], role, depth + 1)
        return ""

    def samplers(self):
        """Every node that runs a sampling pass, in workflow order (base pass before refiners)."""
        out = []
        for nid, node in self.nodes.items():
            inputs = node.get("inputs", {})
            simple = "latent_image" in inputs or "latent" in inputs
            if simple and ("steps" in inputs or "guider" in inputs or "sigmas" in inputs):
                out.append((nid, node))

        def depth(item, seen=()):
            link = item[1]["inputs"].get("latent_image", item[1]["inputs"].get("latent"))
            hops = 0
            while _is_link(link) and str(link[0]) not in seen and hops < 40:
                seen = (*seen, str(link[0]))
                node = self.node(link)
                if node is None:
                    break
                if str(link[0]) in ids:
                    return 1 + depth((str(link[0]), node), seen)
                inputs = node.get("inputs", {})
                link = next((inputs[k] for k in ("samples", "latent", "latent_image", "image", "images", "pixels")
                             if _is_link(inputs.get(k))), None)
                hops += 1
            return 0

        ids = {nid for nid, _ in out}
        return sorted(out, key=depth)

    def settings(self, node):
        inputs = node.get("inputs", {})
        guider = self.node(inputs.get("guider"))
        sigmas = self.node(inputs.get("sigmas"))
        noise = self.node(inputs.get("noise"))
        sampler = self.node(inputs.get("sampler"))
        g = (guider or {}).get("inputs", {})

        def pick(*sources_keys):
            for source, key in sources_keys:
                if source is not None and key in source:
                    value = self.value(source[key], (key,))
                    if value is not None:
                        return value
            return None

        s = (sigmas or {}).get("inputs", {})
        n = (noise or {}).get("inputs", {})
        k = (sampler or {}).get("inputs", {})
        result = {
            "sampler": pick((k, "sampler_name"), (inputs, "sampler_name")),
            "scheduler": pick((s, "scheduler"), (inputs, "scheduler")),
            "steps": pick((s, "steps"), (inputs, "steps")),
            "cfg": pick((g, "cfg"), (inputs, "cfg"), (g, "cfg_conds")),
            "seed": pick((n, "noise_seed"), (n, "seed"), (inputs, "seed"), (inputs, "noise_seed")),
            "denoise": pick((s, "denoise"), (inputs, "denoise")),
        }
        if sampler is not None and result["sampler"] is None:
            result["sampler"] = sampler.get("class_type")
        if sigmas is not None and result["scheduler"] is None:
            result["scheduler"] = sigmas.get("class_type")

        source = g if guider is not None else inputs
        result["positive"] = self.text(source.get("positive", source.get("conditioning")), "positive")
        result["negative"] = self.text(source.get("negative"), "negative")
        return result

    def assets(self):
        models, loras = [], []
        keys = ("ckpt_name", "unet_name", "model_name", "clip_name", "clip_name1", "clip_name2",
                "clip1_name", "vae_name")
        for node in self.nodes.values():
            inputs = node.get("inputs", {})
            for key in keys:
                value = self.value(inputs.get(key), (key,))
                if isinstance(value, str) and value and value not in models:
                    models.append(value)
            if isinstance(inputs.get("lora_name"), str):
                strength = self.value(inputs.get("strength_model", inputs.get("strength")))
                loras.append({"name": inputs["lora_name"], "strength": strength})
            stack = _loads(inputs.get("lora_data")) if isinstance(inputs.get("lora_data"), str) else None
            for entry in (stack or {}).get("loras", []):
                if entry.get("on", True) and entry.get("name"):
                    loras.append({"name": entry["name"], "strength": entry.get("model", 1)})
            for value in inputs.values():                      # rgthree Power Lora Loader rows
                if isinstance(value, dict) and value.get("on") and value.get("lora"):
                    loras.append({"name": value["lora"], "strength": value.get("strength", 1)})
        return models, loras


def _parse_a1111(text):
    body, _, tail = ("\n" + text).rpartition("\nSteps:")
    body = body.lstrip("\n")
    positive, _, negative = body.partition("\nNegative prompt:")
    pairs = dict(re.findall(r'\s*([\w ]+):\s*("[^"]*"|[^,]*)(?:,|$)', "Steps:" + tail))
    pairs = {k.strip().lower(): v.strip() for k, v in pairs.items()}
    return {
        "positive": positive.strip(), "negative": negative.strip(),
        "sampler": pairs.get("sampler"), "scheduler": pairs.get("schedule type"),
        "steps": pairs.get("steps"), "cfg": pairs.get("cfg scale"), "seed": pairs.get("seed"),
        "denoise": pairs.get("denoising strength"),
    }, ([pairs["model"]] if pairs.get("model") else [])


def analyse(path):
    """Everything the node shows, as one JSON-safe dict."""
    found = read_metadata(path)
    info = {
        "file": os.path.basename(path), "width": found.get("width"), "height": found.get("height"),
        "positive": "", "negative": "", "sampler": None, "scheduler": None, "steps": None,
        "cfg": None, "seed": None, "denoise": None, "models": [], "loras": [], "passes": [],
        "source": None, "workflow": found.get("workflow"), "api_prompt": found.get("prompt"),
    }
    if found.get("prompt"):
        info["source"] = "ComfyUI"
        graph = _Graph(found["prompt"])
        info["passes"] = [graph.settings(node) for _, node in graph.samplers()]
        info["models"], info["loras"] = graph.assets()
        if info["passes"]:
            info.update(info["passes"][0])
    elif found.get("parameters"):
        info["source"] = "A1111 / Forge"
        settings, info["models"] = _parse_a1111(found["parameters"])
        info.update(settings)
    elif found.get("workflow"):
        info["source"] = "ComfyUI (workflow only)"
    return info


# ── node ─────────────────────────────────────────────────────────────────────
def _resolve(name):
    if not name or folder_paths is None:
        raise ValueError("No file selected.")
    path = os.path.realpath(folder_paths.get_annotated_filepath(name))
    roots = [os.path.realpath(f()) for f in (folder_paths.get_input_directory,
                                             folder_paths.get_output_directory,
                                             folder_paths.get_temp_directory)]
    if not any(path.startswith(r + os.sep) for r in roots):
        raise ValueError("File is outside ComfyUI's input / output / temp folders.")
    if not os.path.isfile(path):
        raise ValueError(f"File not found: {name}")
    return path


class NouganMetadataReader:
    CATEGORY = "Nougan"
    # display only: no output sockets, the panel shows everything
    FUNCTION = "read"
    RETURN_TYPES = ()
    DESCRIPTION = "Show the prompts, sampler settings and workflow stored in an image or video."

    @classmethod
    def INPUT_TYPES(cls):
        files = []
        if folder_paths is not None:
            root = folder_paths.get_input_directory()
            files = sorted(f for f in os.listdir(root)
                           if os.path.splitext(f)[1].lower() in IMAGE_EXTS | VIDEO_EXTS)
        return {"required": {"file": (files or [""],)}}

    def read(self, file):
        return ()


def register_routes():
    try:
        from server import PromptServer
        from aiohttp import web
        routes = PromptServer.instance.routes
    except Exception:
        return

    @routes.get("/nougan/metadata/read")
    async def _read(request):
        import asyncio
        try:
            path = _resolve(request.query.get("file", ""))
            info = await asyncio.get_running_loop().run_in_executor(None, analyse, path)
            return web.json_response(info)
        except Exception as exc:
            return web.json_response({"error": str(exc)}, status=400)


register_routes()

NODE_CLASS_MAPPINGS = {"NouganMetadataReader": NouganMetadataReader}
NODE_DISPLAY_NAME_MAPPINGS = {"NouganMetadataReader": "Nougan Metadata Reader 🔎"}
