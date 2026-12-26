// web/nougan_metadata_reader.js — DOM frontend for NouganMetadataReader.
import { app } from "../../scripts/app.js";
import { api } from "../../scripts/api.js";

const NODE = "NouganMetadataReader";
const VIDEO_RE = /\.(mp4|mov|webm|mkv|m4v)$/i;

const CSS = `
.nmr{display:flex;flex-direction:column;gap:5px;width:100%;height:100%;box-sizing:border-box;min-height:0;
  font:12px/1.35 Arial,sans-serif;color:var(--input-text,#ddd)}
.nmr *{box-sizing:border-box}
.nmr [hidden]{display:none!important}
.nmr-bar{display:flex;gap:5px;flex:none}
.nmr-btn{flex:1;height:24px;border-radius:12px;cursor:pointer;background:var(--comfy-input-bg,#222);
  border:1px solid var(--border-color,#666);color:inherit;font:inherit}
.nmr-btn:hover:not(:disabled){border-color:#89b}
.nmr-btn:disabled{opacity:.4;cursor:default}
.nmr-btn.go:not(:disabled){background:rgba(136,153,187,.35);border-color:#89b}
.nmr-view{flex:0 0 200px;background:#000;border-radius:8px;overflow:hidden;display:flex;align-items:center;
  justify-content:center;color:#888;text-align:center}
.nmr.drop .nmr-view{outline:2px dashed #89b;outline-offset:-4px}
.nmr-view img,.nmr-view video{width:100%;height:100%;object-fit:contain}
.nmr-info{flex:1 1 0;min-height:0;overflow:auto;display:flex;flex-direction:column;gap:5px}
.nmr-card{flex:none;background:var(--comfy-input-bg,#222);border:1px solid var(--border-color,#444);border-radius:7px;padding:5px 8px}
.nmr-head{display:flex;justify-content:space-between;align-items:center;color:var(--descrip-text,#999);font-size:11px;margin-bottom:2px}
.nmr-copy{cursor:pointer;background:rgba(136,153,187,.35);border:1px solid #89b;border-radius:9px;
  padding:1px 10px;color:var(--input-text,#eee);font:11px Arial,sans-serif}
.nmr-copy:hover{background:rgba(136,153,187,.6)}
.nmr-text{white-space:pre-wrap;overflow-wrap:anywhere;max-height:80px;overflow:auto;user-select:text;cursor:text}
.nmr-grid{display:grid;grid-template-columns:auto 1fr auto 1fr;gap:2px 8px;user-select:text}
.nmr-grid.list{grid-template-columns:auto 1fr}
.nmr-grid span:nth-child(odd){color:var(--descrip-text,#999)}
.nmr-grid span:nth-child(even){overflow-wrap:anywhere}
`;

function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
}

async function copyText(text) {
    try { await navigator.clipboard.writeText(text); return true; } catch { /* plain http over LAN */ }
    const area = el("textarea");
    area.value = text;
    document.body.append(area);
    area.select();
    const ok = document.execCommand("copy");
    area.remove();
    return ok;
}

function textCard(title, text) {
    const card = el("div", "nmr-card");
    const head = el("div", "nmr-head");
    const copy = el("button", "nmr-copy", "Copy");
    copy.type = "button";
    copy.onclick = async () => {
        copy.textContent = (await copyText(text)) ? "Copied ✓" : "Select the text to copy";
        setTimeout(() => (copy.textContent = "Copy"), 1500);
    };
    head.append(el("span", null, title), copy);
    copy.hidden = !text;
    card.append(head, el("div", "nmr-text", text || "—"));
    return card;
}

function gridCard(title, rows, list = false) {
    const shown = rows.filter(([, v]) => v !== null && v !== undefined && v !== "");
    if (!shown.length) return null;
    const card = el("div", "nmr-card");
    if (title) card.append(el("div", "nmr-head", title));
    const grid = el("div", list ? "nmr-grid list" : "nmr-grid");
    for (const [k, v] of shown) grid.append(el("span", null, k), el("span", null, String(v)));
    card.append(grid);
    return card;
}

const settingsRows = (s) => [["Sampler", s.sampler], ["Scheduler", s.scheduler], ["Steps", s.steps],
    ["CFG", s.cfg], ["Seed", s.seed], ["Denoise", s.denoise]];

function build(node) {
    if (node._nmr) return;
    const widget = node.widgets?.find((w) => w.name === "file");
    if (!widget) return;
    if (!document.getElementById("nmr-css")) {
        const style = el("style", null, CSS);
        style.id = "nmr-css";
        document.head.append(style);
    }

    const root = el("div", "nmr");
    const bar = el("div", "nmr-bar");
    const pick = el("button", "nmr-btn", "Load image / video…");
    const load = el("button", "nmr-btn go", "Load workflow");
    pick.type = load.type = "button";
    load.disabled = true;
    const input = el("input");
    input.type = "file";
    input.accept = "image/*,video/*,.mkv";
    input.hidden = true;
    bar.append(pick, load, input);
    const view = el("div", "nmr-view", "Drop an image or video here");
    const info = el("div", "nmr-info");
    root.append(bar, view, info);
    for (const t of ["pointerdown", "mousedown", "dblclick", "wheel"]) info.addEventListener(t, (e) => e.stopPropagation());

    let data = null, seq = 0, current = null;

    function render() {
        info.textContent = "";
        if (!data) return;
        if (data.error) { info.append(textCard("Error", data.error)); return; }
        if (!data.source) {
            info.append(textCard("No metadata", "This file has no prompt or workflow stored in it. Sites and chat apps often strip it when you upload."));
        } else {
            info.append(textCard("Positive prompt", data.positive), textCard("Negative prompt", data.negative));
        }
        const cards = [
            gridCard(null, [...settingsRows(data), ["Size", data.width ? `${data.width}×${data.height}` : null], ["From", data.source]]),
            ...(data.passes || []).slice(1).map((p, i) => gridCard(`Pass ${i + 2}`, settingsRows(p))),
            gridCard("Models", (data.models || []).map((m, i) => [String(i + 1), m]), true),
            gridCard("LoRAs", (data.loras || []).map((l) => [l.strength ?? "", l.name]), true),
        ];
        info.append(...cards.filter(Boolean));
        requestAnimationFrame(fit);
    }

    // grow the node until every card is visible without scrolling
    function fit() {
        const missing = info.scrollHeight - info.clientHeight;
        if (info.clientHeight && missing > 1) {
            node.setSize([node.size[0], node.size[1] + missing]);
            node.setDirtyCanvas?.(true, true);
        }
    }

    async function show(name, bust = false) {
        if (!name || (name === current && !bust)) return;
        current = name;
        const mine = ++seq;
        data = null;
        load.disabled = true;
        render();

        const parts = name.replace(/\\/g, "/").split("/");
        const query = new URLSearchParams({ filename: parts.pop(), subfolder: parts.join("/"), type: "input" });
        const media = el(VIDEO_RE.test(name) ? "video" : "img");
        media.src = api.apiURL(`/view?${query}&t=${Date.now()}`);
        if (media.tagName === "VIDEO") Object.assign(media, { controls: true, loop: true, muted: true });
        view.textContent = "";
        view.append(media);

        try {
            const res = await api.fetchApi(`/nougan/metadata/read?file=${encodeURIComponent(name)}`);
            const json = await res.json();
            if (mine !== seq) return;
            data = json;
        } catch (err) {
            if (mine !== seq) return;
            data = { error: String(err) };
        }
        load.disabled = !(data.workflow || data.api_prompt);
        load.title = load.disabled ? "No workflow stored in this file" : "Open this file's workflow";
        render();
    }

    load.onclick = async () => {
        if (!data) return;
        const title = (data.file || "workflow").replace(/\.[^.]+$/, "");
        try {
            // a name makes the frontend open a new tab, so the current graph is not overwritten
            if (data.workflow) await app.loadGraphData(structuredClone(data.workflow), true, true, title);
            else await app.loadApiJson(structuredClone(data.api_prompt), title);
        } catch (err) {
            alert(`Could not load the workflow: ${err.message || err}`);
        }
    };

    async function upload(file) {
        if (!file) return;
        const body = new FormData();
        body.append("image", file, file.name);
        body.append("type", "input");
        try {
            const res = await api.fetchApi("/upload/image", { method: "POST", body });
            const json = await res.json();
            const name = json.subfolder ? `${json.subfolder}/${json.name}` : json.name;
            const values = widget.options?.values;
            if (Array.isArray(values) && !values.includes(name)) values.push(name);
            widget.value = name;
            show(name, true);
            node.setDirtyCanvas?.(true, true);
        } catch (err) {
            data = { error: `Upload failed: ${err.message || err}` };
            render();
        }
    }

    pick.onclick = () => input.click();
    input.onchange = () => { upload(input.files?.[0]); input.value = ""; };
    root.addEventListener("dragover", (e) => { e.preventDefault(); e.stopPropagation(); root.classList.add("drop"); });
    root.addEventListener("dragleave", () => root.classList.remove("drop"));
    root.addEventListener("drop", (e) => {
        e.preventDefault();
        e.stopPropagation();       // otherwise ComfyUI loads the dropped file's workflow straight away
        root.classList.remove("drop");
        upload(e.dataTransfer?.files?.[0]);
    });

    const previous = widget.callback;
    widget.callback = function (value) {
        const r = previous?.apply(this, arguments);
        show(value);
        return r;
    };

    node.addDOMWidget("nmr_panel", "nmr-panel", root, { serialize: false, getMinHeight: () => 520 });
    node._nmr = { show: () => show(widget.value) };
    node.setSize([Math.max(node.size[0], 360), Math.max(node.size[1], 640)]);
    requestAnimationFrame(() => node._nmr.show());
}

app.registerExtension({
    name: "Nougan.MetadataReader",
    beforeRegisterNodeDef(nodeType, nodeData) {
        if (nodeData.name !== NODE) return;
        const created = nodeType.prototype.onNodeCreated;
        nodeType.prototype.onNodeCreated = function () {
            created?.apply(this, arguments);
            build(this);
        };
        const configured = nodeType.prototype.onConfigure;
        nodeType.prototype.onConfigure = function () {
            configured?.apply(this, arguments);
            // sockets saved with the first version come back on load
            while (this.outputs?.length) this.removeOutput(this.outputs.length - 1);
            requestAnimationFrame(() => this._nmr?.show());
        };
    },
});
