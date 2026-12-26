// Nougan Resolution Picker: compact ratio / megapixel preview and mode-aware widgets.
// The size math mirrors resolve() in resolution_picker.py (Python is what actually produces
// the outputs). If the Python changes, change this file to match.
import { app } from "../../scripts/app.js";

const NODE_NAME = "NouganResolutionPicker";
const MODE_RATIO = "Ratio + Megapixels";
const PIXELS_PER_MP = 1024 * 1024;
const MAX_MP = 40; // hard ceiling, must match MAX_MEGAPIXELS in resolution_picker.py
const RATIO_RE = /^\s*(\d+(?:\.\d+)?)\s*:\s*(\d+(?:\.\d+)?)/;
const PRESET_RE = /^\s*(\d+)\s*x\s*(\d+)/i;
// Show the "actual ratio" note only when snapping to the grid pushes the real ratio
// ~1% or more away from the wanted one. Plain per-side snapping drifts a little at
// almost every setting, so a tighter threshold would leave the note permanently on.
const RATIO_NOTE_MIN = 0.01;

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const snap = (value, multiple) => Math.max(multiple, Math.floor(value / multiple + 0.5) * multiple);
const fmt = (n) => String(+Number(n).toFixed(2));

export function computeResolution(v, ratioLabels) {
  const multiple = Math.max(1, Math.floor(Number(v.multiple) || 1));
  let w;
  let h;
  let ratio;
  let drift = 0; // how far the final ratio is from the wanted one (Ratio mode only)
  if (v.mode === MODE_RATIO) {
    let rw = 1;
    let rh = 1;
    if (v.aspect_ratio === "Custom") {
      rw = clamp(Number(v.custom_ratio_w) || 1, 0.1, 100);
      rh = clamp(Number(v.custom_ratio_h) || 1, 0.1, 100);
      ratio = `${fmt(rw)}:${fmt(rh)}`;
    } else {
      const m = RATIO_RE.exec(v.aspect_ratio || "");
      if (m) {
        rw = Number(m[1]);
        rh = Number(m[2]);
        ratio = `${m[1]}:${m[2]}`;
      } else {
        ratio = "1:1";
      }
    }
    // Same math as resolve() in resolution_picker.py: scale, then plain per-side snap.
    const pixels = clamp(Number(v.megapixels) || 1, 0.05, MAX_MP) * PIXELS_PER_MP;
    const scale = Math.sqrt(pixels / (rw * rh));
    w = snap(rw * scale, multiple);
    h = snap(rh * scale, multiple);
    drift = ratioError(w, h, rw, rh);
  } else {
    const m = PRESET_RE.exec(v.preset_resolution || "");
    w = m ? Number(m[1]) : 1024;
    h = m ? Number(m[2]) : 1024;
    if (v.snap_presets) {
      w = snap(w, multiple);
      h = snap(h, multiple);
    }
    ratio = nearestRatio(w, h, ratioLabels);
  }
  if (v.swap_orientation) {
    [w, h] = [h, w];
    ratio = ratio.split(":").reverse().join(":");
  }
  const note = drift > RATIO_NOTE_MIN ? `actual ${(w / h).toFixed(3)}` : "";
  return { w, h, ratio, note };
}

// Symmetric: being 10% too wide scores the same as being 10% too tall.
const ratioError = (w, h, rw, rh) => {
  const a = w * rh;
  const b = h * rw;
  return Math.abs(a - b) / ((a + b) / 2);
};

function nearestRatio(w, h, labels) {
  const actual = Math.log(w / h);
  let best = null;
  let bestGap = 0.02;
  for (const label of labels || []) {
    const m = RATIO_RE.exec(label);
    if (!m) continue;
    const gap = Math.abs(actual - Math.log(Number(m[1]) / Number(m[2])));
    if (gap < bestGap) {
      bestGap = gap;
      best = `${m[1]}:${m[2]}`;
    }
  }
  return best || `${(w / h).toFixed(2)}:1`;
}

// ---------------------------------------------------------------- drawing

// Flat preview: the frame at its true ratio, with the output size on one line underneath.
function drawPreview(ctx, cw, ch, s) {
  const LG = window.LiteGraph || {};
  const text = LG.WIDGET_TEXT_COLOR || "#ddd";
  const dim = LG.WIDGET_SECONDARY_TEXT_COLOR || "#999";
  ctx.clearRect(0, 0, cw, ch);

  const room = { w: cw - 12, h: ch - 22 };
  const k = Math.min(room.w / s.w, room.h / s.h);
  const w = s.w * k;
  const h = s.h * k;
  const x = (cw - w) / 2;
  const y = (room.h - h) / 2 + 2;
  ctx.fillStyle = "rgba(136,153,187,0.25)";
  ctx.strokeStyle = "#89b";
  ctx.lineWidth = 1;
  ctx.beginPath();
  if (ctx.roundRect) ctx.roundRect(x, y, w, h, 4);
  else ctx.rect(x, y, w, h);
  ctx.fill();
  ctx.stroke();

  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.font = "12px Arial, sans-serif";
  ctx.fillStyle = text;
  ctx.fillText(s.note && h > 40 ? `${s.ratio} (${s.note})` : s.ratio, cw / 2, y + h / 2);
  ctx.fillStyle = dim;
  const mp = (s.w * s.h) / PIXELS_PER_MP;
  ctx.fillText(`${Math.round(s.w)} \u00d7 ${Math.round(s.h)} \u00b7 ${mp.toFixed(2)} MP`, cw / 2, ch - 8);
}

// ---------------------------------------------------------------- node glue

// Which widgets show depends on mode and aspect_ratio. That is derived state: it is reconciled
// against the real widgets on every sync, never cached, so nothing that resets a widget behind our
// back (workflow reload, undo, node refresh) can leave the ratio / megapixel widgets stuck hidden.
const FALLBACK_TYPE = {
  aspect_ratio: "combo",
  preset_resolution: "combo",
  megapixels: "number",
  custom_ratio_w: "number",
  custom_ratio_h: "number",
  snap_presets: "toggle",
};

function desiredHidden(v) {
  const ratioMode = v.mode === MODE_RATIO;
  const custom = ratioMode && v.aspect_ratio === "Custom";
  return {
    aspect_ratio: !ratioMode,
    custom_ratio_w: !custom,
    custom_ratio_h: !custom,
    megapixels: !ratioMode,
    preset_resolution: ratioMode,
    snap_presets: ratioMode,
  };
}

// Returns true when it had to change the widget.
function setHidden(widget, hidden) {
  if (!widget) return false;
  if (!widget.__nougan) {
    widget.__nougan = {
      type: widget.type === "hidden" ? FALLBACK_TYPE[widget.name] : widget.type,
      ownSize: Object.prototype.hasOwnProperty.call(widget, "computeSize"),
      computeSize: widget.computeSize,
      stub: () => [0, -4],
    };
  }
  const st = widget.__nougan;
  const wantType = hidden ? "hidden" : st.type;
  if (!!widget.hidden === hidden && widget.type === wantType && (!hidden || widget.computeSize === st.stub)) {
    return false;
  }
  widget.hidden = hidden;
  widget.type = wantType;
  if (hidden) widget.computeSize = st.stub;
  else if (st.ownSize) widget.computeSize = st.computeSize;
  else delete widget.computeSize; // fall back to the widget class's own sizing
  return true;
}

function setupNode(node) {
  const byName = (name) => node.widgets?.find((w) => w.name === name);
  const readValues = () => {
    const values = {};
    // ratio_preview is the canvas, and batch_size has no effect on the preview, so
    // leave both out: changing batch size should not retrigger the pulse animation.
    for (const w of node.widgets || []) {
      if (w.name !== "ratio_preview" && w.name !== "batch_size") values[w.name] = w.value;
    }
    return values;
  };
  const ratioLabels = () => byName("aspect_ratio")?.options?.values ?? [];

  const wrap = document.createElement("div");
  wrap.style.cssText = "width:100%;height:100%;position:relative;overflow:hidden;";
  const canvas = document.createElement("canvas");
  canvas.style.cssText = "width:100%;height:100%;display:block;";
  wrap.appendChild(canvas);
  const ctx = canvas.getContext("2d");

  const preview = node.addDOMWidget("ratio_preview", "ratio_preview", wrap, {
    serialize: false,
    hideOnZoom: false,
    getMinHeight: () => 110,
  });
  preview.computeSize = (width) => [width, 120];

  const s = { w: 0, h: 0, tw: 0, th: 0, ratio: "", note: "", pulse: 0, raf: 0, ready: false, sig: "" };
  let cw = 0;
  let ch = 0;

  const fit = () => {
    const dpr = window.devicePixelRatio || 1;
    cw = wrap.clientWidth;
    ch = wrap.clientHeight;
    if (!cw || !ch) return;
    canvas.width = Math.round(cw * dpr);
    canvas.height = Math.round(ch * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  };
  const render = () => {
    if (cw && ch) drawPreview(ctx, cw, ch, s);
  };
  const step = () => {
    s.raf = 0;
    s.w += (s.tw - s.w) * 0.2;
    s.h += (s.th - s.h) * 0.2;
    s.pulse *= 0.9;
    if (Math.abs(s.tw - s.w) < 0.4 && Math.abs(s.th - s.h) < 0.4) {
      s.w = s.tw;
      s.h = s.th;
    }
    render();
    if (s.w !== s.tw || s.h !== s.th || s.pulse > 0.02) s.raf = requestAnimationFrame(step);
  };
  const kick = () => {
    if (!s.raf) s.raf = requestAnimationFrame(step);
  };

  const applyLayout = (v) => {
    let changed = false;
    const wired = (name) => {
      const i = node.inputs?.findIndex((input) => input.widget?.name === name) ?? -1;
      return i >= 0 && node.isInputConnected(i);
    };
    for (const [name, hide] of Object.entries(desiredHidden(v))) {
      // A wired widget stays visible: hiding it would also hide its socket and its subgraph copy.
      changed = setHidden(byName(name), hide && !wired(name)) || changed;
    }
    // ComfyUI normally draws a widget's socket only on hover or while linking. Always draw ours.
    for (const input of node.inputs || []) {
      if (input.widget) input.alwaysVisible = !byName(input.widget.name)?.hidden;
    }
    if (!changed) return;
    node.setSize([node.size[0], node.computeSize()[1]]);
    app.graph?.setDirtyCanvas(true, true);
  };

  const sync = (immediate) => {
    const values = readValues();
    applyLayout(values); // every call, even when no value changed: see desiredHidden()
    const sig = JSON.stringify(values);
    if (sig === s.sig && !immediate) return;
    s.sig = sig;
    const r = computeResolution(values, ratioLabels());
    s.tw = r.w;
    s.th = r.h;
    s.ratio = r.ratio;
    s.note = r.note;
    if (immediate || !s.ready) {
      s.w = r.w;
      s.h = r.h;
      s.ready = true;
      render();
    } else {
      s.pulse = 1;
      kick();
    }
  };

  for (const w of node.widgets) {
    if (w === preview) continue;
    const original = w.callback;
    w.callback = function () {
      const result = original ? original.apply(this, arguments) : undefined;
      sync(false);
      return result;
    };
  }

  const onConfigure = node.onConfigure;
  node.onConfigure = function () {
    const result = onConfigure ? onConfigure.apply(this, arguments) : undefined;
    sync(true);
    return result;
  };
  // Catches changes that do not fire a widget callback, for example a linked input.
  const onDrawForeground = node.onDrawForeground;
  node.onDrawForeground = function () {
    if (onDrawForeground) onDrawForeground.apply(this, arguments);
    sync(false);
  };

  const observer = new ResizeObserver(() => {
    fit();
    render();
  });
  observer.observe(wrap);
  const onRemoved = node.onRemoved;
  node.onRemoved = function () {
    observer.disconnect();
    if (s.raf) cancelAnimationFrame(s.raf);
    if (onRemoved) onRemoved.apply(this, arguments);
  };

  node.setSize([Math.max(node.size[0], 260), node.size[1]]);
  sync(true);
}

app.registerExtension({
  name: "Nougan.ResolutionPicker",
  async nodeCreated(node) {
    if ((node.comfyClass || node.constructor?.comfyClass) !== NODE_NAME) return;
    setupNode(node);
  },
});
