// Nougan Ultimate KSampler — frontend (unified node; also serves the legacy H3 name).
// Slim panel: one toolbar pill (status + progress), the preview, and opt-in graphs
// (σ/Δ, step time, audio spectrogram). Settings still at their defaults are tucked away
// behind ⋯. Preview stream is the same kj_preview_override one. No imports from KJNodes.
const { app } = window.comfyAPI.app;
const { api } = window.comfyAPI.api;

const NODE_NAMES = new Set(["NouganUltimateKSampler", "NouganH3KSampler"]);
const STYLE_ID = "ng-uk-stylesheet";
const GRAPH_PAD_X = 4;

console.log("[Nougan.UKS] extension loaded — build 2026-12-23a (unified node: cfg number, 0 = CFG-free)");

const CSS = `
.ng-uk-root{width:100%;height:100%;display:flex;flex-direction:column;gap:4px;overflow:hidden;box-sizing:border-box;
  font:12px Arial,sans-serif;color:var(--input-text,#ddd);user-select:none}
.ng-uk-tools{flex:0 0 22px;display:flex;gap:4px}
.ng-uk-bar,.ng-uk-btn{height:22px;box-sizing:border-box;border-radius:11px;
  background:var(--comfy-input-bg,#222);border:1px solid var(--border-color,#666)}
.ng-uk-bar{position:relative;flex:1;min-width:0;overflow:hidden}
.ng-uk-bar-fill{position:absolute;inset:0 auto 0 0;width:0;opacity:.35;transition:width .15s}
.ng-uk-bar-row{position:relative;display:flex;justify-content:space-between;gap:6px;padding:0 9px;line-height:20px;white-space:nowrap}
.ng-uk-bar-row span:first-child{overflow:hidden;text-overflow:ellipsis}
.ng-uk-btn{flex:none;min-width:26px;padding:0 6px;color:var(--descrip-text,#999);font:12px Arial,sans-serif;cursor:pointer}
.ng-uk-btn.ng-uk-on{color:var(--input-text,#fff);border-color:#89b}
.ng-uk-image-area{flex:1 1 auto;min-height:80px;position:relative;overflow:hidden;background:rgba(0,0,0,.3);border-radius:6px}
.ng-uk-img{position:absolute;inset:0;width:100%;height:100%;object-fit:contain;image-rendering:pixelated;display:block}
img.ng-uk-img:not([src]){visibility:hidden}
.ng-uk-placeholder{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;color:var(--descrip-text,#777);pointer-events:none}
.ng-uk-scrub{position:absolute;left:0;right:0;bottom:0;height:4px;background:rgba(0,0,0,.5);cursor:pointer;z-index:5}
.ng-uk-scrub:hover{height:8px}
.ng-uk-scrub-fill{height:100%;width:0;background:#89b;pointer-events:none}
.ng-uk-scrub.ng-uk-paused .ng-uk-scrub-fill{background:#777}
.ng-uk-panel-grip{flex:0 0 5px;cursor:ns-resize}
.ng-uk-panel{flex:0 0 auto;height:140px;min-height:60px;display:flex;flex-direction:column;overflow:hidden;
  background:rgba(0,0,0,.2);border-radius:6px;font-size:10px}
.ng-uk-panel-header,.ng-uk-graph-head{flex:0 0 auto;display:flex;justify-content:space-between;gap:4px;padding:2px 6px;color:var(--descrip-text,#999)}
.ng-uk-graphs-grid{display:flex;gap:4px;flex:1 1 auto;min-height:0}
.ng-uk-graph-cell{flex:1 1 0;min-width:0;display:flex;flex-direction:column}
.ng-uk-graph-canvas{flex:1 1 auto;min-height:0;width:100%;display:block}
.ng-uk-graph-value{flex:1;text-align:right;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ng-uk-spec{flex:0 0 auto}
.ng-uk-spec-canvas{display:block;width:100%;height:36px}
.ng-uk-root.ng-uk-nographs .ng-uk-panel,.ng-uk-root.ng-uk-nographs .ng-uk-panel-grip,
.ng-uk-root.ng-uk-collapsed .ng-uk-image-area,.ng-uk-root.ng-uk-collapsed .ng-uk-panel,
.ng-uk-root.ng-uk-collapsed .ng-uk-panel-grip{display:none}
.ng-uk-help{position:fixed;z-index:10000;max-width:320px;background:var(--comfy-menu-bg,#222);border:1px solid var(--border-color,#666);
  border-radius:6px;color:var(--input-text,#ccc);font:11px/1.5 Arial,sans-serif;padding:10px 12px;white-space:pre-wrap}
.ng-uk-help-title{font-weight:bold;margin-bottom:5px}
`;

// hidden behind ⋯ while they sit at these values
const ADVANCED = {
    steps_to_run: -1, eta: 0.5, sampler_mode: "standard", bongmath: true, decode: true, tiled_decode: false,
    preview_fps: 12, preview: true, preview_max_res: 1024, preview_frames: 1, preview_jpeg_quality: 80,
    preview_tiny_vae: "none",
};

function ensureStyles() {
    if (document.getElementById(STYLE_ID)) return;
    const s = document.createElement("style");
    s.id = STYLE_ID;
    s.textContent = CSS;
    document.head.appendChild(s);
}

// ---------- helpers (self-contained replacements for KJNodes' utility.js) ----------
function chainCallback(obj, name, fn) {
    const orig = obj[name];
    obj[name] = function (...args) {
        const r = orig ? orig.apply(this, args) : undefined;
        const r2 = fn.apply(this, args);
        return r !== undefined ? r : r2;
    };
}

function addMiddleClickPan(root) {
    root.addEventListener("pointerdown", (e) => {
        if (e.button !== 1) return;
        const ds = app.canvas?.ds;
        if (!ds) return;
        e.preventDefault();
        e.stopPropagation();
        const sx = e.clientX, sy = e.clientY, ox = ds.offset[0], oy = ds.offset[1];
        const move = (ev) => {
            ds.offset[0] = ox + (ev.clientX - sx) / ds.scale;
            ds.offset[1] = oy + (ev.clientY - sy) / ds.scale;
            app.canvas.setDirty(true, true);
        };
        const up = () => {
            window.removeEventListener("pointermove", move);
            window.removeEventListener("pointerup", up);
        };
        window.addEventListener("pointermove", move);
        window.addEventListener("pointerup", up);
    });
}

function addWheelPassthrough(root) {
    // let the canvas zoom while the cursor is over the panel
    root.addEventListener("wheel", (e) => {
        try {
            e.preventDefault();
            app.canvas?.processMouseWheel?.(e);
        } catch { /* best effort */ }
    }, { passive: false });
}

function fmt(n, d) { return Number.isFinite(n) ? n.toFixed(d) : "—"; }

function el(tag, className, parent) {
    const e = document.createElement(tag);
    if (className) e.className = className;
    if (parent) parent.appendChild(e);
    return e;
}

function b64ToBlob(b64, mime) {
    const bin = atob(b64);
    const arr = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
    return new Blob([arr], { type: mime });
}

function syncCanvasDPR(canvas) {
    const dpr = window.devicePixelRatio || 1;
    const cssW = canvas.clientWidth || canvas.width;
    const cssH = canvas.clientHeight || canvas.height;
    if (canvas.width !== Math.round(cssW * dpr) || canvas.height !== Math.round(cssH * dpr)) {
        canvas.width = Math.round(cssW * dpr);
        canvas.height = Math.round(cssH * dpr);
    }
    const ctx = canvas.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { ctx, W: cssW, H: cssH };
}

function drawGridlines(ctx, W, H, padX, padY) {
    ctx.strokeStyle = "#1e1e1e";
    ctx.lineWidth = 1;
    for (let g = 1; g < 4; g++) {
        const y = Math.round(padY + (g / 4) * (H - 2 * padY)) + 0.5;
        ctx.beginPath();
        ctx.moveTo(padX, y);
        ctx.lineTo(W - padX, y);
        ctx.stroke();
    }
}

function drawSigmaDeltaGraph(canvas, sigmas, deltas, step, totalSteps, hoverStep, dbCurve, lockedStep) {
    if (!canvas.clientWidth) return;
    const { ctx, W, H } = syncCanvasDPR(canvas);
    const padX = GRAPH_PAD_X, padY = 3;
    const iW = W - 2 * padX, iH = H - 2 * padY;
    ctx.clearRect(0, 0, W, H);
    drawGridlines(ctx, W, H, padX, padY);
    const n = sigmas?.length || 0;
    const xSteps = Math.max(totalSteps || n, n, deltas?.length || 0);
    const xAt = i => padX + (i / Math.max(1, xSteps - 1)) * iW;
    let sYAt = null;
    if (n > 1) {
        let sMax = -Infinity, sMin = Infinity;
        for (const s of sigmas) { if (s > sMax) sMax = s; if (s < sMin) sMin = s; }
        if (sMin > 0) sMin = 0;
        const sRange = Math.max(sMax - sMin, 1e-6);
        sYAt = v => padY + (1 - (v - sMin) / sRange) * iH;
        ctx.strokeStyle = "rgba(208,208,208,0.55)";
        ctx.lineWidth = 1;
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        for (let i = 0; i < n; i++) {
            const px = padX + (i / (n - 1)) * iW;
            const py = sYAt(sigmas[i]);
            if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
        }
        ctx.stroke();
        ctx.setLineDash([]);
        const i = Math.max(0, Math.min(n - 1, step));
        ctx.fillStyle = "#d0d0d0";
        ctx.beginPath();
        ctx.arc(padX + (i / Math.max(1, n - 1)) * iW, sYAt(sigmas[i]), 2.5, 0, Math.PI * 2);
        ctx.fill();
    }
    let dYAt = null;
    if (deltas && deltas.length >= 1) {
        let dMax = -Infinity;
        for (const v of deltas) if (Number.isFinite(v) && v > dMax) dMax = v;
        const dRange = Math.max(dMax, 1e-6);
        dYAt = v => padY + (1 - v / dRange) * iH;
        ctx.beginPath();
        ctx.moveTo(xAt(0), H - padY);
        ctx.lineTo(xAt(0), dYAt(deltas[0]));
        for (let i = 0; i < deltas.length; i++) ctx.lineTo(xAt(i + 1), dYAt(deltas[i]));
        ctx.lineTo(xAt(deltas.length), H - padY);
        ctx.closePath();
        ctx.fillStyle = "rgba(230,126,34,0.15)";
        ctx.fill();
        ctx.strokeStyle = "#e67e22";
        ctx.lineWidth = 1.3;
        if (deltas.length === 1) {
            ctx.fillStyle = "#e67e22";
            ctx.beginPath();
            ctx.arc(xAt(1), dYAt(deltas[0]), 2, 0, Math.PI * 2);
            ctx.fill();
        } else {
            ctx.beginPath();
            for (let i = 0; i < deltas.length; i++) {
                const px = xAt(i + 1), py = dYAt(deltas[i]);
                if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
            }
            ctx.stroke();
        }
    }
    if (Array.isArray(dbCurve) && dbCurve.length > 1) {
        let dbMaxAbs = 0;
        for (const v of dbCurve) if (Number.isFinite(v) && Math.abs(v) > dbMaxAbs) dbMaxAbs = Math.abs(v);
        const dbXAt = i => padX + (i / Math.max(1, dbCurve.length - 1)) * iW;
        const baselineY = H - padY - 0.5;
        const isActive = v => Number.isFinite(v);
        ctx.strokeStyle = "rgba(120,200,220,0.25)";
        ctx.lineWidth = 1;
        ctx.beginPath();
        let inactiveOpen = false;
        for (let i = 0; i < dbCurve.length; i++) {
            if (!isActive(dbCurve[i])) {
                if (!inactiveOpen) { ctx.moveTo(dbXAt(i), baselineY); inactiveOpen = true; }
                else ctx.lineTo(dbXAt(i), baselineY);
            } else inactiveOpen = false;
        }
        ctx.stroke();
        if (dbMaxAbs > 1e-9) {
            const dbYAt = v => padY + (1 - Math.abs(v) / dbMaxAbs) * iH;
            ctx.strokeStyle = "rgba(120,200,220,0.85)";
            ctx.fillStyle = "rgba(120,200,220,0.85)";
            ctx.lineWidth = 1.2;
            ctx.beginPath();
            let segStart = -1;
            for (let i = 0; i <= dbCurve.length; i++) {
                const v = i < dbCurve.length ? dbCurve[i] : null;
                if (isActive(v)) {
                    if (segStart < 0) { segStart = i; ctx.moveTo(dbXAt(i), dbYAt(v)); }
                    else ctx.lineTo(dbXAt(i), dbYAt(v));
                } else if (segStart >= 0) {
                    if (i - segStart === 1) ctx.fillRect(dbXAt(segStart) - 1, dbYAt(dbCurve[segStart]) - 1, 2, 2);
                    segStart = -1;
                }
            }
            ctx.stroke();
        }
    }
    if (lockedStep != null && lockedStep >= 0 && lockedStep < xSteps) {
        const lx = xAt(lockedStep) + 0.5;
        ctx.strokeStyle = "rgba(245,200,60,0.9)";
        ctx.lineWidth = 1.2;
        ctx.setLineDash([4, 2]);
        ctx.beginPath();
        ctx.moveTo(lx, padY);
        ctx.lineTo(lx, H - padY);
        ctx.stroke();
        ctx.setLineDash([]);
    }
    if (hoverStep != null && hoverStep >= 0 && hoverStep < xSteps) {
        const hx = xAt(hoverStep) + 0.5;
        ctx.strokeStyle = "rgba(208,208,208,0.5)";
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(hx, padY);
        ctx.lineTo(hx, H - padY);
        ctx.stroke();
        if (sYAt && hoverStep < n) {
            ctx.fillStyle = "#d0d0d0";
            ctx.beginPath();
            ctx.arc(hx - 0.5, sYAt(sigmas[hoverStep]), 2.5, 0, Math.PI * 2);
            ctx.fill();
        }
        if (dYAt && hoverStep >= 1 && (hoverStep - 1) < deltas.length) {
            ctx.fillStyle = "#e67e22";
            ctx.beginPath();
            ctx.arc(hx - 0.5, dYAt(deltas[hoverStep - 1]), 2.5, 0, Math.PI * 2);
            ctx.fill();
        }
    }
}

function drawLineGraph(canvas, values, totalSteps) {
    if (!canvas.clientWidth) return;
    const { ctx, W, H } = syncCanvasDPR(canvas);
    const padX = GRAPH_PAD_X, padY = 3;
    const iW = W - 2 * padX, iH = H - 2 * padY;
    ctx.clearRect(0, 0, W, H);
    drawGridlines(ctx, W, H, padX, padY);
    if (!values || values.length < 1) return;
    let vMax = -Infinity, vMin = Infinity;
    for (const v of values) { if (v > vMax) vMax = v; if (v < vMin) vMin = v; }
    if (vMin > 0) vMin = 0;
    const vRange = Math.max(vMax - vMin, 1e-6);
    const xSteps = Math.max(totalSteps || values.length, values.length);
    const px = i => padX + (i / Math.max(1, xSteps - 1)) * iW;
    const py = v => padY + (1 - (v - vMin) / vRange) * iH;
    ctx.beginPath();
    ctx.moveTo(padX, H - padY);
    for (let i = 0; i < values.length; i++) ctx.lineTo(px(i), py(values[i]));
    ctx.lineTo(px(values.length - 1), H - padY);
    ctx.closePath();
    ctx.fillStyle = "rgba(230,126,34,0.15)";
    ctx.fill();
    ctx.strokeStyle = "#e67e22";
    ctx.lineWidth = 1.3;
    ctx.beginPath();
    for (let i = 0; i < values.length; i++) {
        if (i === 0) ctx.moveTo(px(i), py(values[i])); else ctx.lineTo(px(i), py(values[i]));
    }
    ctx.stroke();
}

// ---------- progress pill ----------
const PHASE_COLORS = { idle: "#777", sampling: "#89b", decoding: "#7ac", done: "#6a8" };

function createProgressBar(parent) {
    const wrap = el("div", "ng-uk-bar", parent);
    const fill = el("div", "ng-uk-bar-fill", wrap);
    const row = el("div", "ng-uk-bar-row", wrap);
    const left = el("span", "", row);
    const right = el("span", "", row);
    left.textContent = "idle";
    let phase = "idle";
    const width = (p) => { fill.style.width = `${Math.max(0, Math.min(1, p)) * 100}%`; };
    return {
        set(value, max) { if (max > 0) width(value / max); },
        phase(name) {
            if (!PHASE_COLORS[name]) return;
            phase = name;
            fill.style.background = PHASE_COLORS[name];
            if (name === "idle") width(0);
            if (name === "decoding" || name === "done") width(1);
        },
        text(l, r) { left.textContent = l; right.textContent = r ?? ""; wrap.title = `${l} ${r ?? ""}`; },
        get current() { return phase; },
    };
}

// ---------- id matching (subgraph-safe) ----------
// Backend events tag nodes inside subgraphs by colon path ("140:230") while the frontend
// node's id is the local one ("230"). Match exactly, or by trailing segment.
function ngIdMatches(eventId, nodeId) {
    if (eventId == null || nodeId == null) return false;
    const a = String(eventId), b = String(nodeId);
    return a === b || a.endsWith(":" + b) || b.endsWith(":" + a);
}

// Events may carry several id spellings (display id, raw colon path, local id) — any match wins.
function ngMatchesAny(eventIds, node) {
    for (const eid of eventIds) {
        if (eid == null) continue;
        if (ngIdMatches(eid, node._ngSource ?? node.id) || ngIdMatches(eid, node.id)) return true;
    }
    return false;
}

// ---------- progress routing (independent of KJNodes so the bar works with the default preview too) ----------
const bars = new Set();
function forBars(detailNodes, fn) {
    const ids = Array.isArray(detailNodes) ? detailNodes : [detailNodes];
    const open = ids.every((i) => i == null);
    for (const n of [...bars]) {
        if (!n.graph) { bars.delete(n); continue; }
        if (open || ngMatchesAny(ids, n)) fn(n);
    }
}

api.addEventListener("execution_start", () => {
    console.log("[Nougan.UKS] execution_start — bars:", bars.size, "mirrors:", mirrors.size);
    for (const n of bars) { n._ngBar?.phase("idle"); n._ngBar?.text("queued", ""); }
});

api.addEventListener("progress", (e) => {
    const d = e.detail || {};
    forBars([d.node, d.display_node_id, d.real_node_id], (n) => {
        const bar = n._ngBar;
        if (!bar || bar.current === "decoding" || bar.current === "done") return;
        if (bar.current !== "sampling") bar.phase("sampling");
        bar.set(d.value, d.max);
        const pct = d.max > 0 ? Math.round((100 * d.value) / d.max) : 0;
        bar.text(`sampling ${d.value}/${d.max}`, `${pct}%`);
    });
});

api.addEventListener("nougan_uk_phase", (e) => {
    const d = e.detail || {};
    console.log("[Nougan.UKS] nougan_uk_phase:", d.node, d.node_raw ?? "", d.phase);
    forBars([d.node, d.node_raw], (n) => {
        const bar = n._ngBar;
        if (!bar) return;
        bar.phase(d.phase);
        if (d.phase === "sampling") { bar.set(0, 1); bar.text("sampling…", "0%"); }
        if (d.phase === "decoding") bar.text("decoding", "…");
        if (d.phase === "done") bar.text("done", "100%");
    });
});

// ---------- event routing ----------
const mirrors = new Set();
const lastInit = new Map();   // source node_id -> step-0 payload (sigmas etc., image stripped)

api.addEventListener("kj_preview_override", (e) => {
    const data = e.detail;
    if (!data) return;
    const ids = [data.node_id, data.node, data.node_raw, data.node_local]
        .filter((v) => v != null).map(String);
    if (!ids.length) return;
    const id = ids[0];
    console.log("[Nougan.UKS] kj_preview_override: node_id=", data.node_id,
        "step=", data.step, "mirrors=", [...mirrors].map((m) => `${m.id}→${m._ngSource}`).join(", ") || "(none)");
    if (data.step === 0 && Array.isArray(data.sigmas)) {
        const { image, ...init } = data;
        for (const k of ids) lastInit.set(k, init);
    }
    for (const m of [...mirrors]) {
        if (!m.graph) { mirrors.delete(m); continue; }                 // node removed
        if (!ngMatchesAny(ids, m)) continue;                           // bound to a different preview
        if (m._ngSeen !== id) {                                        // new source (or joined mid-run)
            m._ngSeen = id;
            m._ngSetLabel?.(id);
            const init = lastInit.get(id);
            if (init && data.step !== 0) m._ngHandler?.(init);         // replay sigmas for the graph
        }
        m._ngHandler?.(data);
    }
});

// ---------- the node ----------
app.registerExtension({
    name: "Nougan.UltimateKSampler",
    async beforeRegisterNodeDef(nodeType, nodeData) {
        if (!NODE_NAMES.has(nodeData?.name)) return;

        chainCallback(nodeType.prototype, "onNodeCreated", function () {
            ensureStyles();
            const node = this;
            const root = el("div", "ng-uk-root");

            const tools = el("div", "ng-uk-tools", root);
            node._ngBar = createProgressBar(tools);
            const toolButton = (text, title) => {
                const b = el("button", "ng-uk-btn", tools);
                b.textContent = text;
                b.title = title;
                b.addEventListener("pointerdown", (ev) => ev.stopPropagation());
                b.addEventListener("mousedown", (ev) => ev.stopPropagation());
                return b;
            };
            const audioBtn = toolButton("🔇", "Toggle preview audio");
            const graphBtn = toolButton("📈", "Show / hide graphs");
            const moreBtn = toolButton("⋯", "Show / hide all settings");
            const collapseBtn = toolButton("▾", "Hide preview");
            const imageArea = el("div", "ng-uk-image-area", root);

            let previewCollapsed = false;
            let expandedNodeH = null;
            function collapsedHeight() {
                // widgets + title + the slim titlebar; computeSize honours the widget's getMinHeight
                try {
                    const h = node.computeSize?.()?.[1];
                    if (Number.isFinite(h) && h > 40 && (expandedNodeH == null || h < expandedNodeH - 20)) return h;
                } catch {}
                return 60 + (node.widgets?.filter((w) => !w.hidden).length ?? 0) * 24;
            }
            function applyCollapse(restoreSize = true) {
                // class on the ROOT: image area, graphs panel and progress bar all hide
                root.classList.toggle("ng-uk-collapsed", previewCollapsed);
                collapseBtn.textContent = previewCollapsed ? "▸" : "▾";
                collapseBtn.title = previewCollapsed ? "Show preview" : "Hide preview";
                node.properties.ngUkPreviewCollapsed = previewCollapsed;
                if (restoreSize) {
                    if (previewCollapsed) {
                        expandedNodeH = node.size?.[1] ?? null;
                        node.setSize([node.size[0], collapsedHeight()]);
                    } else {
                        node.setSize([node.size[0], Math.max(expandedNodeH ?? 0, node.computeSize()[1])]);
                        expandedNodeH = null;
                    }
                }
                node.graph?.change?.();
            }
            collapseBtn.addEventListener("click", (ev) => {
                ev.preventDefault(); ev.stopPropagation();
                previewCollapsed = !previewCollapsed;
                applyCollapse(true);
            });

            // double-buffered <img>
            const imgA = el("img", "ng-uk-img", imageArea);
            const imgB = el("img", "ng-uk-img", imageArea);
            imgA.draggable = false; imgB.draggable = false;
            imgB.style.opacity = "0";
            let visibleImg = imgA, pendingImg = imgB;

            // animated WebP: ImageDecoder -> VideoFrame[] -> canvas
            const videoCanvas = el("canvas", "ng-uk-img", imageArea);
            videoCanvas.style.opacity = "0";
            const videoCtx = videoCanvas.getContext("2d");

            // MP4: double-buffered <video>
            function mkVideo() {
                const v = el("video", "ng-uk-img", imageArea);
                v.style.opacity = "0";
                v.muted = true;
                v.playsInline = true;
                v.loop = true;
                v.autoplay = true;
                v.disablePictureInPicture = true;
                return v;
            }
            let visibleVideo = mkVideo(), pendingVideo = mkVideo();

            const placeholder = el("div", "ng-uk-placeholder", imageArea);
            placeholder.textContent = "waiting for sample…";
            const scrubBar = el("div", "ng-uk-scrub", imageArea);
            const scrubFill = el("div", "ng-uk-scrub-fill", scrubBar);
            scrubBar.style.display = "none";

            const grip = el("div", "ng-uk-panel-grip", root);
            grip.title = "Drag to resize panel";
            const panel = el("div", "ng-uk-panel", root);
            const header = el("div", "ng-uk-panel-header", panel);
            const headerLeft = el("span", "ng-uk-header-left", header);
            const headerTitle = el("span", "ng-uk-panel-title", headerLeft);
            headerTitle.textContent = "Preview";
            let audioMuted = true;
            audioBtn.style.display = "none";
            const headerSummary = el("span", "ng-uk-panel-summary", header);
            headerSummary.textContent = "idle";

            node.properties = node.properties || {};
            if (typeof node.properties.ngUkPanelH === "number") panel.style.height = node.properties.ngUkPanelH + "px";

            grip.addEventListener("mousedown", (e) => {
                if (e.button !== 0) return;
                e.preventDefault();
                e.stopPropagation();
                const startY = e.clientY, startH = panel.offsetHeight;
                const move = (ev) => {
                    const scale = app.canvas?.ds?.scale || 1;
                    const dy = (ev.clientY - startY) / scale;
                    const maxH = Math.max(60, root.getBoundingClientRect().height / scale - 80);
                    panel.style.height = Math.max(60, Math.min(maxH, startH - dy)) + "px";
                };
                const up = () => {
                    document.removeEventListener("mousemove", move);
                    document.removeEventListener("mouseup", up);
                    node.properties.ngUkPanelH = panel.offsetHeight;
                    node.graph?.change?.();
                };
                document.addEventListener("mousemove", move);
                document.addEventListener("mouseup", up);
            });

            let showAll = false;
            // apply a layout change and grow / shrink the node by exactly that much
            const resizeBy = (change) => {
                const before = node.computeSize()[1];
                change();
                node.setSize([node.size[0], node.size[1] + node.computeSize()[1] - before]);
                node.graph?.setDirtyCanvas?.(true, true);
            };
            const applyGraphs = () => {
                root.classList.toggle("ng-uk-nographs", !node.properties.ngUkGraphs);
                graphBtn.classList.toggle("ng-uk-on", !!node.properties.ngUkGraphs);
            };
            applyGraphs();
            graphBtn.addEventListener("click", (ev) => {
                ev.stopPropagation();
                resizeBy(() => { node.properties.ngUkGraphs = !node.properties.ngUkGraphs; applyGraphs(); });
                requestAnimationFrame(() => redrawGraphs());
                node.graph?.change?.();
            });
            moreBtn.addEventListener("click", (ev) => {
                ev.stopPropagation();
                resizeBy(() => {
                    showAll = !showAll;
                    moreBtn.classList.toggle("ng-uk-on", showAll);
                    applyWidgetVisibility();
                });
            });

            chainCallback(node, "onConfigure", function () {
                applyGraphs();
                if (typeof node.properties?.ngUkPanelH === "number") panel.style.height = node.properties.ngUkPanelH + "px";
                if (node.properties?.ngUkPreviewCollapsed) {
                    previewCollapsed = true;
                    applyCollapse(false);   // visual state only; saved node size is already correct
                }
                refreshInputWidgets();
            });

            // ---------- wired inputs replace fallback widgets ----------
            // sampler -> hides sampler_name; noise -> hides seed; guider -> hides cfg
            // (a wired guider owns guidance). Values are kept (serialization untouched),
            // only hidden. scheduler/steps/denoise are NEVER hidden: a wired sigmas input
            // wins over them (the backend logs a line saying so), but the fallback
            // schedule stays visible and editable.
            const WIDGET_INPUT_MAP = [
                ["sampler", ["sampler_name"]],
                ["noise", ["seed"]],
                ["guider", ["cfg"]],
            ];
            const inputConnected = (name) => {
                const slot = node.inputs?.find((i) => i?.name === name);
                return !!slot && slot.link != null;
            };
            const setWidgetHidden = (name, hide) => {
                const w = node.widgets?.find((x) => x.name === name);
                if (!w) return false;
                if (hide) {
                    if (w._ngUkHidden) return false;
                    w._ngUkHidden = true;
                    w._ngUkOrigCompute = w.computeSize;
                    w.computeSize = () => [0, -4];   // litegraph collapse
                    w.hidden = true;                  // new-frontend flag
                    return true;
                }
                if (!w._ngUkHidden) return false;
                w._ngUkHidden = false;
                w.computeSize = w._ngUkOrigCompute;
                w.hidden = false;
                return true;
            };
            function applyWidgetVisibility() {
                let changed = false;
                const replaced = new Set(WIDGET_INPUT_MAP.filter(([i]) => inputConnected(i)).flatMap(([, names]) => names));
                for (const w of node.widgets || []) {
                    const linked = node.inputs?.some((i) => i.widget?.name === w.name && i.link != null);
                    const tucked = !showAll && !linked && w.name in ADVANCED && w.value === ADVANCED[w.name];
                    changed = setWidgetHidden(w.name, replaced.has(w.name) || tucked) || changed;
                }
                return changed;
            }
            function refreshInputWidgets() {
                if (applyWidgetVisibility() && !previewCollapsed) {
                    const min = node.computeSize();           // grow if widgets came back; never shrink the user's size
                    if (node.size[1] < min[1]) node.setSize([node.size[0], min[1]]);
                    node.graph?.setDirtyCanvas?.(true, true);
                }
            }
            chainCallback(node, "onConnectionsChange", function () {
                refreshInputWidgets();
            });
            refreshInputWidgets();

            const grid = el("div", "ng-uk-graphs-grid", panel);
            function makeCell(labelText) {
                const cell = el("div", "ng-uk-graph-cell", grid);
                const head = el("div", "ng-uk-graph-head", cell);
                const lbl = el("span", "ng-uk-graph-label", head);
                lbl.textContent = labelText;
                const valEl = el("span", "ng-uk-graph-value", head);
                const canvas = el("canvas", "ng-uk-graph-canvas", cell);
                return { canvas, valEl, lbl };
            }
            const sdRow = makeCell("σ / Δ");
            const timeRow = makeCell("step time (ms)");

            const specWrap = el("div", "ng-uk-spec", panel);
            const specHead = el("div", "ng-uk-graph-head", specWrap);
            el("span", "ng-uk-graph-label", specHead).textContent = "audio spectrogram";
            const specCanvas = el("canvas", "ng-uk-spec-canvas", specWrap);
            specWrap.style.display = "none";
            let specShown = false, specBumped = false, specRun = 0, specDrawKey = null;
            const stepSpecImgs = [], stepHasAudio = [], stepFps = [];

            // ---- per-run state ----
            let hoverStep = null, lockedStep = null, lastCurrentStep = -1;
            const history = { stepMs: [], delta: [] };
            let cachedSigmas = null, cachedDbCurve = null, totalSteps = 0;
            const stepBlobUrls = [], stepVideoFrames = [], stepMp4Urls = [];
            let liveBlobUrl = null, liveMp4Url = null;
            let playbackStartMs = null, videoRafId = null, currentMp4Url = null;
            let timeUnitSeconds = false;
            let lastStepMs = null, lastAvgStepMs = null, lastTotal = null, lastStep = null, lastW = null, lastH = null;
            let isPaused = false, pauseAtMs = 0, bakedFps = null;

            function applyMute() {
                visibleVideo.muted = audioMuted;
                pendingVideo.muted = true;
                audioBtn.textContent = audioMuted ? "🔇" : "🔊";
                audioBtn.classList.toggle("ng-uk-on", !audioMuted);
            }
            audioBtn.addEventListener("mousedown", (ev) => ev.stopPropagation());
            audioBtn.addEventListener("click", (ev) => {
                ev.preventDefault();
                ev.stopPropagation();
                audioMuted = !audioMuted;
                applyMute();
                if (!audioMuted && !isPaused) visibleVideo.play().catch(() => {});
            });

            // mirror's own preview_fps widget
            const fpsWidget = node.widgets?.find(w => w.name === "preview_fps");
            function currentFps() {
                const v = +fpsWidget?.value;
                return Number.isFinite(v) && v > 0 ? v : 12;
            }
            function activeStepIdx() {
                if (lockedStep != null) return lockedStep;
                if (hoverStep != null) return hoverStep;
                return lastCurrentStep;
            }
            function elapsedMs() {
                if (playbackStartMs == null) return 0;
                return (isPaused ? pauseAtMs : performance.now()) - playbackStartMs;
            }
            function mp4Active() {
                return currentMp4Url != null && Number.isFinite(visibleVideo.duration) && visibleVideo.duration > 0;
            }
            function clipDurationMs() {
                if (mp4Active()) return visibleVideo.duration * 1000;
                const v = stepVideoFrames[activeStepIdx()];
                if (v && v.frames.length > 1) return v.frames.length * (1000 / currentFps());
                return 0;
            }
            function getProgress() {
                if (mp4Active()) return visibleVideo.currentTime / visibleVideo.duration;
                const dur = clipDurationMs();
                if (dur <= 0 || playbackStartMs == null) return 0;
                return (elapsedMs() % dur) / dur;
            }
            function setProgress(pos) {
                pos = Math.max(0, Math.min(1, pos));
                const dur = clipDurationMs();
                if (dur <= 0) return;
                const ref = isPaused ? pauseAtMs : performance.now();
                if (playbackStartMs == null) playbackStartMs = ref;
                playbackStartMs = ref - pos * dur;
                if (mp4Active()) visibleVideo.currentTime = pos * visibleVideo.duration;
            }
            function togglePause() {
                const willPause = !isPaused;
                if (mp4Active()) {
                    if (willPause) visibleVideo.pause(); else visibleVideo.play().catch(() => {});
                }
                if (willPause) {
                    pauseAtMs = performance.now();
                    isPaused = true;
                } else {
                    if (playbackStartMs != null) playbackStartMs += performance.now() - pauseAtMs;
                    isPaused = false;
                }
                scrubBar.classList.toggle("ng-uk-paused", isPaused);
            }

            // ---- spectrogram ----
            function drawSpec(force) {
                const idx = activeStepIdx();
                const im = stepSpecImgs[idx] || stepSpecImgs[lastCurrentStep];
                if (!im || !specCanvas.clientWidth) return;
                const W = specCanvas.clientWidth || specCanvas.width;
                const px = clipDurationMs() > 0 ? Math.round(getProgress() * W) : -1;
                const key = im.src.length + ":" + idx + ":" + px + ":" + W;
                if (!force && key === specDrawKey) return;
                specDrawKey = key;
                const { ctx, H } = syncCanvasDPR(specCanvas);
                ctx.clearRect(0, 0, W, H);
                ctx.imageSmoothingEnabled = true;
                ctx.drawImage(im, 0, 0, W, H);
                if (px >= 0) {
                    ctx.strokeStyle = "rgba(255,255,255,0.85)";
                    ctx.lineWidth = 1;
                    ctx.beginPath();
                    ctx.moveTo(px + 0.5, 0);
                    ctx.lineTo(px + 0.5, H);
                    ctx.stroke();
                }
            }
            function setStepSpec(stepIdx, b64) {
                const run = specRun;
                const im = new Image();
                im.onload = () => {
                    if (run !== specRun) return;
                    stepSpecImgs[stepIdx] = im;
                    if (!specShown) {
                        specShown = true;
                        specWrap.style.display = "";
                        if (!specBumped && panel.offsetHeight && typeof node.properties?.ngUkPanelH !== "number") {
                            specBumped = true;
                            panel.style.height = (panel.offsetHeight + 60) + "px";
                        }
                    }
                    drawSpec(true);
                };
                im.src = "data:image/png;base64," + b64;
            }
            function resetSpec() {
                specRun++;
                stepSpecImgs.length = 0;
                stepHasAudio.length = 0;
                stepFps.length = 0;
                specShown = false;
                specDrawKey = null;
                specWrap.style.display = "none";
                audioBtn.style.display = "none";
            }

            // ---- time / header ----
            function fmtTime(ms) {
                if (ms == null || !Number.isFinite(ms)) return "—";
                return timeUnitSeconds ? `${(ms / 1000).toFixed(2)}s` : `${ms.toFixed(0)}ms`;
            }
            function stepTimeForDisplay() {
                let idx = lastCurrentStep;
                if (hoverStep != null) idx = hoverStep;
                else if (lockedStep != null) idx = lockedStep;
                const t = idx - 1;
                return (t >= 0 && t < history.stepMs.length) ? history.stepMs[t] : null;
            }
            function renderTime() {
                timeRow.lbl.textContent = timeUnitSeconds ? "step time (s)" : "step time (ms)";
                timeRow.valEl.textContent = fmtTime(stepTimeForDisplay());
                if (lastAvgStepMs != null && lastTotal != null && lastStep != null) {
                    const eta = Math.max(0, lastTotal - lastStep) * lastAvgStepMs / 1000;
                    const avgTxt = timeUnitSeconds
                        ? `${(lastAvgStepMs / 1000).toFixed(2)}s/step`
                        : `${lastAvgStepMs.toFixed(0)}ms/step`;
                    headerSummary.textContent = `${lastW}×${lastH} · ${lastStep}/${lastTotal} · ${avgTxt} · ETA ${eta.toFixed(1)}s`;
                }
            }
            const toggleTimeUnit = (ev) => { ev.stopPropagation(); timeUnitSeconds = !timeUnitSeconds; renderTime(); };
            for (const t of [timeRow.canvas, timeRow.lbl, timeRow.valEl]) {
                t.style.cursor = "pointer";
                t.addEventListener("click", toggleTimeUnit);
            }
            timeRow.canvas.title = "Click to toggle ms ↔ s";
            sdRow.canvas.style.cursor = "crosshair";
            const SD_LEG_BASE =
                '<span title="sigma — noise level at this boundary" style="color:#d0d0d0">σ</span> / '
                + '<span title="delta — magnitude of x0 change per step" style="color:#e67e22">Δ</span>';
            const SD_LEG_WITH_DB = SD_LEG_BASE
                + ' / <span title="SamplerDetailBoost curve" style="color:rgb(120,200,220)">DB</span>';
            function applySdLegend() { sdRow.lbl.innerHTML = cachedDbCurve ? SD_LEG_WITH_DB : SD_LEG_BASE; }
            applySdLegend();

            // ---- frame display ----
            function showLiveFrame(url) {
                const target = pendingImg;
                target.src = url;
                target.decode().then(() => {
                    if (hoverStep != null || lockedStep != null) return;
                    if (liveBlobUrl !== url) return;
                    if (target !== pendingImg) return;
                    target.style.opacity = "1";
                    visibleImg.style.opacity = "0";
                    const prev = visibleImg;
                    visibleImg = target;
                    pendingImg = prev;
                }).catch(() => {});
            }
            async function decodeAnimatedBlob(blob) {
                if (typeof ImageDecoder === "undefined") return null;
                try {
                    const decoder = new ImageDecoder({ data: blob.stream(), type: blob.type });
                    await decoder.completed;
                    const track = decoder.tracks.selectedTrack;
                    if (!track || track.frameCount <= 1) { decoder.close?.(); return null; }
                    const frames = [];
                    for (let i = 0; i < track.frameCount; i++) {
                        const r = await decoder.decode({ frameIndex: i });
                        frames.push(r.image);
                    }
                    decoder.close?.();
                    return { frames };
                } catch { return null; }
            }
            function closeStepVideo(stepIdx) {
                const v = stepVideoFrames[stepIdx];
                if (!v) return;
                for (const f of v.frames) { try { f.close(); } catch {} }
                stepVideoFrames[stepIdx] = null;
            }
            function drawCurrentVideoFrame() {
                const v = stepVideoFrames[activeStepIdx()];
                if (!v) return false;
                if (playbackStartMs == null) playbackStartMs = performance.now();
                const frameDurMs = 1000 / currentFps();
                const elapsed = elapsedMs() % (v.frames.length * frameDurMs);
                const frame = v.frames[Math.min(v.frames.length - 1, Math.floor(elapsed / frameDurMs))];
                if (videoCanvas.width !== frame.displayWidth || videoCanvas.height !== frame.displayHeight) {
                    videoCanvas.width = frame.displayWidth;
                    videoCanvas.height = frame.displayHeight;
                }
                videoCtx.drawImage(frame, 0, 0);
                return true;
            }
            function startVideoLoop() {
                if (videoRafId != null) return;
                const tick = () => {
                    videoRafId = requestAnimationFrame(tick);
                    if (!drawCurrentVideoFrame()) return;
                    if (videoCanvas.style.opacity !== "1") {
                        videoCanvas.style.opacity = "1";
                        imgA.style.opacity = "0";
                        imgB.style.opacity = "0";
                    }
                };
                videoRafId = requestAnimationFrame(tick);
            }
            function stopVideoLoop() {
                if (videoRafId != null) { cancelAnimationFrame(videoRafId); videoRafId = null; }
                videoCanvas.style.opacity = "0";
                visibleImg.style.opacity = "1";
            }
            function showMp4(url) {
                if (url === currentMp4Url) return;
                currentMp4Url = url;
                if (playbackStartMs == null) playbackStartMs = performance.now();
                const target = pendingVideo;
                target.src = url;
                const promote = () => {
                    if (currentMp4Url !== url || target !== pendingVideo) return;
                    try {
                        const dur = target.duration;
                        if (Number.isFinite(dur) && dur > 0) target.currentTime = (elapsedMs() / 1000) % dur;
                    } catch {}
                    target.style.opacity = "1";
                    requestAnimationFrame(() => requestAnimationFrame(() => {
                        if (target !== visibleVideo && currentMp4Url === url) {
                            visibleVideo.style.opacity = "0";
                            visibleVideo.pause();
                            const prev = visibleVideo;
                            visibleVideo = target;
                            pendingVideo = prev;
                            applyMute();
                            imgA.style.opacity = "0";
                            imgB.style.opacity = "0";
                            videoCanvas.style.opacity = "0";
                            if (isPaused) visibleVideo.pause();
                        }
                    }));
                };
                const afterSeek = () => {
                    if (typeof target.requestVideoFrameCallback === "function") {
                        target.requestVideoFrameCallback(() => promote());
                    } else promote();
                };
                const onLoaded = () => {
                    target.removeEventListener("loadeddata", onLoaded);
                    try {
                        const dur = target.duration;
                        if (Number.isFinite(dur) && dur > 0) {
                            target.addEventListener("seeked", afterSeek, { once: true });
                            target.currentTime = (elapsedMs() / 1000) % dur;
                        } else afterSeek();
                        target.play().catch(() => {});
                    } catch { promote(); }
                };
                if (target.readyState >= 2) onLoaded();
                else target.addEventListener("loadeddata", onLoaded, { once: true });
            }
            function hideMp4() {
                visibleVideo.pause(); visibleVideo.style.opacity = "0";
                pendingVideo.pause(); pendingVideo.style.opacity = "0";
                visibleImg.style.opacity = "1";
                currentMp4Url = null;
            }
            function setStepBlob(stepIdx, blob) {
                const url = URL.createObjectURL(blob);
                if (placeholder.parentNode) placeholder.remove();
                if (blob.type === "video/mp4") {
                    if (stepMp4Urls[stepIdx]) { try { URL.revokeObjectURL(stepMp4Urls[stepIdx]); } catch {} }
                    stepMp4Urls[stepIdx] = url;
                    liveMp4Url = url;
                    if (hoverStep == null && lockedStep == null) showMp4(url);
                    return;
                }
                if (stepBlobUrls[stepIdx]) { try { URL.revokeObjectURL(stepBlobUrls[stepIdx]); } catch {} }
                stepBlobUrls[stepIdx] = url;
                liveBlobUrl = url;
                if (blob.type === "image/webp") {
                    decodeAnimatedBlob(blob).then(v => {
                        if (!v) {
                            if (hoverStep == null && lockedStep == null && liveBlobUrl === url) showLiveFrame(url);
                            return;
                        }
                        closeStepVideo(stepIdx);
                        stepVideoFrames[stepIdx] = v;
                        startVideoLoop();
                    });
                } else if (hoverStep == null && lockedStep == null) {
                    showLiveFrame(url);
                }
            }
            function resetFrames() {
                for (const u of stepBlobUrls) if (u) try { URL.revokeObjectURL(u); } catch {}
                stepBlobUrls.length = 0;
                liveBlobUrl = null;
                for (let i = 0; i < stepVideoFrames.length; i++) closeStepVideo(i);
                stepVideoFrames.length = 0;
                stopVideoLoop();
                for (const u of stepMp4Urls) if (u) try { URL.revokeObjectURL(u); } catch {}
                stepMp4Urls.length = 0;
                liveMp4Url = null;
                hideMp4();
                resetSpec();
                playbackStartMs = null;
                bakedFps = null;
                isPaused = false;
                scrubBar.classList.remove("ng-uk-paused");
            }
            function resetHistory() {
                history.stepMs.length = 0;
                history.delta.length = 0;
                resetFrames();
                hoverStep = null;
                lockedStep = null;
                lastStepMs = null;
            }
            function updateSdHeader() {
                let idx = null, prefix = "";
                if (hoverStep != null && cachedSigmas && hoverStep < cachedSigmas.length) {
                    idx = hoverStep; prefix = `[${idx}] `;
                } else if (lockedStep != null && cachedSigmas && lockedStep < cachedSigmas.length) {
                    idx = lockedStep; prefix = `🔒[${idx}] `;
                } else if (lastCurrentStep >= 0 && cachedSigmas) {
                    idx = Math.min(lastCurrentStep, cachedSigmas.length - 1);
                }
                if (idx == null) return;
                const dIdx = idx - 1;
                const d = (dIdx >= 0 && dIdx < history.delta.length) ? history.delta[dIdx] : null;
                let text = `${prefix}${fmt(cachedSigmas[idx], 3)} / ${fmt(d, 3)}`;
                if (cachedDbCurve && idx < cachedDbCurve.length) text += ` / ${fmt(cachedDbCurve[idx], 3)}`;
                sdRow.valEl.textContent = text;
            }
            function redrawSd() {
                drawSigmaDeltaGraph(sdRow.canvas, cachedSigmas, history.delta, lastCurrentStep, totalSteps, hoverStep, cachedDbCurve, lockedStep);
                updateSdHeader();
                renderTime();
                const displayStep = lockedStep != null ? lockedStep : hoverStep;
                const targetIdx = displayStep != null ? displayStep : lastCurrentStep;
                if (stepMp4Urls[targetIdx]) {
                    stopVideoLoop();
                    showMp4(stepMp4Urls[targetIdx]);
                } else if (stepVideoFrames[targetIdx]) {
                    hideMp4();
                    startVideoLoop();
                } else if (displayStep != null && stepBlobUrls[displayStep]) {
                    stopVideoLoop();
                    hideMp4();
                    visibleImg.src = stepBlobUrls[displayStep];
                } else if (liveMp4Url) {
                    stopVideoLoop();
                    showMp4(liveMp4Url);
                } else if (liveBlobUrl) {
                    stopVideoLoop();
                    hideMp4();
                    showLiveFrame(liveBlobUrl);
                }
            }

            function redrawGraphs() {
                drawSigmaDeltaGraph(sdRow.canvas, cachedSigmas, history.delta, lastCurrentStep, totalSteps, hoverStep, cachedDbCurve, lockedStep);
                drawLineGraph(timeRow.canvas, history.stepMs, totalSteps);
                drawSpec(true);
            }

            // ---- scrub bar / tick loop ----
            let scrubRafId = null;
            function tickScrub() {
                scrubRafId = requestAnimationFrame(tickScrub);
                const dur = clipDurationMs();
                if (dur > 0) {
                    if (scrubBar.style.display === "none") scrubBar.style.display = "block";
                    scrubFill.style.width = (getProgress() * 100) + "%";
                } else if (scrubBar.style.display !== "none") {
                    scrubBar.style.display = "none";
                }
                if (mp4Active()) {
                    const idx = activeStepIdx();
                    const baked = stepFps[idx] ?? bakedFps;
                    const rate = stepHasAudio[idx] ? 1 : (baked > 0 ? Math.min(16, Math.max(0.0625, currentFps() / baked)) : 1);
                    if (Math.abs(visibleVideo.playbackRate - rate) > 0.001) visibleVideo.playbackRate = rate;
                }
                if (specShown) drawSpec(false);
            }
            scrubRafId = requestAnimationFrame(tickScrub);
            scrubBar.addEventListener("mousedown", (ev) => {
                if (ev.button !== 0) return;
                ev.stopPropagation();
                ev.preventDefault();
                const rect = scrubBar.getBoundingClientRect();
                const seek = (e) => setProgress((e.clientX - rect.left) / rect.width);
                seek(ev);
                const up = () => {
                    document.removeEventListener("mousemove", seek);
                    document.removeEventListener("mouseup", up);
                };
                document.addEventListener("mousemove", seek);
                document.addEventListener("mouseup", up);
            });
            imageArea.addEventListener("click", (ev) => {
                if (scrubBar.contains(ev.target)) return;
                if (clipDurationMs() <= 0) return;
                ev.stopPropagation();
                togglePause();
            });

            // ---- σ/Δ graph interaction ----
            function stepFromEvent(ev) {
                const rect = sdRow.canvas.getBoundingClientRect();
                const iW = Math.max(1, rect.width - 2 * GRAPH_PAD_X);
                const xSteps = Math.max(totalSteps || cachedSigmas.length, cachedSigmas.length, history.delta.length);
                const fx = (ev.clientX - rect.left - GRAPH_PAD_X) / iW;
                return Math.max(0, Math.min(xSteps - 1, Math.round(fx * (xSteps - 1))));
            }
            sdRow.canvas.addEventListener("mousemove", (ev) => {
                if (!cachedSigmas) return;
                const idx = stepFromEvent(ev);
                if (idx !== hoverStep) { hoverStep = idx; redrawSd(); }
            });
            sdRow.canvas.addEventListener("mouseleave", () => {
                if (hoverStep != null) { hoverStep = null; redrawSd(); }
            });
            sdRow.canvas.addEventListener("mousedown", (ev) => ev.stopPropagation());
            sdRow.canvas.addEventListener("click", (ev) => {
                ev.preventDefault();
                ev.stopPropagation();
                if (lockedStep != null) lockedStep = null;
                else if (cachedSigmas) lockedStep = stepFromEvent(ev);
                redrawSd();
            });

            // keyboard: only while the cursor is over this panel
            let mouseOverPanel = false;
            root.addEventListener("mouseenter", () => { mouseOverPanel = true; });
            root.addEventListener("mouseleave", () => { mouseOverPanel = false; });
            const onKey = (ev) => {
                if (!mouseOverPanel) return;
                if (ev.key === " " && clipDurationMs() > 0) {
                    ev.preventDefault(); ev.stopPropagation();
                    togglePause();
                    return;
                }
                if (!cachedSigmas) return;
                if (ev.key !== "ArrowLeft" && ev.key !== "ArrowRight") return;
                const xSteps = Math.max(totalSteps || cachedSigmas.length, cachedSigmas.length, history.delta.length);
                const cur = lockedStep != null ? lockedStep : (hoverStep != null ? hoverStep : lastCurrentStep);
                ev.preventDefault(); ev.stopPropagation();
                lockedStep = Math.max(0, Math.min(xSteps - 1, cur + (ev.key === "ArrowRight" ? 1 : -1)));
                redrawSd();
            };
            document.addEventListener("keydown", onKey, true);

            bars.add(node);
            addMiddleClickPan(root);
            addWheelPassthrough(root);
            node.addDOMWidget("preview", "ng_uk_preview", root, { serialize: false, getMinHeight: () => previewCollapsed ? 30 : 240 + (node.properties.ngUkGraphs ? 150 : 0) });
            node.setSize([Math.max(node.size?.[0] ?? 340, 340), node.computeSize()[1]]);

            // ---- incoming data ----
            const handler = (data) => {
                try {
                    if (Array.isArray(data.sigmas) && data.sigmas.length > 1) {
                        cachedSigmas = data.sigmas;
                        cachedDbCurve = Array.isArray(data.db_curve) ? data.db_curve : null;
                        resetHistory();
                        applySdLegend();
                    }
                    if (typeof data.image === "string") {
                        const mime = typeof data.mime === "string" ? data.mime : "image/jpeg";
                        if (typeof data.fps === "number" && data.fps > 0) {
                            bakedFps = data.fps;
                            stepFps[data.step] = data.fps;
                        }
                        stepHasAudio[data.step] = !!data.audio;
                        if (data.audio && audioBtn.style.display === "none") {
                            audioBtn.style.display = "";
                            applyMute();
                        }
                        setStepBlob(data.step, b64ToBlob(data.image, mime));
                    }
                    if (typeof data.audio_spec === "string") setStepSpec(data.step, data.audio_spec);
                    totalSteps = data.total || totalSteps;
                    if (data.step_ms != null) history.stepMs.push(data.step_ms);
                    if (data.delta != null) history.delta.push(data.delta);
                    if (lastStepMs == null && data.step_ms != null && data.step_ms > 1500) timeUnitSeconds = true;
                    lastStepMs = data.step_ms;
                    lastAvgStepMs = data.avg_step_ms;
                    lastStep = data.step;
                    lastTotal = data.total;
                    lastW = data.w;
                    lastH = data.h;
                    lastCurrentStep = data.step;
                    renderTime();
                    if (node._ngBar?.current === "sampling" && lastAvgStepMs != null && lastTotal != null) {
                        const eta = Math.max(0, lastTotal - lastStep) * lastAvgStepMs / 1000;
                        node._ngBar.text(`sampling ${lastStep}/${lastTotal} · ${(lastAvgStepMs / 1000).toFixed(2)}s/step`, `ETA ${eta.toFixed(1)}s`);
                    }
                    drawSigmaDeltaGraph(sdRow.canvas, cachedSigmas, history.delta, lastCurrentStep, totalSteps, hoverStep, cachedDbCurve, lockedStep);
                    updateSdHeader();
                    drawLineGraph(timeRow.canvas, history.stepMs, totalSteps);
                } catch (err) {
                    console.warn("[Nougan.UltimateKSampler] preview update failed:", err);
                }
            };

            // ---- mirror wiring ----
            node._ngHandler = handler;
            node._ngSource = String(node.id);   // this node's own preview only
            node._ngSeen = null;
            node._ngSetLabel = (id) => { headerTitle.textContent = `Preview ← ${id}`; };
            mirrors.add(node);
            console.log("[Nougan.UKS] panel created for node", String(node.id), `(${node.comfyClass ?? nodeData?.name})`);

            chainCallback(node, "onExecuted", function (msg) {
                const ids = msg?.nougan_source_id;
                const next = Array.isArray(ids) && ids.length ? String(ids[0]) : null;
                if (next != null && next !== node._ngSource) {
                    node._ngSource = next;
                    node._ngSeen = null;
                }
            });
            chainCallback(node, "onRemoved", function () {
                mirrors.delete(node);
                bars.delete(node);
                document.removeEventListener("keydown", onKey, true);
                node._ngHandler = null;
                resetFrames();
                stopVideoLoop();
                if (scrubRafId != null) cancelAnimationFrame(scrubRafId);
            });
        });

        // ---- yellow ? badge on the node title bar (Kijai-style node help) ----
        const HELP_TEXT = (nodeData?.description || "Nougan Ultimate KSampler")
            + "\n\nThe toolbar shows progress. 📈 opens the sigma/delta, step time and spectrogram graphs, ⋯ shows every setting (ones you changed stay visible), ▾ hides the preview."
            + "\n\nOne node for everything, MiniMax H3 included. CFG is a number: 0 = CFG-free (positive-only, half the per-step cost) — use 0 for distilled models like H3. No negative wired? It silently runs positive-only at any cfg."
            + "\n\nOptional advanced inputs win over the widgets they replace: guider (carries model + conditioning; cfg/positive/negative ignored), noise (replaces seed), sampler (replaces sampler_name), sigmas (replaces scheduler/steps/denoise). Without a guider, connect model + positive and it builds BasicGuider/CFGGuider for you."
            + "\n\nsteps_to_run = chainsampling (first N steps, stop partially denoised). 'clown: ' samplers need RES4LYF and model + positive; eta/sampler_mode/bongmath/options apply there, and cfg 0 becomes 1.0.";
        const BADGE_R = 8;
        const badgeCenter = (n) => [(n.size?.[0] ?? 200) - BADGE_R - 7, -14];  // node-local, in the title bar
        let helpEl = null;
        const hideHelp = () => { helpEl?.remove(); helpEl = null; };
        document.addEventListener("pointerdown", (ev) => {
            if (helpEl && !helpEl.contains(ev.target)) hideHelp();
        }, true);
        chainCallback(nodeType.prototype, "onDrawForeground", function (ctx) {
            const [bx, by] = badgeCenter(this);
            ctx.save();
            ctx.beginPath();
            ctx.arc(bx, by, BADGE_R, 0, Math.PI * 2);
            ctx.fillStyle = "#777";
            ctx.fill();
            ctx.fillStyle = "#1a1a1a";
            ctx.font = "bold 11px monospace";
            ctx.textAlign = "center";
            ctx.textBaseline = "middle";
            ctx.fillText("?", bx, by + 0.5);
            ctx.restore();
        });
        chainCallback(nodeType.prototype, "onMouseDown", function (e, pos) {
            const [bx, by] = badgeCenter(this);
            if (Math.abs(pos[0] - bx) <= BADGE_R + 2 && Math.abs(pos[1] - by) <= BADGE_R + 2) {
                if (helpEl) { hideHelp(); return true; }
                hideHelp();
                helpEl = document.createElement("div");
                helpEl.className = "ng-uk-help";
                const t = document.createElement("div");
                t.className = "ng-uk-help-title";
                t.textContent = "Nougan Ultimate KSampler";
                const bodyEl = document.createElement("div");
                bodyEl.textContent = HELP_TEXT;
                helpEl.append(t, bodyEl);
                document.body.appendChild(helpEl);
                const x = Math.min(e.clientX ?? 40, window.innerWidth - 340);
                const y = Math.min(e.clientY ?? 40, window.innerHeight - 220);
                helpEl.style.left = Math.max(8, x) + "px";
                helpEl.style.top = Math.max(8, y) + "px";
                return true;   // consume: no drag / box-select from the badge
            }
        });
    },
});