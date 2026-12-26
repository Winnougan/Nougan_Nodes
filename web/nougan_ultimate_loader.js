// nougan_ultimate_loader.js — DOM frontend for the Nougan Ultimate Model Loader.
// A compact control surface in the style of rgthree: one pill per model / encoder / VAE,
// a chip grid for the backends, ComfyUI theme colours, no panels or headers.
//
//  • row: toggle · name · type-to-search file · ⋯ or right-click for format / type / device
//    (non-default settings show as small tags on the row)
//  • node menu: "Promote to input" and "Attach object input", as before
//
// Widgets and their order are unchanged, so nougan_ultimate_loader.py and saved workflows
// keep working. The heading_* and section_order widgets are still there, just hidden.
import { app } from "../../scripts/app.js";
import { api } from "../../scripts/api.js";

const BUILD = "2026-12-26b";
const NODE_ID = "NouganUltimateModelLoader";
const CONVERTED = "converted-widget"; // core widgetInputs marker — conversions serialize/restore like core's own
const MIN_NODE_WIDTH = 280;

// one pill per loaded object: [toggle knob, label, file widget, [[setting, default], ...]]
const ROWS = [
    ["model_enabled", "Model", "model_name", [["quant_format", "auto"], ["model_type", "default"]]],
    ["clip1_enabled", "CLIP", "clip1_name", [["clip1_type", "auto"], ["clip1_device", "default"]]],
    ["clip2_enabled", "CLIP 2", "clip2_name", [["clip2_type", "auto"], ["clip2_device", "default"]]],
    ["vae_enabled", "VAE", "vae_name", []],
    ["audio_vae_enabled", "Audio", "audio_vae_name", []],
];
const BACKENDS = [
    ["kitchen", "kitchen"], ["sage2", "sage 2"], ["sage3", "sage 3"], ["triton", "triton"],
    ["flash2", "flash 2"], ["pytorch", "pytorch"], ["sparse", "sparse"], ["vsa", "vsa"],
];
const PARAMS = [...ROWS.flatMap(([k, , f, x]) => [k, f, ...x.map(e => e[0])]), ...BACKENDS.map(b => b[0])];
const HIDDEN_WIDGETS = [...PARAMS, "heading_model", "heading_engine", "heading_clips", "heading_vaes", "section_order"];

// the file selector of each row gets its own connector, docked at the left edge of that row
const ROW_FILES = ROWS.map(r => r[2]);

// object-level override sockets: name -> type + the rows they drive (input > toggle > widget)
const OBJECT_INPUTS = [
    { name: "model_in",     type: "MODEL", label: "MODEL ← external",     rows: ["model_enabled", "model_name", "quant_format"] },
    { name: "clip1_in",     type: "CLIP",  label: "CLIP 1 ← external",    rows: ["clip1_enabled", "clip1_name", "clip1_type", "clip1_device"] },
    { name: "clip2_in",     type: "CLIP",  label: "CLIP 2 ← external",    rows: ["clip2_enabled", "clip2_name", "clip2_type", "clip2_device"] },
    { name: "vae_in",       type: "VAE",   label: "VAE ← external",       rows: ["vae_enabled", "vae_name"] },
    { name: "audio_vae_in", type: "VAE",   label: "Audio VAE ← external", rows: ["audio_vae_enabled", "audio_vae_name"] },
];

const PANEL_WIDGET = "nguml_panel";
// false = the five object sockets (model_in, clip1_in, ...) only show while wired; add one from the
//         node menu ("Attach object input") to connect an external MODEL / CLIP / VAE.
const ALWAYS_SHOW_OBJECT_INPUTS = false;

const CSS = `
.nguml-inner{display:flex;flex-direction:column;gap:4px;width:100%;box-sizing:border-box;
  padding:2px 6px 4px 12px;font:12px/1 Arial,sans-serif;color:var(--nz-text,#ddd);pointer-events:none;user-select:none;}
.nguml-inner>*{pointer-events:auto;}
.nguml-inner *{box-sizing:border-box;}
.nguml-inner>*{flex-shrink:0;}
.nguml-row{display:flex;align-items:center;gap:6px;height:22px;padding:0 6px 0 4px;}
.nguml-row,.nguml-chip{background:var(--nz-bg,#222);border:1px solid var(--nz-line,#666);border-radius:11px;}
.nguml-label{flex:0 0 40px;color:var(--nz-dim,#999);white-space:nowrap;}
.nguml-inner input.nguml-combo{flex:1;width:100%;min-width:0;height:20px;padding:0;background:transparent;
  color:inherit;border:0;outline:none;font:inherit;text-overflow:ellipsis;cursor:pointer;}
.nguml-inner input.nguml-combo:focus{cursor:text;user-select:text;}
.nguml-tag{flex:none;max-width:72px;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;
  font-size:10px;line-height:14px;padding:0 5px;border-radius:7px;background:rgba(136,153,187,.25);cursor:pointer;}
.nguml-more{flex:none;width:12px;text-align:center;cursor:pointer;color:var(--nz-dim,#999);}
.nguml-switch{position:relative;flex:none;width:22px;height:12px;border-radius:6px;cursor:pointer;
  background:rgba(255,255,255,.12);}
.nguml-switch::after{content:"";position:absolute;top:1px;left:1px;width:10px;height:10px;border-radius:50%;background:#888;}
.nguml-switch.on::after{left:11px;background:#89b;}
.nguml-grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:3px;margin:2px 0;}
.nguml-chip{height:20px;line-height:18px;text-align:center;white-space:nowrap;overflow:hidden;
  cursor:pointer;color:var(--nz-dim,#999);}
.nguml-chip.on{color:var(--nz-text,#fff);border-color:#89b;background:rgba(136,153,187,.3);}
.nguml-row.nguml-off>.nguml-label,.nguml-row.nguml-off>span:not(.nguml-switch){opacity:.4;}
.nguml-row.nguml-locked>*{opacity:.55;}
.nguml-row.nguml-wired input{pointer-events:none;}
.nguml-row.nguml-locked input,.nguml-row.nguml-locked .nguml-switch,.nguml-chip.wired{pointer-events:none;}
.nguml-chip.wired{opacity:.45;}
.nguml-status{font-size:10px;line-height:14px;text-align:center;color:var(--nz-dim,#999);
  white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
.nguml-status:empty{display:none;}
/* custom dropdown — body-appended so no widget wrapper can clip it */
.nguml-droplist{position:fixed;z-index:100000;background:#1b1b23;border:1px solid #444;
  border-radius:6px;max-height:240px;overflow-y:auto;box-shadow:0 8px 24px rgba(0,0,0,.55);
  font:12px/1.4 "Inter","Segoe UI",sans-serif;color:#dfe3ea;}
.nguml-opt{padding:4px 10px;cursor:pointer;white-space:nowrap;overflow:hidden;
  text-overflow:ellipsis;max-width:460px;}
.nguml-opt:hover,.nguml-opt.hi{background:rgba(136,153,187,.25);}
.nguml-opt.sel{color:#bcd;}
.nguml-opt-more{color:#6b7280;cursor:default;}
`;

function injectCss() {
    if (document.getElementById("nguml-css")) return;
    const st = document.createElement("style");
    st.id = "nguml-css";
    st.textContent = CSS;
    document.head.appendChild(st);
}

// ── helpers ───────────────────────────────────────────────────────────────────
function wByName(node, name) {
    return node.widgets?.find(w => w.name === name);
}

function hideDataWidgets(node) {
    for (const w of node.widgets || []) {
        // Row file selectors are docked below, never hidden: a subgraph node copies a widget's
        // visibility once, when it promotes it, so hiding them even briefly hides the outer copy.
        if (ROW_FILES.includes(w.name) && w.type !== CONVERTED) continue;
        if (HIDDEN_WIDGETS.includes(w.name)) { w.hidden = true; w.computeSize = () => [0, -4]; }
    }
    dockRowSockets(node);
}

// The real combo stays invisible and takes no room, but its input socket follows its row,
// so a cable (for example from a subgraph input) can be dropped straight onto it.
function rowY(node, name) {
    const panel = node._nguml;
    const row = panel?.inner.querySelector(`.nguml-row[data-file="${name}"]`);
    if (!row) return 0;
    const top = panel.dw.y ?? panel.dw.last_y ?? 0;
    return top + (panel.dw.margin ?? 10) + row.offsetTop + row.offsetHeight / 2 - 10;
}

function dockRowSockets(node) {
    for (const name of ROW_FILES) {
        const w = wByName(node, name);
        if (!w || w._nzDocked || w.type === CONVERTED) continue;
        w._nzDocked = true;
        w.hidden = false;
        if (w.options) w.options.hidden = false;
        Object.defineProperty(w, "y", { configurable: true, enumerable: true, get: () => rowY(node, name), set: () => { } });
        // The subgraph's outer copy of this selector borrows this method, so take no room only while
        // the graph that holds the loader is the one on screen. Elsewhere it needs a normal row.
        w.computeSize = (width) => app.canvas?.graph === node.graph ? [0, -4] : [width ?? MIN_NODE_WIDTH, 20];
        w.computeLayoutSize = undefined;
        w.draw = w.drawWidget = () => { };
        w.mouse = () => false;
    }
}

function niceLabel(name) {
    const map = {
        model_enabled: "model · on/off", clip1_enabled: "clip 1 · on/off", vae_enabled: "vae · on/off",
        model_name: "model", quant_format: "format", model_type: "type",
        kitchen: "comfy-kitchen", sage2: "sageattention 2", sage3: "sageattention 3",
        triton: "triton", flash2: "flashattention 2", pytorch: "pytorch",
        sparse: "sparseattention", vsa: "vsa",
        clip1_name: "clip 1 · model", clip1_type: "clip 1 · type", clip1_device: "clip 1 · device",
        clip2_enabled: "clip 2 · on/off", clip2_name: "clip 2 · enhancer", clip2_type: "clip 2 · type",
        clip2_device: "clip 2 · device",
        vae_name: "video/default vae", audio_vae_enabled: "audio vae · on/off", audio_vae_name: "audio vae",
    };
    return map[name] || name.replace(/_/g, " ");
}

// ── object-input sockets ──────────────────────────────────────────────────────
const slotIndex = (node, name) => node.inputs?.findIndex(i => i.name === name) ?? -1;
const isExtLinked = (node, name) => { const i = slotIndex(node, name); return i >= 0 && node.inputs[i].link != null; };

function attachObjectInput(node, spec) {
    if (slotIndex(node, spec.name) >= 0) return;
    node.addInput(spec.name, spec.type);
    syncHeight(node);
    node.setDirtyCanvas(true, true);
}
function detachObjectInput(node, name) {
    const i = slotIndex(node, name);
    if (i < 0 || node.inputs[i].link != null) return;   // never yank a live wire
    node.removeInput(i);
    syncHeight(node);
    node.setDirtyCanvas(true, true);
}
// keep the "no left sockets by default" look: only linked object sockets survive
function pruneObjectInputs(node) {
    if (ALWAYS_SHOW_OBJECT_INPUTS) return;
    for (let i = (node.inputs?.length ?? 0) - 1; i >= 0; i--) {
        const inp = node.inputs[i];
        if (inp.widget) continue;                        // promoted widget inputs stay
        if (OBJECT_INPUTS.some(s => s.name === inp.name) && inp.link == null) node.removeInput(i);
    }
}

// make sure every object socket exists (also repairs old workflows saved while they were pruned)
function ensureObjectInputs(node) {
    if (!ALWAYS_SHOW_OBJECT_INPUTS) return;
    for (const spec of OBJECT_INPUTS) {
        if (slotIndex(node, spec.name) < 0) node.addInput(spec.name, spec.type);
    }
}
// a parameter is "wired" if it was converted the legacy way OR a link is on its widget socket
function isWidgetWired(node, w) {
    if (w.type === CONVERTED) return true;
    return !!node.inputs?.some(i => i.widget?.name === w.name && i.link != null);
}

// ── event guards ──────────────────────────────────────────────────────────────
// Pointer/mouse events that bubble out of the panel into the canvas layers kill
// focus (drag/selection handlers preventDefault the mousedown that would focus an
// input). Stopping propagation at the panel root keeps every control alive; the
// deferred focus() wins any residual focus race.
function guardPanel(el) {
    const stop = (e) => e.stopPropagation();
    for (const t of ["pointerdown", "pointerup", "mousedown", "mouseup", "click", "dblclick"]) {
        el.addEventListener(t, stop);
    }
}
function guardTextInput(input) {
    const stop = (e) => e.stopPropagation();
    for (const t of ["keydown", "keyup", "keypress"]) input.addEventListener(t, stop);
    input.addEventListener("pointerdown", () => setTimeout(() => input.focus({ preventScroll: true }), 0));
}

// combo values can be an array or (rarely) a lazy function
function comboValues(widget) {
    const v = widget.options?.values;
    return (typeof v === "function" ? v() : v) || [];
}

// ── custom dropdown ───────────────────────────────────────────────────────────
// Native datalist popups are browser chrome — flaky inside this frontend's
// transformed/clipped widget wrappers. This list is body-appended (nothing clips
// it) and commits on pointerdown, so a pick lands even if focus is stolen.
let openDroplist = null;
function closeDroplist() {
    openDroplist?.remove();
    openDroplist = null;
}
document.addEventListener("pointerdown", (e) => {
    if (openDroplist && !openDroplist.contains(e.target) && !e.target.classList?.contains("nguml-combo")) closeDroplist();
}, true);
document.addEventListener("wheel", (e) => {
    if (openDroplist && !openDroplist.contains(e.target)) closeDroplist(); // canvas pan/zoom
}, true);
window.addEventListener("blur", closeDroplist);

// searchable combo: text input + custom dropdown; invalid text reverts on close
function makeCombo(node, widget, onChanged) {
    const wrap = document.createElement("span");
    wrap.style.cssText = "flex:1;min-width:0;display:flex;";
    const input = document.createElement("input");
    input.className = "nguml-combo";
    input.spellcheck = false;
    input.autocomplete = "off";
    input.title = widget.tooltip || widget.options?.tooltip || "";
    input.value = widget.value ?? "";
    guardTextInput(input);
    let hi = -1;

    const commitValue = (v) => {
        input.value = v;
        if (widget.value !== v) { widget.value = v; widget.callback?.(v); onChanged(); }
        closeDroplist();
    };
    const revertOrCommit = () => {
        if (comboValues(widget).includes(input.value)) {
            if (widget.value !== input.value) { widget.value = input.value; widget.callback?.(widget.value); onChanged(); }
        } else {
            input.value = widget.value ?? ""; // revert junk
        }
    };
    const openList = () => {
        closeDroplist();
        const filter = input.value === widget.value ? "" : input.value;
        const f = filter.toLowerCase();
        const vals = comboValues(widget).filter(v => !f || String(v).toLowerCase().includes(f));
        if (!vals.length) return;
        const list = document.createElement("div");
        list.className = "nguml-droplist";
        guardPanel(list);
        // wheel scrolls the list, never the canvas zoom
        list.addEventListener("wheel", (e) => e.stopPropagation());
        const show = vals.slice(0, 300);
        for (const v of show) {
            const opt = document.createElement("div");
            opt.className = "nguml-opt" + (v === widget.value ? " sel" : "");
            opt.textContent = v;
            opt.addEventListener("pointerdown", (e) => {
                e.preventDefault(); e.stopPropagation();
                commitValue(v);
            });
            list.appendChild(opt);
        }
        if (vals.length > show.length) {
            const more = document.createElement("div");
            more.className = "nguml-opt nguml-opt-more";
            more.textContent = `… ${vals.length - show.length} more — type to filter`;
            list.appendChild(more);
        }
        document.body.appendChild(list);
        const r = input.getBoundingClientRect();
        list.style.minWidth = `${r.width}px`;
        list.style.left = `${Math.max(4, Math.min(r.left, window.innerWidth - 480))}px`;
        list.style.top = `${r.bottom + 2}px`;
        openDroplist = list;
        hi = -1;
    };

    // focus -> select the whole value so typing immediately replaces it (no manual select-all).
    // The first mouseup after a click would collapse the selection, so swallow it.
    let justFocused = false;
    input.addEventListener("focus", () => {
        justFocused = true;
        setTimeout(() => input.select(), 0);
        openList();
    });
    input.addEventListener("mouseup", (e) => {
        if (justFocused) { e.preventDefault(); justFocused = false; }
    });
    input.addEventListener("pointerdown", () => setTimeout(() => {
        if (document.activeElement === input && !openDroplist) openList();
    }, 0));
    input.addEventListener("input", () => {
        if (comboValues(widget).includes(input.value)) {
            if (widget.value !== input.value) { widget.value = input.value; widget.callback?.(widget.value); onChanged(); }
            closeDroplist();
            return;
        }
        openList();
    });
    input.addEventListener("blur", () => setTimeout(() => { closeDroplist(); revertOrCommit(); }, 150));
    input.addEventListener("keydown", (e) => {
        if (!openDroplist) return;
        const opts = [...openDroplist.querySelectorAll(".nguml-opt:not(.nguml-opt-more)")];
        if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            if (!opts.length) return;
            hi = (hi + (e.key === "ArrowDown" ? 1 : -1) + opts.length) % opts.length;
            opts.forEach((o, i) => o.classList.toggle("hi", i === hi));
            opts[hi]?.scrollIntoView({ block: "nearest" });
        } else if (e.key === "Enter") {
            e.preventDefault();
            if (hi >= 0 && opts[hi]) commitValue(opts[hi].textContent);
            else { revertOrCommit(); closeDroplist(); }
        } else if (e.key === "Escape") {
            closeDroplist();
        }
    });
    wrap.appendChild(input);
    wrap.sync = () => { input.value = widget.value ?? ""; };
    // external editors (Live Panel, undo, workflow load) write widget.value directly —
    // reflect that in the control as long as the user isn't typing in it right now
    wrap.pull = () => {
        if (document.activeElement !== input && input.value !== String(widget.value ?? "")) {
            input.value = widget.value ?? "";
        }
    };
    return wrap;
}

// widget -> real input socket, using core's converted-widget protocol so it
// serializes into the workflow and restores on load like core's own conversion.
function convertWidgetToInput(node, widget) {
    const isCombo = Array.isArray(widget.options?.values);
    const type = isCombo ? "COMBO" : (typeof widget.value === "boolean" ? "BOOLEAN" : "STRING");
    if (node.inputs?.some(i => i.widget?.name === widget.name)) return; // already converted
    node.addInput(widget.name, type, { widget: { name: widget.name } });
    widget.type = CONVERTED;
    widget.computeSize = () => [0, -4];
    widget.hidden = true;
    syncHeight(node);
    node.setDirtyCanvas(true, true);
}

function syncHeight(node) {
    const st = node._nguml;
    if (!st || !node.graph || st.syncing) return;
    st.syncing = true;
    try {
        const w = Math.max(MIN_NODE_WIDTH, node.size[0]);
        const h = node.computeSize()[1];
        if (Math.abs(node.size[1] - h) > 1 || node.size[0] !== w) node.setSize([w, h]);
        node.setDirtyCanvas(true, true);
    } finally {
        st.syncing = false;
    }
}

const el = (tag, cls, text) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
};

function setValue(node, widget, value) {
    widget.value = value;
    widget.callback?.(value);
    node._nguml?.refresh();
    node.setDirtyCanvas(true, true);
}

// right-click / ⋯ on a row: the settings that don't need to be on screen all the time
function rowMenu(node, title, settings, locked, ev) {
    const LG = window.LiteGraph;
    if (!LG?.ContextMenu) return;
    new LG.ContextMenu(settings.map(([name]) => {
        const w = wByName(node, name);
        if (!w) return null;
        const off = isWidgetWired(node, w) || (locked && name !== "model_type");
        return {
            content: `${niceLabel(name)}: ${off && isWidgetWired(node, w) ? "⚡ input" : w.value}`,
            disabled: off,
            has_submenu: !off,
            callback: (_v, _o, e, menu) => {
                new LG.ContextMenu(comboValues(w).map(String), {
                    event: e, parentMenu: menu, callback: (v) => setValue(node, w, v),
                });
                return true;
            },
        };
    }), { event: ev, title });
}

// ── main build ────────────────────────────────────────────────────────────────
function buildDom(node) {
    teardownDom(node);
    injectCss();
    const inner = el("div", "nguml-inner");
    guardPanel(inner);

    // follow the active ComfyUI theme
    const LG = window.LiteGraph || {};
    for (const [v, c] of [["--nz-bg", LG.WIDGET_BGCOLOR], ["--nz-line", LG.WIDGET_OUTLINE_COLOR],
        ["--nz-text", LG.WIDGET_TEXT_COLOR], ["--nz-dim", LG.WIDGET_SECONDARY_TEXT_COLOR]]) {
        if (c) inner.style.setProperty(v, c);
    }

    const updaters = [];

    function addRow([knobName, label, fileName, settings]) {
        const knob = wByName(node, knobName), file = wByName(node, fileName);
        if (!knob || !file) return;
        const row = el("div", "nguml-row");
        row.dataset.file = fileName;
        const sw = el("div", "nguml-switch");
        sw.title = knob.tooltip || knob.options?.tooltip || "";
        sw.onclick = () => setValue(node, knob, !knob.value);
        const combo = makeCombo(node, file, () => node.setDirtyCanvas(true, true));
        const tags = el("span");
        tags.style.cssText = "display:flex;gap:3px;";
        row.append(sw, el("span", "nguml-label", label), combo, tags);

        let locked = false;
        const open = (e) => { e.preventDefault(); e.stopPropagation(); rowMenu(node, label, settings, locked, e); };
        if (settings.length) {
            const more = el("span", "nguml-more", "⋯");
            more.title = settings.map(([n]) => niceLabel(n)).join(" · ");
            more.onclick = open;
            row.addEventListener("contextmenu", open);
            row.appendChild(more);
        }
        inner.appendChild(row);

        let sig = null;
        updaters.push(() => {
            const external = OBJECT_INPUTS.some(s => s.rows.includes(fileName) && isExtLinked(node, s.name));
            const wired = isWidgetWired(node, file);
            locked = external;
            sw.classList.toggle("on", !!knob.value);
            row.classList.toggle("nguml-off", !external && knob.value === false);
            row.classList.toggle("nguml-locked", external);
            row.classList.toggle("nguml-wired", wired);      // file comes from a cable; on/off still works
            row.title = external ? "Using the connected input" : wired ? "Driven by an input socket" : "";
            combo.pull();
            if (external || wired) combo.firstChild.value = external ? "← external" : "⚡ input";
            else if (combo.firstChild.value === "← external" || combo.firstChild.value === "⚡ input") combo.sync();

            const shown = settings.map(([n, def]) => {
                const w = wByName(node, n);
                if (!w) return null;
                if (isWidgetWired(node, w)) return [n, "⚡"];
                return String(w.value) !== def ? [n, String(w.value)] : null;
            }).filter(Boolean);
            if (JSON.stringify(shown) !== sig) {
                sig = JSON.stringify(shown);
                tags.textContent = "";
                for (const [n, v] of shown) {
                    const t = el("span", "nguml-tag", v);
                    t.title = `${niceLabel(n)}: ${v}`;
                    t.onclick = open;
                    tags.appendChild(t);
                }
            }
        });
    }

    addRow(ROWS[0]);

    const grid = el("div", "nguml-grid");
    for (const [name, label] of BACKENDS) {
        const w = wByName(node, name);
        if (!w) continue;
        const chip = el("div", "nguml-chip", label);
        chip.title = w.tooltip || w.options?.tooltip || niceLabel(name);
        chip.onclick = () => setValue(node, w, !w.value);
        grid.appendChild(chip);
        updaters.push(() => {
            const wired = isWidgetWired(node, w);
            chip.classList.toggle("on", !wired && !!w.value);
            chip.classList.toggle("wired", wired);
        });
    }
    inner.appendChild(grid);

    ROWS.slice(1).forEach(addRow);

    const status = el("div", "nguml-status", node._ngumlStatus || "");
    status.title = status.textContent;
    inner.appendChild(status);

    const dw = node.addDOMWidget(PANEL_WIDGET, "nguml-panel", inner, { hideOnZoom: false });
    dw.serializeValue = () => undefined; // nothing to save; data lives in the hidden widgets
    // core hides off-graph widgets with display:none, which zeroes scrollHeight —
    // cache the last real height so the node can't collapse while hidden.
    let lastH = 0;
    dw.computeSize = () => {
        const sh = inner.scrollHeight;
        if (sh > 4) lastH = sh;
        return [Math.max(MIN_NODE_WIDTH, node.size[0]), Math.max(30, (lastH || sh) + 6)];
    };
    const ro = new ResizeObserver(() => { if (inner.scrollHeight > 4) syncHeight(node); });
    ro.observe(inner);
    const refresh = () => updaters.forEach(f => f());
    node._nguml = { inner, status, dw, ro, refresh, syncing: false };
    dockRowSockets(node);
    refresh();
    syncHeight(node);
}

function teardownDom(node) {
    const st = node._nguml;
    if (!st) return;
    try { st.ro?.disconnect(); } catch { }
    closeDroplist();
    if (st.dw && node.widgets) {
        // onRemove unregisters the widget from the frontend's dom-widget store —
        // without it the stale wrapper keeps re-mounting a ghost of the old panel.
        try { st.dw.onRemove?.(); } catch { }
        const i = node.widgets.indexOf(st.dw);
        if (i >= 0) node.widgets.splice(i, 1);
    }
    st.inner.remove();
    node._nguml = null;
}

app.registerExtension({
    name: "Nougan.UltimateLoader",
    async setup() {
        console.log(`[Nougan.UML] extension loaded — build ${BUILD}`);
        api_addStatusListener();
    },
    beforeRegisterNodeDef(nodeType, nodeData) {
        if (nodeData.name !== NODE_ID) return;

        const onNodeCreated = nodeType.prototype.onNodeCreated;
        nodeType.prototype.onNodeCreated = function () {
            onNodeCreated?.apply(this, arguments);
            hideDataWidgets(this);
            pruneObjectInputs(this);
            ensureObjectInputs(this);
            this.size[0] = Math.max(this.size[0], 320);
            requestAnimationFrame(() => buildDom(this));
        };

        const onConfigure = nodeType.prototype.onConfigure;
        nodeType.prototype.onConfigure = function () {
            onConfigure?.apply(this, arguments);
            hideDataWidgets(this);
            pruneObjectInputs(this);   // after links are restored — wired sockets survive
            ensureObjectInputs(this);
            requestAnimationFrame(() => buildDom(this));
        };

        const onRemoved = nodeType.prototype.onRemoved;
        nodeType.prototype.onRemoved = function () {
            teardownDom(this);
            onRemoved?.apply(this, arguments);
        };

        const onResize = nodeType.prototype.onResize;
        nodeType.prototype.onResize = function (size) {
            if (size[0] < MIN_NODE_WIDTH) size[0] = MIN_NODE_WIDTH;
            onResize?.apply(this, [size]);
        };

        // cheap per-frame sync: wiring, external overrides and values changed from
        // outside (Live Panel, undo, workflow restore) flow back into the panel
        const onDrawBackground = nodeType.prototype.onDrawBackground;
        nodeType.prototype.onDrawBackground = function () {
            onDrawBackground?.apply(this, arguments);
            this._nguml?.refresh();
            syncHeight(this);          // row sockets take room only outside this graph
        };

        // right-click -> promote any parameter to a real input socket (subgraph-ready),
        // or attach/detach the object-level override sockets
        const getExtraMenuOptions = nodeType.prototype.getExtraMenuOptions;
        nodeType.prototype.getExtraMenuOptions = function (canvas, options) {
            getExtraMenuOptions?.apply(this, arguments);
            const items = [];
            for (const wn of PARAMS) {
                const w = wByName(this, wn);
                if (!w || w.type === CONVERTED || ROW_FILES.includes(wn)) continue;   // rows have their own socket
                items.push({ content: niceLabel(wn), callback: () => convertWidgetToInput(this, w) });
            }
            if (items.length) {
                options.push(null, {
                    content: "Promote to input ⚡ (subgraph)",
                    submenu: { options: items },
                });
            }
            const attach = [], detach = [];
            for (const spec of OBJECT_INPUTS) {
                const i = slotIndex(this, spec.name);
                if (i < 0) attach.push({ content: spec.label, callback: () => attachObjectInput(this, spec) });
                else if (this.inputs[i].link == null) detach.push({ content: spec.label, callback: () => detachObjectInput(this, spec.name) });
            }
            if (attach.length) options.push(null, { content: "Attach object input 🔌", submenu: { options: attach } });
            if (detach.length) options.push({ content: "Detach object input ✂", submenu: { options: detach } });
        };
    },
});

// backend load-summary events ("nougan_uml_status") — registered so the ws layer
// dispatches this custom type to us.
function api_addStatusListener() {
    api.addEventListener("nougan_uml_status", (ev) => {
        const d = ev.detail || {};
        const nid = d.node == null ? null : String(d.node);
        if (nid == null) return;
        // node may live in a subgraph — look in the graph on screen, then the root
        const g = app.canvas?.graph ?? app.graph;
        const node = g?.getNodeById?.(nid) ?? g?.getNodeById?.(+nid)
            ?? app.graph?.getNodeById?.(nid) ?? app.graph?.getNodeById?.(+nid);
        if (!node || node.type !== NODE_ID) return;
        const bits = [];
        if (d.model !== "(model off)") bits.push(d.quant_detected?.length ? d.quant_detected.join("+") : "bf16");
        if (d.backend) bits.push(`attn:${d.backend}`);
        if (d.sparse) bits.push("sparse");
        if (d.vsa) bits.push("vsa");
        if (d.clip2) bits.push("2×clip");
        if (d.audio_vae) bits.push("audio-vae");
        for (const [k, v] of Object.entries(d.external || {})) if (v) bits.push("🔌" + k);
        node._ngumlStatus = `loaded ✓ ${d.model} — ${bits.join(" · ")}`;
        if (node._nguml) {
            node._nguml.status.textContent = node._ngumlStatus;
            node._nguml.status.title = node._ngumlStatus;
            syncHeight(node);
        }
    });
}