> 🌀 **Nougan Suite** · [← Back to docs](README.md)

# Nougan RefMods

Two nodes for reusable characters in ComfyUI: **RefMod Bake** turns pictures into a small reference file, and **RefMod Apply** uses it. No training.

![Two nodes](images/1_two_nodes.png)

> **Status:** H3 video baking is confirmed in real ComfyUI. H3 video Apply and the other models have not yet been confirmed on real weights. Please report what you find.

## Install

1. Update [Nougan Nodes](https://github.com/Winnougan/Nougan_Nodes) in `ComfyUI/custom_nodes/`.
2. Update ComfyUI. For MAGI-2, also install [Magi2-ComfyUI-HmAI](https://github.com/Hearmeman24/Magi2-ComfyUI-HmAI).
3. Restart ComfyUI and hard-refresh the browser. The nodes are under **Nougan → RefMod**.

**Upgrading:** the old Bake, Loader, Apply, Tail, chat-card and legacy Qwen nodes are gone. Replace them in saved workflows and add a fresh Bake node.

## RefMod Bake

![Bake chart](images/2_bake_chart.png)

1. Pick the `model` and type a `name`.
2. Add pictures: drop them on the node, use **+ Pictures**, connect `images`, or set `folder`. Only one of these is used, in this order: socket, dropped, folder.
3. H3 video only: drop or pick an audio file, or connect `audio`. `video_frames` also works.
4. Leave the VAE on auto, or choose or connect one.
5. Queue. `saved_path` shows where the file went.

| Setting | What it does |
|---|---|
| `overwrite` | Off keeps an existing file with the same name. |
| `subfolder` | Replaces the default folder. |
| `image_resolution` | Size pictures are encoded at. |
| `max_visual_tokens`, `visual_budget` | H3 video limit. `truncate` fits the pictures, `error` stops. |
| `magi2_compress` | MAGI-2: shrink pictures for fewer tokens. |

H3 video also writes `<name>.nougan.jpg` and `<name>.nougan.json`. They are optional extras; share the `.safetensors`.

## RefMod Apply

![Apply wiring](images/3_apply_wiring.png)

Press **R** after baking, then pick up to four RefMods. They must all be for the same model.

| Setting | What it does |
|---|---|
| `strength_1` to `strength_4` | H3 video and MAGI-2: per character. Image models: 0 is off. |
| `strength` | Image models and MAGI-2: overall strength. |
| `h3_retention`, `h3_face`, `h3_voice` | H3 video only. |

**Ideogram 4.6:** its edit mode treats the first reference as the picture being edited, so describe the new scene clearly.

## Tips

![Good bake](images/4_good_bake.png)

## Troubleshooting

| Problem | Fix |
|---|---|
| RefMod missing from Apply | Press **R**. |
| "already exists, kept as is" | Turn on `overwrite` or use a new name. |
| "for different models" | Pick RefMods from one model. |
| Over the token budget | Fewer pictures or lower `image_resolution`. |
| Node doesn't appear | Check the console for an import error. |

H3 RefMods and MAGI-2 RefMods use different VAEs, so bake a character once for each.

## Credits

The H3 video engine is vendored from [ComfyUI-MiniMaxH3Mod](https://github.com/Luisacaotica/ComfyUI-MiniMaxH3Mod) by Luisa (MIT). MAGI-2 support builds on the MAGI-2 RefMods pack code and Hearmeman24's MAGI-2 nodes.

[Patreon](https://www.patreon.com/c/Winnougan) · [Ko-fi](https://ko-fi.com/winnougan) · [YouTube](https://www.youtube.com/@Winnougan) · [Discord](https://discord.gg/CJv5wceJaN) · [HuggingFace](https://huggingface.co/Winnougan)
