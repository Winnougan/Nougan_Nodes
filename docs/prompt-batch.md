> 🌀 **Nougan Suite** · [← Back to overview](../README.md)

# 📜 Prompt Batch Loader

Load a `.txt` file full of prompts and queue every one of them with a single click.

**Node:** `Nougan Prompt Batch Loader 📜` (category `Nougan`)

## Quick start

1. Add the node and connect `prompt` to the text input of your text encoder (CLIP Text Encode or Nougan Text Encode + Zero Neg).
2. Click **Load .txt file**. The prompts appear in the text box, where you can edit them. You can also paste them in directly.
3. Click **Queue All**, check the number of runs, and confirm.

Keep the browser tab open until all the jobs appear in the queue.

## Writing the prompt file

Save the file as plain text (UTF-8). Numbered prompts:

```
1. a red fox in the snow
2. a lighthouse during a storm
3. a bowl of ramen, close-up
```

Or prompts separated by blank lines:

```
a red fox in the snow

a lighthouse during a storm

a bowl of ramen, close-up
```

Recognized numbering includes `1.`, `2)`, `3:`, `4 -`, `#5.`, `Prompt 6:` and a number alone on its line. The number is removed from the prompt.

## Split modes

| `split_mode` | A new prompt starts at | Use it for |
|---|---|---|
| `auto` (default) | a blank line or a number | numbered, spaced or mixed files |
| `numbered` | a number | prompts with several paragraphs |
| `blank lines` | a blank line | unnumbered prompts, or lines that begin with numbers you want to keep |
| `one per line` | every line | lists with no gaps |

Lines belonging to the same prompt are joined with a space.

## Inputs and outputs

| Name | Type | Description |
|---|---|---|
| `prompts_text` | input | The full list of prompts. It is saved with your workflow. |
| `split_mode` | input | How to split the list. |
| `prompt_number` | input | The prompt to run, or where **Queue All** starts. |
| `prompt` | STRING | The current prompt. |
| `number` | INT | Its position in the list. |
| `total` | INT | How many prompts were found. |
| `filename_prefix` | STRING | `prompt_0001`, `prompt_0002`, and so on. Connect it to Save Image. |

## Run, stop and resume

- **Run** (ComfyUI's button) generates only the prompt at `prompt_number`.
- **Queue All** queues everything from `prompt_number` to the end, one job per prompt.
- **To stop,** clear the pending queue and interrupt the current run.
- **To resume,** set `prompt_number` to the first unfinished prompt and click **Queue All**.

## Troubleshooting

| Problem | Fix |
|---|---|
| The count is 1 but the file has many prompts | Use `one per line`, or add numbers or blank lines. |
| The count is too high | A blank line or number is splitting a prompt. Try `numbered` or `blank lines`. |
| `could not count prompts` | Restart ComfyUI and check the console for a load error. |
| Buttons are missing | Check that `web/nougan_prompt_batch.js` exists, then refresh the browser. |
