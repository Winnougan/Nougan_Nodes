import { app } from "../../scripts/app.js";
import { api } from "../../scripts/api.js";

app.registerExtension({
    name: "Nougan.PromptBatchLoader",
    async nodeCreated(node) {
        if (node.comfyClass !== "NouganPromptBatchLoader") return;
        const get = (name) => node.widgets.find((w) => w.name === name);
        const toast = (message) => alert("Nougan Prompt Batch: " + message);

        node.addWidget("button", "Load .txt file", null, () => {
            const input = document.createElement("input");
            input.type = "file";
            input.accept = ".txt,text/plain";
            input.onchange = async () => {
                const file = input.files[0];
                if (!file) return;
                get("prompts_text").value = await file.text();
                get("prompt_number").value = 1;
                node.setDirtyCanvas(true, true);
            };
            input.click();
        }, { serialize: false });

        let busy = false;
        node.addWidget("button", "Queue All (from prompt_number)", null, async () => {
            if (busy) return;
            busy = true;
            const number = get("prompt_number");
            const start = number.value;
            try {
                const res = await api.fetchApi("/nougan/prompt_batch/count", {
                    method: "POST",
                    body: JSON.stringify({ text: get("prompts_text").value, mode: get("split_mode").value }),
                });
                if (!res.ok) throw new Error("could not count prompts (restart ComfyUI)");
                const { total } = await res.json();
                if (start > total) return toast(`found ${total} prompts, but prompt_number is ${start}.`);
                if (!confirm(`Queue prompts ${start} to ${total} (${total - start + 1} runs)?`)) return;
                for (let i = start; i <= total; i++) {
                    number.value = i;
                    if ((await app.queuePrompt(0, 1)) === false) {
                        toast(`queuing stopped at prompt ${i}. Check the workflow for errors.`);
                        break;
                    }
                }
            } catch (err) {
                toast(err.message);
            } finally {
                number.value = start;
                node.setDirtyCanvas(true, true);
                busy = false;
            }
        }, { serialize: false });
    },
});
