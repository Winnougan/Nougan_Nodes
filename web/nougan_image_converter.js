// web/nougan_image_converter.js
// Compact panel for "Nougan Image Converter / Saver".
// One line for the active tier and, after each run, a total plus one size pill per image.

import { app } from "../../scripts/app.js";

const NODE_ID = "NouganImageConverter";

// Keep in sync with TIERS in nougan_image_converter.py
const TIERS = {
  5: ["Compact", 0.93],
  6: ["Lean", 0.95],
  7: ["Balanced", 0.965],
  8: ["Crisp", 0.975],
  9: ["Fine", 0.985],
  10: ["Pristine", 0.995],
};
const EXACT = ["png", "tiff", "bmp"];
const ROW = 26;

const CSS = `
.ng-ic{box-sizing:border-box;height:100%;overflow:auto;display:flex;flex-direction:column;gap:4px;
  font:12px Arial,sans-serif;color:var(--input-text,#ddd);scrollbar-width:thin}
.ng-ic>*{flex-shrink:0}
.ng-ic-line{display:flex;justify-content:space-between;gap:8px;padding:0 6px;line-height:18px;
  color:var(--descrip-text,#999);white-space:nowrap}
.ng-ic-line b{color:var(--input-text,#ddd)}
.ng-ic-row{position:relative;display:flex;justify-content:space-between;gap:8px;height:22px;line-height:20px;padding:0 9px;
  overflow:hidden;white-space:nowrap;border-radius:11px;background:var(--comfy-input-bg,#222);border:1px solid var(--border-color,#666)}
.ng-ic-row i{position:absolute;inset:0 auto 0 0;background:#89b;opacity:.25}
.ng-ic-row span{position:relative}
.ng-ic-name{min-width:0;overflow:hidden;text-overflow:ellipsis}
.ng-ic-size{font-variant-numeric:tabular-nums}
`;

function injectCss() {
  if (document.getElementById("ng-ic-css")) return;
  const s = document.createElement("style");
  s.id = "ng-ic-css";
  s.textContent = CSS;
  document.head.appendChild(s);
}

function kb(n) {
  if (n == null) return "—";
  if (n >= 1048576) return (n / 1048576).toFixed(2) + " MB";
  return (n / 1024).toFixed(n < 10240 ? 1 : 0) + " KB";
}

function wval(node, name, fallback) {
  const w = node.widgets?.find((x) => x.name === name);
  return w ? w.value : fallback;
}

const esc = (v) => String(v ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const change = (to, base) => {
  const pct = (1 - to / base) * 100;
  return `${pct >= 0 ? "−" : "+"}${Math.abs(pct).toFixed(1)}%`;
};

function render(node) {
  const el = node._ngPanel;
  if (!el) return;
  const fmt = String(wval(node, "format", "webp")).toLowerCase();
  const smart = !!wval(node, "smart_squeeze", true);
  const scale = Math.max(5, Math.min(10, Number(wval(node, "quality_scale", 8))));
  const [tierName, target] = TIERS[scale];
  const exact = EXACT.includes(fmt);
  const stats = node._ngStats || [];

  let goal, help;
  if (!smart) {
    goal = `quality ${{ 5: 75, 6: 82, 7: 88, 8: 92, 9: 96, 10: 100 }[scale]}`;
    help = "Standard export. Turn on Smart Squeeze for the smallest file.";
  } else if (exact) {
    goal = "lossless";
    help = "Smart Squeeze trims size without changing a pixel. The scale sets how hard the optimiser works.";
  } else {
    goal = `similarity ≥ ${target.toFixed(3)}`;
    help = "Finds the smallest file that still meets this similarity to the original.";
    if (fmt === "webp" && scale === 10) help += " Pristine uses lossless WebP when that is smaller.";
  }

  let html = `<div class="ng-ic-line" title="${help}"><b>${scale} · ${tierName}</b><span>${goal}</span></div>`;

  if (stats.length) {
    const withBase = stats.filter((s) => s.baseline);
    const sum = (list, key) => list.reduce((a, s) => a + s[key], 0);
    const total = withBase.length
      ? `<b>${change(sum(withBase, "bytes"), sum(withBase, "baseline"))}</b><span>${kb(sum(withBase, "baseline"))} → ${kb(sum(withBase, "bytes"))}</span>`
      : `<b>${kb(sum(stats, "bytes"))}</b><span>${stats.length} file${stats.length > 1 ? "s" : ""} saved</span>`;
    html += `<div class="ng-ic-line">${total}</div>`;
    html += stats.slice(0, 12).map((s) => {
      const w = s.baseline ? Math.max(3, Math.min(100, (s.bytes / s.baseline) * 100)) : 0;
      const detail = [s.name, `${s.w}×${s.h}`,
        s.lossless ? "bit-exact" : s.ssim != null ? `similarity ${s.ssim.toFixed(4)}` : "",
        s.detail, s.baseline ? `${kb(s.baseline)} → ${kb(s.bytes)}` : ""].filter(Boolean).join("\n");
      return `<div class="ng-ic-row" title="${esc(detail)}"><i style="width:${w}%"></i>
        <span class="ng-ic-name">${esc(s.name)}</span>
        <span class="ng-ic-size">${kb(s.bytes)}${s.baseline ? " · " + change(s.bytes, s.baseline) : ""}</span></div>`;
    }).join("");
    if (stats.length > 12) html += `<div class="ng-ic-line">+ ${stats.length - 12} more saved</div>`;
  }

  el.className = "ng-ic";
  el.innerHTML = html;
}

// height the panel wants: tier line, plus total and up to 8 rows (the rest scrolls)
function panelHeight(node) {
  const n = node._ngStats?.length || 0;
  return n ? 44 + Math.min(n, 8) * ROW : 20;
}

app.registerExtension({
  name: "Nougan.ImageConverter",
  async beforeRegisterNodeDef(nodeType, nodeData) {
    if (nodeData.name !== NODE_ID) return;
    injectCss();

    const onCreated = nodeType.prototype.onNodeCreated;
    nodeType.prototype.onNodeCreated = function () {
      const r = onCreated?.apply(this, arguments);
      const el = document.createElement("div");
      this._ngPanel = el;
      this._ngStats = [];
      this.addDOMWidget("nougan_panel", "div", el, {
        serialize: false,
        hideOnZoom: false,
        getMinHeight: () => panelHeight(this),
      });
      for (const n of ["format", "smart_squeeze", "quality_scale"]) {
        const w = this.widgets?.find((x) => x.name === n);
        if (!w) continue;
        const cb = w.callback;
        w.callback = (...a) => {
          const out = cb?.apply(w, a);
          render(this);
          return out;
        };
      }
      this.setSize([Math.max(this.size[0], 300), this.computeSize()[1]]);
      render(this);
      return r;
    };

    const onConf = nodeType.prototype.onConfigure;
    nodeType.prototype.onConfigure = function () {
      const r = onConf?.apply(this, arguments);
      render(this);
      return r;
    };

    const onExec = nodeType.prototype.onExecuted;
    nodeType.prototype.onExecuted = function (message) {
      const r = onExec?.apply(this, arguments);
      this._ngStats = message?.nougan_stats || [];
      render(this);
      this.setSize([this.size[0], Math.max(this.size[1], this.computeSize()[1])]);
      this.setDirtyCanvas?.(true, true);
      return r;
    };
  },
});
