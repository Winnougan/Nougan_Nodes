> 🌀 **Nougan Suite** · [← Back to docs](README.md)

# 🧪🗜️ Nougan Lora Extract + Shrink

Make LoRAs **smaller**, or build them from the difference between two models, right inside ComfyUI.
Pick which blocks and modules to keep, cut the rank, and save a tiny file you can load like any other LoRA.

![Hero: both nodes on the canvas](images/01_hero.png)

> 📸 **SCREENSHOT 1 (hero)** — Both nodes on one canvas, side by side: *Nougan Lora Extract 🧪* on the left, *Nougan Lora Shrink 🗜️* on the right. Zoom so the node titles and the main widgets are readable. Dark canvas looks best. Save as `images/01_hero.png`.

---

## ✨ What it does

| Node | Use it to |
|---|---|
| **Nougan Lora Shrink 🗜️** | Take a LoRA you already have and lower its rank, and/or **delete whole blocks and modules** so the file really gets smaller. |
| **Nougan Lora Extract 🧪** | Build a LoRA from `finetuned model − original model` (SVD), with the same block / module filters. Good for full-weight "turbo" checkpoints that have no LoRA of their own. |

Both are output nodes: add one, set the widgets, hit **Queue**, and the new file is written. No other nodes are needed for Shrink.

![Finding the nodes with double-click search](images/02_node_search.png)

> 📸 **SCREENSHOT 2 (node search)** — Double-click the canvas, type `Nougan Lora`, and capture the search popup showing both nodes in the results. Save as `images/02_node_search.png`.

---

## 🗜️ Nougan Lora Shrink

1. Add the node and pick a LoRA from the dropdown.
2. Set the target rank and (optionally) the filters.
3. Queue. A summary line tells you how many layers were resized or dropped and the size before and after.

![Shrink node with settings filled in](images/03_shrink_settings.png)

> 📸 **SCREENSHOT 3 (Shrink settings)** — The Shrink node with a real example filled in: `new_rank 1`, `block_range 22-33`, `include w1|w3`, `drop_unmatched ON`. Draw a box or arrow around **block_range**, **include** and **drop_unmatched**. Save as `images/03_shrink_settings.png`.

### Settings

| Setting | Default | What it does |
|---|---|---|
| `lora_name` | — | The LoRA to shrink (from your `loras` folder). |
| `new_rank` | 1 | Rank to cut each layer down to. With a dynamic method it is the **maximum** rank. |
| `dynamic_method` | disabled | Let each layer pick its own rank: `sv_ratio`, `sv_cumulative`, `sv_fro`, `sv_knee`. |
| `dynamic_param` | 0.2 | Strength of the dynamic method (see tooltip). |
| `block_range` | *(empty)* | Keep only these block numbers, e.g. `22-33` or `22-33, 40`. Empty = all blocks. |
| `include` | *(empty)* | Regex a layer name must match, e.g. `w1\|w3`. |
| `exclude` | *(empty)* | Regex that removes layers, e.g. `adaln`. |
| `drop_unmatched` | ON | **ON** = layers outside the filters are removed from the file (real shrink). **OFF** = they stay untouched and only matched layers are rank-reduced. |
| `output_dtype` | match_original | `fp16`, `bf16` or `fp32`. |
| `save_to` | output/loras | Or `models/loras` so it is ready to use (press `r` to refresh the lists). |
| `verbose` | ON | Prints a line per layer to the console. |

### Reading the result

![Console log with per-layer rank and fro retained](images/04_console_log.png)

> 📸 **SCREENSHOT 4 (console log)** — The ComfyUI console while Shrink runs, showing lines like `... rank 8 -> 1  fro retained 91.2%`. Crop to about 8–10 lines. Save as `images/04_console_log.png`.

**fro retained** is how much of that layer's signal survived the cut. A high number means the layer was already close to the target rank. A low number means that layer needs a higher rank, or should be left out.

![File size before and after](images/05_size_before_after.png)

> 📸 **SCREENSHOT 5 (size before / after)** — A file explorer window with the original LoRA and the shrunk one next to each other so the sizes are visible (for example 847 MB → 820 KB). Save as `images/05_size_before_after.png`.

---

## 🧪 Nougan Lora Extract

1. Load two models: the changed one and the base it came from.
2. Connect them to `finetuned_model` and `original_model`. (A CLIP pair is optional.)
3. Choose a rank or an adaptive type, set the filters, and Queue.

![Extract node wired to two model loaders](images/06_extract_graph.png)

> 📸 **SCREENSHOT 6 (Extract graph)** — A small graph: two loader nodes (turbo/finetuned and raw/original) both wired into *Nougan Lora Extract 🧪*. Label the two loaders if you can (text node or group titles). Save as `images/06_extract_graph.png`.

### Settings

| Setting | Default | What it does |
|---|---|---|
| `filename_prefix` | nougan_extracted_lora | Base name of the saved file. |
| `rank` | 64 | Rank for `standard`, or the maximum for the adaptive types. |
| `lora_type` | standard | `standard`, `full` (stores the raw difference), or `adaptive_ratio`, `adaptive_quantile`, `adaptive_energy`, `adaptive_fro`. |
| `adaptive_param` | 0.15 | Strength of the adaptive types. |
| `algorithm` | svd_linalg | Exact SVD. `svd_lowrank` is faster but approximate, so avoid it for rank 1. |
| `lowrank_iters` | 7 | Only used by `svd_lowrank`. |
| `output_dtype` | bf16 | `fp16`, `bf16` or `fp32`. |
| `bias_diff` | ON | Also stores bias differences. |
| `clamp_quantile` | OFF | Clamps outlier values before saving. |
| `block_range` / `include` / `exclude` | *(empty)* | Same filters as Shrink. They apply to the diffusion model only, never to CLIP. |
| `save_to` | output/loras | Or `models/loras`. |

---

## 🍳 Recipes

### 1. Tiny turbo LoRA (late-block, rank 1)
Based on the approach in the **Turbo Shrink** write-up by MATLOWAI (Ideogram 4.6 example).

| Setting | Value |
|---|---|
| `lora_name` | the turbo LoRA |
| `new_rank` | 1 |
| `block_range` | `22-33` |
| `include` | `w1\|w3` |
| `drop_unmatched` | ON |

Load the result with a normal **LoraLoaderModelOnly** at 1.0.

![Loading the shrunk LoRA with LoraLoaderModelOnly](images/07_load_result.png)

> 📸 **SCREENSHOT 7 (load the result)** — A minimal graph: checkpoint/diffusion model → **LoraLoaderModelOnly** (with the shrunk LoRA selected, strength 1.0) → sampler. Save as `images/07_load_result.png`.

### 2. Just make a LoRA smaller
Leave the three filters empty, turn `drop_unmatched` **OFF**, and set a lower `new_rank`. You get the same LoRA at a lower rank.

### 3. Turbo checkpoint → LoRA
Use **Extract** with the turbo model as `finetuned_model` and the raw model as `original_model`. Start with `rank 1`, or `adaptive_fro` around 0.9 to let each layer choose. Note that the result still needs the raw base model loaded, so this is a smaller delta, not a smaller checkpoint.

### 4. Check before you trust it
Generate the same prompt and seed with the original LoRA and the shrunk one and compare them.

![Original vs shrunk LoRA, same seed](images/08_comparison.png)

> 📸 **SCREENSHOT 8 (comparison)** — Same prompt and seed rendered with the **original** LoRA and the **shrunk** one, shown side by side (your *Nougan Compare* node works well here). Add a caption with the two file sizes. Save as `images/08_comparison.png`.

---

## ⚠️ Good to know

- **Smaller file ≠ faster sampling.** Once a LoRA is merged into a BF16 model, speed per step is about the same no matter how small the file is. The wins are disk space, download size and instant switching. Fewer steps (for example a turbo LoRA) is what makes generation faster.
- **Results depend on the model.** Rank-1 results in the Turbo Shrink write-up are the author's own measurements on specific models. Always compare against the original.
- **Block detection** looks for `blocks`, `layers` or `layer` followed by a number in the key name, including kohya-style `lora_unet_blocks_30_...`. If a `block_range` is set, keys without a block number are excluded.
- **Extract needs two full models loaded**, so it is the heavier of the two nodes.

---

## 📦 Install

1. Put `nougan_lora_shrink.py` in the Nougan node folder.
2. Make sure `__init__.py` has the **Lora Extract + Shrink** entry.
3. Restart ComfyUI. You should see `✔ Lora Extract + Shrink (2 nodes)` in the console banner.

![Console banner showing the module loaded](images/09_install_banner.png)

> 📸 **SCREENSHOT 9 (install check)** — The Nougan banner in the console with the `✔ Lora Extract + Shrink (2 nodes)` line visible. Save as `images/09_install_banner.png`.

---

## 🙏 Credits

- Adapted from **KJNodes** (`LoraExtractKJ`, `LoraReduceRankKJ`) by kijai and from kohya-ss **sd-scripts** `resize_lora.py` (cloneofsimo / kohya-ss). Please check their licenses.
- Method inspiration: **Turbo Shrink** by MATLOWAI on Hugging Face.
- Block / module filters, exact factored SVD, `drop_unmatched` and `save_to` added for the Nougan suite.

---

## 💖 Support & community

- Patreon: https://www.patreon.com/c/Winnougan
- Ko-fi: https://ko-fi.com/winnougan
- YouTube: https://www.youtube.com/@Winnougan
- Discord: https://discord.gg/CJv5wceJaN
- Hugging Face: https://huggingface.co/Winnougan
- GitHub: https://github.com/Winnougan/Nougan_Nodes

---

### 📸 Screenshot shot list (delete this section when done)

| # | File in `images/` | What to capture |
|---|---|---|
| 1 | `01_hero.png` | Both nodes side by side on the canvas |
| 2 | `02_node_search.png` | Double-click search showing both nodes |
| 3 | `03_shrink_settings.png` | Shrink settings filled in, key widgets highlighted |
| 4 | `04_console_log.png` | Console lines with rank and fro retained |
| 5 | `05_size_before_after.png` | File sizes before and after |
| 6 | `06_extract_graph.png` | Two loaders wired into Extract |
| 7 | `07_load_result.png` | Shrunk LoRA in LoraLoaderModelOnly |
| 8 | `08_comparison.png` | Original vs shrunk, same seed |
| 9 | `09_install_banner.png` | Console banner with the module line |
