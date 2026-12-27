// nougan-lora-loader-ui.js — DOM frontend for the Nougan Lora Loader.
// A compact stack in the style of rgthree's Power Lora Loader: flat pill rows that use
// ComfyUI's widget theme colours, no panels or headers, options in the right-click menu.
//
//  • row: toggle · name (click = swap, drag = reorder, right-click = menu) · ◀ strength ▶
//  • strength: drag to scrub · click to type · Alt+click = 1.00 · Shift = fine · wheel
//  • node menu: single / separate Model & Clip strengths, toggle all, remove all
//
// Data model is UNCHANGED — hidden `lora_data` JSON (on / name / model / clip / split) — so
// nougan_lora_loader.py and the Live Panel keep working.
import { app } from "../../scripts/app.js";
import { api } from "../../scripts/api.js";

const BUILD = "2026-12-27a";
const NODE_NAME = "NouganLoraLoader";
const DATA = "lora_data";
const PANEL_WIDGET = "lz_panel";
const MIN_W = 280;

const HARD = 10;
const STEP = 0.05;
const MAX_SLOTS = 12;                  // must match nougan_lora_loader.py

// node-level strength mode (same property name / values as before, so old workflows load)
const PROP_SHOW = "Show Strengths";
const MODE_SINGLE = "Single Strength";
const MODE_SEPARATE = "Separate Model & Clip";

// ── css ────────────────────────────────────────────────────────────────────

const CSS = `
.nglz-inner{display:flex;flex-direction:column;gap:4px;width:100%;box-sizing:border-box;
  padding:2px 6px 4px 12px;font:12px/1 Arial,sans-serif;color:var(--nz-text,#ddd);
  pointer-events:none;user-select:none;}
.nglz-inner>*{pointer-events:auto;}
.nglz-inner *{box-sizing:border-box;}
.nglz-inner>*{flex-shrink:0;}
.nglz-cols,.nglz-row{display:flex;align-items:center;gap:6px;height:22px;padding:0 6px 0 4px;}
.nglz-cols{color:var(--nz-dim,#999);border:1px solid transparent;height:18px;}
.nglz-sp{flex:1;}
.nglz-cl{flex:none;width:68px;text-align:center;}
.nglz-list{display:flex;flex-direction:column;gap:4px;}
.nglz-list:empty{display:none;}
.nglz-row,.nglz-add{background:var(--nz-bg,#222);border:1px solid var(--nz-line,#666);border-radius:11px;}
.nglz-row{position:relative;}
.nglz-row.off>.nglz-nm,.nglz-row.off>.nglz-st{opacity:.4;}
.nglz-row.drag{opacity:.5;}
.nglz-row.over-t::before,.nglz-row.over-b::after{content:"";position:absolute;left:6px;right:6px;height:2px;background:#89b;}
.nglz-row.over-t::before{top:-4px;}.nglz-row.over-b::after{bottom:-4px;}

.nglz-switch{position:relative;flex:none;width:22px;height:12px;border-radius:6px;cursor:pointer;
  background:rgba(255,255,255,.12);}
.nglz-switch::after{content:"";position:absolute;top:1px;left:1px;width:10px;height:10px;border-radius:50%;background:#888;}
.nglz-switch.on::after{left:11px;background:#89b;}
.nglz-switch.mid::after{left:6px;}

.nglz-nm{flex:1;min-width:0;line-height:20px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;
  cursor:pointer;touch-action:none;}
.nglz-nm.missing{color:#c66;}

.nglz-st{position:relative;flex:none;width:68px;height:20px;display:flex;align-items:center;
  cursor:ew-resize;touch-action:none;}
.nglz-val{flex:1;text-align:center;font-variant-numeric:tabular-nums;pointer-events:none;}
.nglz-ar{width:14px;text-align:center;font-size:8px;line-height:20px;cursor:pointer;color:var(--nz-dim,#999);}
.nglz-ar:hover{color:var(--nz-text,#fff);}
.nglz-in{position:absolute;inset:0;width:100%;height:100%;z-index:3;background:var(--nz-bg,#222);
  color:inherit;border:1px solid #89b;border-radius:4px;text-align:center;font:inherit;user-select:text;}

.nglz-add{width:100%;height:22px;cursor:pointer;color:inherit;font:inherit;}
.nglz-add:hover{border-color:#89b;}

/* picker: a plain filterable list (body-appended so no node wrapper can clip it).
   Colours are neutral and forced so global theme/input styles can't tint it. */
.nglzp{position:fixed;z-index:100000;display:flex;flex-direction:column;min-width:260px;max-width:min(560px,94vw);
  background:#353535;color:#ddd;border:1px solid #111;border-radius:4px;box-shadow:0 6px 20px rgba(0,0,0,.6);
  font:12px/1.4 Arial,sans-serif;user-select:none;overflow:hidden;}
.nglzp *{box-sizing:border-box;}
.nglzp input.nglzp-in{display:block;width:calc(100% - 8px)!important;margin:4px!important;padding:4px 6px!important;
  background:#222!important;color:#ddd!important;border:1px solid #666!important;border-radius:3px!important;
  outline:none!important;box-shadow:none!important;caret-color:#ddd;font:inherit!important;user-select:text;}
.nglzp-l{overflow:auto;max-height:min(360px,50vh);}
.nglzp-it{padding:3px 8px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;cursor:pointer;
  border-top:1px solid #2b2b2b;}
.nglzp-it.used{color:#888;}
.nglzp-it.hi{background:#ddd;color:#111;}
.nglzp-em{padding:8px;color:#999;}
`;

function injectCss() {
    if (document.getElementById("nglz-css")) return;
    const st = document.createElement("style");
    st.id = "nglz-css";
    st.textContent = CSS;
    document.head.appendChild(st);
}


// ── helpers ────────────────────────────────────────────────────────────────

const norm = (f) => String(f ?? "").replaceAll("\\", "/");
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const fmt = (v) => (v < 0 ? "−" : "") + Math.abs(v).toFixed(2);
const alpha = (a, b) => a.localeCompare(b, undefined, { sensitivity: "base" });

function h(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
}

// Pointer/mouse events that bubble out of the panel into the canvas layers kill focus.
function guardPanel(el) {
    const stop = (e) => e.stopPropagation();
    for (const t of ["pointerdown", "pointerup", "mousedown", "mouseup", "click", "dblclick"]) el.addEventListener(t, stop);
}
function guardTextInput(input) {
    const stop = (e) => e.stopPropagation();
    for (const t of ["keydown", "keyup", "keypress"]) input.addEventListener(t, stop);
    input.addEventListener("pointerdown", () => setTimeout(() => input.focus({ preventScroll: true }), 0));
}

// LoRA list: our own endpoint first, ComfyUI's LoraLoader combo as a fallback
let _files = null;   // null until the first successful fetch

async function fetchList() {
    try {
        const r = await api.fetchApi("/nougan/loras");
        if (r.ok) {
            const j = await r.json();
            const a = (j || []).map(e => typeof e === "string" ? e : e?.name).filter(Boolean);
            if (a.length) return a;
        }
    } catch { /* fall through */ }
    try {
        const r = await api.fetchApi("/object_info/LoraLoader");
        const j = await r.json();
        const v = j?.LoraLoader?.input?.required?.lora_name;
        const vals = Array.isArray(v?.[0]) ? v[0] : v?.[1]?.options;
        if (Array.isArray(vals)) return vals.filter(x => typeof x === "string");
    } catch (e) {
        console.warn("[Nougan Lora] list fetch failed", e);
    }
    return null;
}

async function loras(force = false) {
    if (_files == null || force) {
        const l = await fetchList();
        if (l) _files = l;
    }
    return _files || [];
}

const isMissing = (name) => _files != null && !_files.some(f => norm(f) === norm(name));


// ── data ───────────────────────────────────────────────────────────────────

const dataW = (n) => n.widgets?.find(w => w.name === DATA);
const isSep = (node) => node?.properties?.[PROP_SHOW] === MODE_SEPARATE;
const newEntry = (extra) => ({ on: true, name: "", model: 1, clip: 1, split: false, ...extra });

function hideDataWidget(node) {
    const w = dataW(node);
    if (!w) return;
    w.hidden = true;
    w.computeSize = () => [0, -4];
    const el = w.element || w.inputEl;
    if (el) { el.style.display = "none"; el.style.height = "0"; el.style.pointerEvents = "none"; }
}

// Each row has a real (but invisible) lora_N combo behind it. The combo takes no room in the node;
// its connector is moved to the left edge of the matching row, so it can be linked like any input.
// Unused combos are hidden and hold "None", so they never override anything.
function rowY(node, i) {
    const panel = node._nglz;
    const row = panel?.inner.querySelectorAll(".nglz-row")[i];
    if (!row || !panel.dw) return 0;
    const top = panel.dw.y ?? panel.dw.last_y ?? 0;
    return top + (panel.dw.margin ?? 10) + row.offsetTop + row.offsetHeight / 2 - 10;
}

function dockSlot(node, w, i) {
    if (w._nzDocked) return;
    w._nzDocked = true;
    Object.defineProperty(w, "y", { configurable: true, enumerable: true, get: () => rowY(node, i), set: () => { } });
    // The subgraph's outer copy of this selector borrows this method, so take no room only while the
    // graph that holds the loader is the one on screen. Elsewhere it needs a normal row.
    w.computeSize = (width) => app.canvas?.graph === node.graph ? [0, -4] : [width ?? MIN_W, 20];
    w.computeLayoutSize = undefined;
    w.draw = w.drawWidget = () => { };
    w.mouse = () => false;
}

function syncSlots(node) {
    for (let i = 0; i < MAX_SLOTS; i++) {
        const w = node.widgets?.find(x => x.name === `lora_${i + 1}`);
        if (!w) continue;
        dockSlot(node, w, i);
        const linked = (node.inputs || []).some(s => s.name === w.name && s.link != null);
        const entry = node.__stack?.[i];
        const hidden = !linked && !entry;
        w.hidden = hidden;
        w.options = w.options || {};
        w.options.hidden = hidden;
        if (linked) continue;          // the value belongs to whatever is plugged in
        const values = Array.isArray(w.options.values) ? w.options.values : [];
        const match = entry ? values.find(v => norm(v) === norm(entry.name)) : null;
        w.value = match ?? "None";
    }
}

function sync(node) {
    const w = dataW(node);
    if (!w) return;
    const sep = isSep(node);
    w.value = JSON.stringify({
        loras: (node.__stack || []).map(e => ({
            on: e.on, name: e.name, model: e.model, clip: sep ? e.clip : e.model, split: sep,
        })),
    });
    node.__lzLast = w.value;   // what this node itself last wrote
}

function loadStack(node) {
    let stack = [];
    try {
        const p = JSON.parse(dataW(node)?.value || "{}");
        const raw = Array.isArray(p) ? p : (p.loras || []);
        const num = (v, d) => { const n = Number(v); return Number.isFinite(n) ? n : d; };
        stack = raw.filter(e => e && (e.name || e.lora)).map(e => {
            const m = e.strength != null ? num(e.strength, 1) : num(e.model, 1);
            const c = e.strength != null ? m : num(e.clip, m);
            return newEntry({
                on: e.on !== false,
                name: e.name || e.lora,
                model: m,
                clip: c,
                split: e.split != null ? !!e.split : Math.abs(c - m) > 1e-6,
            });
        });
    } catch { stack = []; }

    node.__stack = stack;
    node.__lzLast = dataW(node)?.value;

    // migration: older workflows had a per-row split toggle and no node property
    node.properties = node.properties || {};
    if (!(PROP_SHOW in node.properties)) {
        node.properties[PROP_SHOW] = stack.some(e => e.split) ? MODE_SEPARATE : MODE_SINGLE;
    }
}

// Something other than this node (the Live Panel, a script...) changed `lora_data`.
function pullFromWidget(node) {
    const w = dataW(node);
    if (!w || typeof w.value !== "string" || w.value === node.__lzLast) return;
    try {
        const p = JSON.parse(w.value);
        if (!Array.isArray(p) && !Array.isArray(p?.loras)) return;   // not a stack: ignore
    } catch { return; }
    loadStack(node);
    node.__lzRender?.();
}

function setMode(node, sep) {
    node.properties = node.properties || {};
    node.properties[PROP_SHOW] = sep ? MODE_SEPARATE : MODE_SINGLE;
    for (const e of node.__stack || []) {
        if (sep) { e.split = true; if (!Number.isFinite(e.clip)) e.clip = e.model; }
        else { e.split = false; e.clip = e.model; }
    }
    node.__lzCommit?.();
}

function toggleAll(node) {
    const st = node.__stack || [];
    const anyOff = st.some(e => !e.on);
    st.forEach(e => { e.on = anyOff; });
    node.__lzCommit?.();
}

// ── strength stepper: ◀ 1.00 ▶ (DOM) ───────────────────────────────────────

class Bar {
    // get() -> number; set(v) writes the entry; onTouch() commits the JSON
    constructor(get, set, onTouch) {
        this.get = get; this.set = set; this.onTouch = onTouch;

        const el = h("div", "nglz-st");
        el.title = "Drag to scrub · click value to type · Alt+click = 1.00 · Shift = fine · wheel = ±0.05";
        el.innerHTML = `<span class="nglz-ar l">◀</span><span class="nglz-val"></span><span class="nglz-ar r">▶</span>`;
        this.el = el;
        this.val = el.querySelector(".nglz-val");

        el.querySelector(".nglz-ar.l").addEventListener("click", (e) => { e.stopPropagation(); this.put(this.get() - (e.shiftKey ? 0.01 : STEP)); });
        el.querySelector(".nglz-ar.r").addEventListener("click", (e) => { e.stopPropagation(); this.put(this.get() + (e.shiftKey ? 0.01 : STEP)); });
        el.addEventListener("pointerdown", (e) => this.onDown(e));
        el.addEventListener("wheel", (e) => {
            e.preventDefault(); e.stopPropagation();
            this.put(this.get() + (e.deltaY < 0 ? 1 : -1) * (e.shiftKey ? 0.01 : STEP));
        }, { passive: false });
        this.paint();
    }

    put(v) {
        v = clamp(Math.round(v * 100) / 100, -HARD, HARD);
        this.set(v);
        this.paint();
        this.onTouch();
    }

    onDown(e) {
        if (e.target.closest(".nglz-ar") || e.target.closest(".nglz-in")) return;
        if (e.altKey) { this.put(1); return; }
        const el = this.el;
        el.setPointerCapture?.(e.pointerId);
        const startX = e.clientX, startV = this.get();
        let moved = false;
        const mv = (ev) => {
            const dx = ev.clientX - startX;
            if (!moved && Math.abs(dx) < 3) return;
            moved = true;
            this.put(startV + dx * (ev.shiftKey ? 0.005 : STEP));
        };
        const up = (ev) => {
            el.removeEventListener("pointermove", mv);
            el.removeEventListener("pointerup", up);
            el.removeEventListener("pointercancel", up);
            if (!moved && !ev.target.closest(".nglz-ar")) this.edit();
        };
        el.addEventListener("pointermove", mv);
        el.addEventListener("pointerup", up);
        el.addEventListener("pointercancel", up);
    }

    edit() {
        if (this.el.querySelector(".nglz-in")) return;
        const inp = h("input", "nglz-in");
        inp.value = String(this.get());
        this.el.appendChild(inp);
        inp.focus();
        inp.select();
        let done = false;
        const finish = (ok) => {
            if (done) return;
            done = true;
            if (ok) {
                const n = parseFloat(inp.value.replace("−", "-"));
                if (Number.isFinite(n)) this.put(n);
            }
            inp.remove();
        };
        inp.addEventListener("keydown", (ev) => {
            ev.stopPropagation();
            if (ev.key === "Enter") finish(true);
            else if (ev.key === "Escape") finish(false);
        });
        inp.addEventListener("keyup", (ev) => ev.stopPropagation());
        inp.addEventListener("blur", () => finish(true));
    }

    paint() {
        this.val.textContent = fmt(this.get());
    }
}


// ── picker: type to filter, click or Enter to pick ─────────────────────────

let _pop = null;
function closePicker() { _pop?.dispose(); _pop = null; }

// replaceIdx: null = add a row, number = swap that row's LoRA
async function openPicker(node, ev, replaceIdx = null) {
    closePicker();
    injectCss();

    const files = [...await loras(true)].sort((a, b) => alpha(norm(a), norm(b)));
    closePicker();   // a second click may have opened one while the list was loading

    const current = replaceIdx == null ? null : node.__stack?.[replaceIdx]?.name;
    const used = (f) => (node.__stack || []).some(e => norm(e.name) === norm(f));
    let visible = [], rows = [], hi = 0;

    const el = h("div", "nglzp");
    const input = h("input", "nglzp-in");
    input.placeholder = "Filter list";
    input.spellcheck = false;
    input.autocomplete = "off";
    const list = h("div", "nglzp-l");
    el.append(input, list);
    guardPanel(el);
    guardTextInput(input);
    el.addEventListener("wheel", (e) => e.stopPropagation());

    function pick(f) {
        if (replaceIdx != null) {
            const en = node.__stack[replaceIdx];
            if (en) en.name = f;
        } else if (!used(f)) {   // the backend skips duplicates anyway
            node.__stack.push(newEntry({ name: f }));
        }
        closePicker();
        node.__lzCommit();
    }

    function mark(i, scroll = true) {
        rows[hi]?.classList.remove("hi");
        hi = clamp(i, 0, Math.max(0, rows.length - 1));
        rows[hi]?.classList.add("hi");
        if (scroll) rows[hi]?.scrollIntoView({ block: "nearest" });
    }

    function draw() {
        // every space-separated word must appear somewhere in the path
        const words = norm(input.value).toLowerCase().split(/\s+/).filter(Boolean);
        visible = files.filter(f => words.every(w => norm(f).toLowerCase().includes(w)));
        list.textContent = "";
        rows = visible.map((f, i) => {
            const taken = replaceIdx == null && used(f);
            const row = h("div", "nglzp-it" + (taken ? " used" : ""), (taken ? "✓ " : "") + norm(f));
            row.title = norm(f);
            row.onmousemove = () => { if (hi !== i) mark(i, false); };
            row.onclick = () => pick(f);
            list.appendChild(row);
            return row;
        });
        if (!rows.length) list.appendChild(h("div", "nglzp-em", files.length ? "No matches" : "No LoRAs found in models/loras"));
        const at = !words.length && current ? visible.findIndex(f => norm(f) === norm(current)) : 0;
        hi = 0;
        mark(at < 0 ? 0 : at);
    }

    input.addEventListener("input", draw);
    input.addEventListener("keydown", (e) => {
        if (e.key === "ArrowDown") mark(hi + 1);
        else if (e.key === "ArrowUp") mark(hi - 1);
        else if (e.key === "Enter") { if (visible[hi]) pick(visible[hi]); }
        else if (e.key === "Escape") closePicker();
        else return;
        e.preventDefault();
    });
    const pd = (e) => { if (!el.contains(e.target)) closePicker(); };

    document.body.appendChild(el);
    draw();

    // size to the longest name once, so the box doesn't jump around while filtering
    el.style.width = Math.ceil(el.getBoundingClientRect().width) + 16 + "px";
    const r = el.getBoundingClientRect();
    const x = ev?.clientX ?? innerWidth / 2;
    const y = ev?.clientY ?? innerHeight / 3;
    el.style.left = Math.max(8, Math.min(x - 20, innerWidth - r.width - 8)) + "px";
    el.style.top = Math.max(8, Math.min(y + 8, innerHeight - r.height - 8)) + "px";
    mark(hi);
    input.focus({ preventScroll: true });
    setTimeout(() => { if (el.isConnected) addEventListener("pointerdown", pd, true); }, 0);

    _pop = {
        dispose() {
            removeEventListener("pointerdown", pd, true);
            el.remove();
        },
    };
}

function rowMenu(node, idx, ev) {
    const st = node.__stack || [];
    const en = st[idx];
    if (!en) return;
    const LM = window.LiteGraph;
    if (!LM?.ContextMenu) return;
    new LM.ContextMenu([
        { content: en.name || "LoRA", disabled: true },
        null,
        { content: en.on ? "⚫ Toggle Off" : "🟢 Toggle On", callback: () => { en.on = !en.on; node.__lzCommit(); } },
        { content: "⬆️ Move Up", disabled: idx <= 0, callback: () => { [st[idx - 1], st[idx]] = [st[idx], st[idx - 1]]; node.__lzCommit(); } },
        { content: "⬇️ Move Down", disabled: idx >= st.length - 1, callback: () => { [st[idx + 1], st[idx]] = [st[idx], st[idx + 1]]; node.__lzCommit(); } },
        null,
        { content: "🗑️ Remove", callback: () => { st.splice(idx, 1); node.__lzCommit(); } },
    ], { event: ev, title: "LORA" });
}


// ── node sizing: title + slots + panel height, always, automatically ───────

function syncHeight(node) {
    if (!node._nglz || !node.graph) return;
    const w = Math.max(MIN_W, node.size[0]);
    const hgt = node.computeSize()[1];
    if (Math.abs(node.size[1] - hgt) > 1 || node.size[0] !== w) node.setSize([w, hgt]);
    node.setDirtyCanvas(true, true);
}


// ── main build ─────────────────────────────────────────────────────────────

function buildDom(node) {
    teardownDom(node);
    injectCss();
    hideDataWidget(node);
    loadStack(node);

    const inner = h("div", "nglz-inner");
    guardPanel(inner);

    // follow the active ComfyUI theme
    const LG = window.LiteGraph || {};
    for (const [v, c] of [["--nz-bg", LG.WIDGET_BGCOLOR], ["--nz-line", LG.WIDGET_OUTLINE_COLOR],
        ["--nz-text", LG.WIDGET_TEXT_COLOR], ["--nz-dim", LG.WIDGET_SECONDARY_TEXT_COLOR]]) {
        if (c) inner.style.setProperty(v, c);
    }

    const cols = h("div", "nglz-cols");
    const all = h("div", "nglz-switch");
    all.title = "Toggle all";
    all.onclick = () => toggleAll(node);
    const list = h("div", "nglz-list");
    const add = h("button", "nglz-add", "＋ Add Lora");
    add.onclick = (ev) => openPicker(node, ev);
    inner.append(cols, list, add);

    const touch = () => { sync(node); node.setDirtyCanvas(true, true); };
    const commit = () => { sync(node); render(); node.setDirtyCanvas(true, true); };

    // Press on a name: a small movement starts a reorder, otherwise it stays a click.
    let dragged = false;
    function startDrag(e, row, idx) {
        if (e.button !== 0) return;
        dragged = false;
        const startY = e.clientY;
        const rows = [...list.children];
        let to = idx;
        const clear = () => rows.forEach(r => r.classList.remove("over-t", "over-b"));
        const mv = (ev) => {
            if (!dragged && Math.abs(ev.clientY - startY) < 4) return;
            dragged = true;
            row.classList.add("drag");
            clear();
            let at = rows.findIndex(r => { const b = r.getBoundingClientRect(); return ev.clientY < b.top + b.height / 2; });
            if (at < 0) at = rows.length;
            rows[Math.min(at, rows.length - 1)].classList.add(at === rows.length ? "over-b" : "over-t");
            to = at > idx ? at - 1 : at;
        };
        // capture phase: guardPanel stops these events from bubbling to window
        const up = () => {
            removeEventListener("pointermove", mv, true);
            removeEventListener("pointerup", up, true);
            removeEventListener("pointercancel", up, true);
            clear();
            row.classList.remove("drag");
            if (dragged && to !== idx) {
                const [m] = node.__stack.splice(idx, 1);
                node.__stack.splice(to, 0, m);
                commit();
            }
        };
        addEventListener("pointermove", mv, true);
        addEventListener("pointerup", up, true);
        addEventListener("pointercancel", up, true);
    }

    function renderRow(en, idx) {
        const row = h("div", "nglz-row" + (en.on ? "" : " off"));
        row.addEventListener("contextmenu", (e) => { e.preventDefault(); e.stopPropagation(); rowMenu(node, idx, e); });

        const sw = h("div", "nglz-switch" + (en.on ? " on" : ""));
        sw.onclick = () => { en.on = !en.on; commit(); };

        const missing = isMissing(en.name);
        const nm = h("span", "nglz-nm" + (missing ? " missing" : ""), norm(en.name));
        nm.title = en.name + (missing ? "\nMissing from models/loras: it will be skipped." : "")
            + "\nClick to swap · drag to reorder · right-click for more";
        nm.addEventListener("pointerdown", (e) => startDrag(e, row, idx));
        nm.onclick = (ev) => { if (!dragged) openPicker(node, ev, idx); };
        row.append(sw, nm);

        if (isSep(node)) {
            row.appendChild(new Bar(() => en.model, v => { en.model = v; }, touch).el);
            row.appendChild(new Bar(() => en.clip, v => { en.clip = v; }, touch).el);
        } else {
            row.appendChild(new Bar(() => en.model, v => { en.model = v; en.clip = v; }, touch).el);
        }
        return row;
    }

    function render() {
        const st = node.__stack || [];
        const on = st.filter(e => e.on).length;
        all.className = "nglz-switch" + (st.length && on === st.length ? " on" : on ? " mid" : "");

        cols.textContent = "";
        cols.append(all, h("span", null, "Toggle All"), h("span", "nglz-sp"));
        for (const t of (isSep(node) ? ["Model", "Clip"] : ["Strength"])) cols.appendChild(h("span", "nglz-cl", t));
        cols.style.display = st.length ? "" : "none";
        syncSlots(node);

        list.textContent = "";
        st.forEach((en, i) => list.appendChild(renderRow(en, i)));
        syncHeight(node);
    }

    // hooks other code (Live Panel, picker, menus) relies on
    node.__lzRender = render;
    node.__lzCommit = commit;

    // pick up Live Panel / script edits of lora_data
    const dw0 = dataW(node);
    if (dw0 && !dw0._lzCb) {
        dw0._lzCb = true;
        const prev = dw0.callback;
        dw0.callback = function () {
            const r = prev?.apply(this, arguments);
            try { pullFromWidget(node); } catch (e) { console.warn("[Nougan Lora] pull failed", e); }
            return r;
        };
    }

    // register as a real DOM widget — the frontend positions/zooms/clips it and the node's
    // height falls out of computeSize(), so no gap is possible.
    const dw = node.addDOMWidget(PANEL_WIDGET, "nglz-panel", inner, { hideOnZoom: false, serialize: false });
    dw.serializeValue = () => undefined;   // nothing to save; data lives in lora_data
    let lastH = 0;
    dw.computeSize = () => {
        const sh = inner.scrollHeight;
        if (sh > 4) lastH = sh;
        return [Math.max(MIN_W, node.size[0]), Math.max(30, (lastH || sh) + 6)];
    };
    const ro = new ResizeObserver(() => { if (inner.scrollHeight > 4) syncHeight(node); });
    ro.observe(inner);

    node._nglz = { inner, dw, ro };

    render();
    // learn which files exist so missing LoRAs get flagged
    loras().then(() => node.__lzRender?.());
}

function teardownDom(node) {
    const st = node._nglz;
    if (!st) return;
    try { st.ro?.disconnect(); } catch { }
    closePicker();
    if (st.dw && node.widgets) {
        // unregister from the frontend's dom-widget store, or a ghost of the old panel re-mounts
        try { st.dw.onRemove?.(); } catch { }
        const i = node.widgets.indexOf(st.dw);
        if (i >= 0) node.widgets.splice(i, 1);
    }
    st.inner.remove();
    node._nglz = null;
}


// ── extension ──────────────────────────────────────────────────────────────

app.registerExtension({
    name: "Nougan.LoraLoader",
    async setup() { console.log(`[Nougan.Lora] extension loaded — build ${BUILD}`); },

    async beforeRegisterNodeDef(nodeType, nodeData) {
        if (nodeData?.name !== NODE_NAME) return;

        const onNodeCreated = nodeType.prototype.onNodeCreated;
        nodeType.prototype.onNodeCreated = function () {
            onNodeCreated?.apply(this, arguments);
            this.size[0] = Math.max(this.size[0], MIN_W);
            this.properties = this.properties || {};
            if (!(PROP_SHOW in this.properties)) this.properties[PROP_SHOW] = MODE_SINGLE;
            try { buildDom(this); } catch (e) { console.warn("[Nougan Lora] UI build failed", e); }
        };

        const onConfigure = nodeType.prototype.onConfigure;
        nodeType.prototype.onConfigure = function () {
            onConfigure?.apply(this, arguments);
            try {
                buildDom(this);   // after properties + lora_data are restored
                sync(this);
            } catch (e) { console.warn("[Nougan Lora] onConfigure failed", e); }
        };

        const onRemoved = nodeType.prototype.onRemoved;
        nodeType.prototype.onRemoved = function () {
            teardownDom(this);
            onRemoved?.apply(this, arguments);
        };

        const onResize = nodeType.prototype.onResize;
        nodeType.prototype.onResize = function (size) {
            if (size[0] < MIN_W) size[0] = MIN_W;
            onResize?.apply(this, [size]);
        };

        // "Show Strengths" edited in the Properties panel
        const onPropertyChanged = nodeType.prototype.onPropertyChanged;
        nodeType.prototype.onPropertyChanged = function (name, value) {
            const r = onPropertyChanged?.apply(this, arguments);
            if (name === PROP_SHOW && this._nglz) setMode(this, value === MODE_SEPARATE);
            return r;
        };

        // cheap per-frame check: lora_data edited from outside (Live Panel, undo, script)
        const onDrawBackground = nodeType.prototype.onDrawBackground;
        nodeType.prototype.onDrawBackground = function () {
            onDrawBackground?.apply(this, arguments);
            if (!this._nglz) return;
            try { pullFromWidget(this); syncHeight(this); } catch { }
        };
    },

    // node right-click menu: strength mode + toggle all
    getNodeMenuItems(node) {
        try {
            if (!node || (node.comfyClass !== NODE_NAME && node.type !== NODE_NAME)) return [];
            const sep = isSep(node);
            return [
                null,
                { content: `${sep ? "✓ " : ""}LoRA strengths: separate Model & Clip`, callback: () => setMode(node, true) },
                { content: `${!sep ? "✓ " : ""}LoRA strengths: single`, callback: () => setMode(node, false) },
                { content: "Toggle all LoRAs on/off", callback: () => toggleAll(node) },
                { content: "Remove all LoRAs", callback: () => { node.__stack = []; node.__lzCommit?.(); } },
                null,
            ];
        } catch { return []; }
    },
});
