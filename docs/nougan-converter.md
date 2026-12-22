> 🌀 **Nougan Suite** · [← Back to docs](README.md)

# ⚗️ Nougan Converter

Quantize diffusion models, checkpoints, text encoders and VAEs, with **any blend of formats, chosen layer by layer**.

Find it under `Nougan/Model Tools`.

## Quick start

1. Pick a `mode` and your model.
2. Pick the `model_type` profile that matches it.
3. Leave `target_format` on `blend`.
4. Type a mix into `blend`, e.g. `w3w4w5`.
5. Choose `device` and queue.

Output is saved as `<model>-<blend>.safetensors`. Diffusion models go to your `diffusion_models` folder.

## Writing a blend

| You type | You get |
|---|---|
| `w4` | Every eligible layer as w4a8 |
| `w3w5w8` | A mix of w3, w5 and w8, all a8 |
| `w3a16` | w3 weights, 16-bit activations |
| `w3a16w8a8` | w3a16 and w8a8 mixed |
| `w4a8 + nvfp4 + bf16` | Any formats together |

- **Widths:** `3`, `4`, `5`, `6`, `8`, `16`
- **Activations:** `a8` (default) or `a16`
- **Named formats:** `fp8`, `mxfp8`, `nvfp4`, `w4a4`, `bf16`, `fp16`
- **ConvRot:** always on for w3 to w6 and w4a4. On for w8 when the layer width allows it.

## How layers are picked

1. Each eligible layer is quantized in every format in your blend, and its weight error is measured.
2. Every layer starts at the smallest format.
3. Extra bits go where they remove the most error, until the budget is used.
4. ComfyUI reads the format of each layer from its `comfy_quant` record.

`blend_avg_bits` is the budget, in average weight bits. `0` means halfway between the smallest and largest width in your blend. Values outside that range are clamped.

Between formats of the same size, the lower weight error wins. An a8 / a16 tie goes to a16.

## Layer rules

Pin layers by name, one rule per line:

```
# name_part = format
img_mlp = w4a16
final_layer = bf16
```

The first match wins. Pinned layers don't count toward the budget. Overrides in `nougan_converter_models.json` still take priority.

## Other targets

`target_format` also has the single-format targets (INT8, INT4, FP8, MXFP8, NVFP4, SVDQuant, GGUF and more). GGUF needs `pip install gguf`, and K-quants also need `llama-quantize`.

## Good to know

- **a16 saves disk space, not time.** ComfyUI dequantizes those weights and runs at full activation precision.
- **Low weight error is not the same as better output.** Compare against a single format with the same seeds.
- **AWQ can't be blended.** comfy-kitchen needs offline calibration data for it.
- **Blending takes longer** than a single format, because each layer is tried in every option.
- **Requirements:** a recent `comfy-kitchen` with 3-bit and 5-bit support (tested with 0.2.44).
- **Set `strict`** to stop instead of saving a file if any layer falls back to full precision.

## Credits

Ported from the StarNodes **Star Ultimate Model Converter**, with per-layer blending added.
