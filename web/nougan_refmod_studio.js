// web/nougan_refmod_studio.js — drop-in media picker for NouganRefModStudio.
// Python widgets stay the source of truth. Only `image_list` (the internal list of dropped
// pictures) is hidden; model changes never hide user controls. Sockets and built-in files combine.
import { app } from "../../scripts/app.js";
import { api } from "../../scripts/api.js";

const NODE_NAME = "NouganRefModStudio";
const BACKING = "image_list";
const MIN_W = 360;

const CSS = `
.nrs{display:flex;flex-direction:column;gap:6px;width:100%;box-sizing:border-box;padding:2px 4px;
  font:12px/1.3 Arial,sans-serif;color:var(--nrs-text,#ddd);user-select:none}
.nrs *{box-sizing:border-box}
.nrs-bar{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.nrs-btn{padding:4px 10px;border-radius:6px;background:var(--nrs-bg,#222);color:var(--nrs-text,#ddd);
  border:1px solid var(--nrs-line,#666);cursor:pointer;font:inherit}
.nrs-btn:hover{border-color:#9b7bff}
.nrs-drop{border:1px dashed transparent;border-radius:8px;padding:2px;min-height:34px;transition:border-color .12s}
.nrs-drop.over{border-color:#9b7bff;background:rgba(155,123,255,.08)}
.nrs-thumbs{display:flex;flex-wrap:wrap;gap:6px}
.nrs-item{position:relative;width:76px}
.nrs-thumb{width:76px;height:64px;border-radius:6px;object-fit:cover;display:block;background:#181818;
  border:1px solid var(--nrs-line,#555)}
.nrs-x{position:absolute;top:-5px;right:-5px;width:20px;height:20px;border-radius:10px;border:1px solid #111;
  background:#2b2b2b;color:#fff;font:bold 13px/18px Arial,sans-serif;text-align:center;padding:0;cursor:pointer}
.nrs-x:hover{background:#c0392b;border-color:#c0392b}
.nrs-cap{font-size:10px;color:var(--nrs-dim,#999);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;margin-top:2px}
.nrs-sub{font-size:11px;color:var(--nrs-dim,#999);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.nrs-msg{font-size:11px;color:var(--nrs-dim,#aaa);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.nrs-empty{font-size:11px;color:var(--nrs-dim,#888);padding:7px 2px}
`;

const W = (n, name) => n.widgets?.find((w) => w.name === name);
const linked = (n, name) => (n.inputs || []).some((s) => s.name === name && s.link != null);
const norm = (p) => String(p || "").replaceAll("\\", "/");

function injectCss() {
  if (document.getElementById("nrs-css")) return;
  const st = document.createElement("style");
  st.id = "nrs-css";
  st.textContent = CSS;
  document.head.appendChild(st);
}

function hideBacking(w) {
  if (!w) return;
  try { w.hidden = true; } catch (_) { /* getter-only */ }
  if (w.options) w.options.hidden = true;
  try { w.type = "converted-widget"; } catch (_) { /* ignore */ }
  w.computeSize = () => [0, -4];
  try { w.draw = w.drawWidget = () => {}; w.mouse = () => false; } catch (_) { /* read-only */ }
}

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}

function guard(root) {
  for (const t of ["pointerdown", "mousedown", "mouseup", "dblclick", "click", "wheel", "keydown", "keyup"]) {
    root.addEventListener(t, (ev) => ev.stopPropagation());
  }
}

async function upload(file) {
  const body = new FormData();
  body.append("image", file);
  body.append("subfolder", "nougan_refmod");
  const r = await api.fetchApi("/upload/image", { method: "POST", body });
  if (!r.ok) throw new Error(`upload failed for ${file.name} (${r.status})`);
  const j = await r.json();
  const rel = j.subfolder ? `${norm(j.subfolder)}/${j.name}` : j.name;
  return norm(rel);
}

function buildPanel(node) {
  hideBacking(W(node, BACKING));
  injectCss();

  const root = el("div", "nrs");
  const LG = window.LiteGraph || {};
  for (const [prop, val] of [["--nrs-bg", LG.WIDGET_BGCOLOR], ["--nrs-line", LG.WIDGET_OUTLINE_COLOR],
    ["--nrs-text", LG.WIDGET_TEXT_COLOR], ["--nrs-dim", LG.WIDGET_SECONDARY_TEXT_COLOR]]) {
    if (val) root.style.setProperty(prop, val);
  }
  guard(root);

  const bar = el("div", "nrs-bar");
  const addBtn = el("button", "nrs-btn", "+ Pictures");
  addBtn.type = "button";
  addBtn.title = "Pick one or more pictures from your computer. You can also drop audio on the node.";
  const clearBtn = el("button", "nrs-btn", "Clear dropped");
  clearBtn.type = "button";
  clearBtn.title = "Remove all dropped pictures from image_list. Wired sockets and folder are not touched.";
  const barHint = el("span", "nrs-sub", "or drop files on the node");
  bar.append(addBtn, clearBtn, barHint);

  const drop = el("div", "nrs-drop");
  const thumbs = el("div", "nrs-thumbs");
  drop.append(thumbs);
  const wiredLine = el("div", "nrs-sub");
  const msgLine = el("div", "nrs-msg");
  root.append(bar, drop, wiredLine, msgLine);

  let message = "Nothing picked yet — drop files here or connect sockets. Unused sources are ignored.";

  const images = () => String(W(node, BACKING)?.value || "").split("\n").map((s) => s.trim()).filter(Boolean);

  function setWidget(name, value) {
    const w = W(node, name);
    if (!w) return;
    const values = w.options?.values;
    if (Array.isArray(values) && !values.includes(value)) values.push(value);
    w.value = value;
    w.callback?.(value);
  }

  function setImages(list) {
    setWidget(BACKING, list.join("\n"));
    render();
    syncHeight();
  }

  async function addFiles(files) {
    const added = [];
    for (const file of files) {
      const name = file.name || "";
      const lower = name.toLowerCase();
      const isImg = (file.type && file.type.startsWith("image/")) || /\.(png|jpe?g|webp|bmp)$/i.test(lower);
      const isAudio = /\.(wav|mp3|flac|ogg|m4a|mp4|opus)$/i.test(lower);
      try {
        if (isAudio) {
          const rel = await upload(file);
          setWidget("audio_file", rel);
          added.push(`audio: ${name}`);
        } else if (isImg) {
          const rel = await upload(file);
          const list = images();
          if (!list.includes(rel)) list.push(rel);
          setWidget(BACKING, list.join("\n"));
          added.push(name);
        } else {
          added.push(`skipped ${name}`);
        }
      } catch (e) {
        added.push(`${name}: ${e.message || e}`);
      }
    }
    message = added.length ? `Added ${added.join(", ")}` : "Nothing added";
    render();
    syncHeight();
  }

  addBtn.onclick = (ev) => {
    ev.preventDefault();
    ev.stopPropagation();
    const input = Object.assign(document.createElement("input"), { type: "file", accept: "image/*", multiple: true });
    input.onchange = () => addFiles([...(input.files || [])]);
    input.click();
  };

  clearBtn.onclick = (ev) => {
    ev.preventDefault(); ev.stopPropagation();
    if (!images().length) return;
    setWidget(BACKING, "");
    message = "Cleared dropped pictures. Wired sockets and folder (if set) are still active.";
    render();
    syncHeight();
  };

  root.addEventListener("dragover", (ev) => { ev.preventDefault(); ev.stopPropagation(); drop.classList.add("over"); });
  root.addEventListener("dragleave", (ev) => { if (!root.contains(ev.relatedTarget)) drop.classList.remove("over"); });
  root.addEventListener("drop", (ev) => {
    ev.preventDefault(); ev.stopPropagation(); drop.classList.remove("over");
    addFiles([...(ev.dataTransfer?.files || [])]);
  });

  function render() {
    hideBacking(W(node, BACKING));
    thumbs.textContent = "";
    const list = images();
    drop.style.display = "block";
    if (!list.length) {
      thumbs.append(el("span", "nrs-empty", "No dropped pictures — connect `images`, drop pictures here, or use `folder`."));
    } else {
      list.forEach((path, idx) => {
        const item = el("div", "nrs-item");
        const slash = path.lastIndexOf("/");
        const img = el("img", "nrs-thumb");
        const file = slash >= 0 ? path.slice(slash + 1) : path;
        const sub = slash >= 0 ? path.slice(0, slash) : "";
        img.src = api.apiURL(`/view?type=input&filename=${encodeURIComponent(file)}&subfolder=${encodeURIComponent(sub)}`);
        img.title = path;
        const x = el("button", "nrs-x", "×");
        x.type = "button";
        x.title = `Remove ${path}`;
        x.onclick = (ev) => {
          ev.preventDefault(); ev.stopPropagation();
          setImages(images().filter((_, j) => j !== idx));
        };
        const cap = el("div", "nrs-cap", file);
        cap.title = path;
        item.append(img, x, cap);
        thumbs.append(item);
      });
    }

    const folderVal = String(W(node, "folder")?.value || "").trim();
    let srcText = "none";
    if (linked(node, "images")) srcText = "images socket" + (list.length || folderVal ? " (dropped/folder ignored)" : "");
    else if (list.length) srcText = `${list.length} dropped` + (folderVal ? " (folder ignored)" : "");
    else if (folderVal) srcText = `folder: ${folderVal} (up to ${W(node, "folder_max_items")?.value ?? 8})`;
    if (linked(node, "video_frames")) srcText += (srcText === "none" ? "" : " + ") + "video_frames socket";
    wiredLine.textContent = `still source: ${srcText}`;
    wiredLine.title = "One still source is used by priority: images socket > dropped pictures > folder. Only video_frames is added alongside.";
    clearBtn.disabled = !list.length;
    clearBtn.style.opacity = list.length ? "1" : "0.45";
    msgLine.textContent = message;
    msgLine.title = message;
  }

  let lastH = 0;
  function measured() {
    const sh = root.scrollHeight;
    if (sh > 10) lastH = sh;
    return Math.max(48, (lastH || 48) + 6);
  }

  function syncHeight() {
    if (!node.graph) return;
    const h = node.computeSize()[1];
    const w = Math.max(MIN_W, node.size[0]);
    if (Math.abs(node.size[1] - h) > 2 || node.size[0] !== w) node.setSize([w, h]);
    node.setDirtyCanvas?.(true, true);
  }

  const dw = node.addDOMWidget("nrs_panel", "nrs_panel", root, {
    serialize: false, hideOnZoom: false, getMinHeight: measured, getMaxHeight: measured,
  });
  dw.serialize = false;
  dw.serializeValue = () => undefined;
  dw.computeSize = (width) => [width || MIN_W, measured()];

  const ro = new ResizeObserver(() => syncHeight());
  ro.observe(root);

  render();
  requestAnimationFrame(() => syncHeight());

  return { render, syncHeight, say(m) { message = String(m || ""); render(); syncHeight(); },
    dispose() { try { ro.disconnect(); } catch (_) { /* ignore */ } root.remove(); } };
}

app.registerExtension({
  name: "Nougan.RefModStudio",
  async beforeRegisterNodeDef(nodeType, nodeData) {
    if (nodeData.name !== NODE_NAME) return;
    const proto = nodeType.prototype;
    const origCreated = proto.onNodeCreated;
    const origConfigure = proto.onConfigure;
    const origExecuted = proto.onExecuted;
    const origRemoved = proto.onRemoved;
    const origConn = proto.onConnectionsChange;

    proto.onNodeCreated = function (...args) {
      const r = origCreated?.apply(this, args);
      try { this.__nrs = buildPanel(this); } catch (e) { console.warn("[Nougan RefMod Studio] UI build failed", e); }
      const nodeRef = this;
      for (const name of ["model", "audio_file", "folder", "folder_max_items"]) {
        const w = W(this, name);
        if (!w) continue;
        const cb = w.callback;
        w.callback = function (...a) { const v = cb?.apply(this, a); nodeRef.__nrs?.render(); return v; };
      }
      return r;
    };

    proto.onConfigure = function (...args) {
      const r = origConfigure?.apply(this, args);
      requestAnimationFrame(() => { hideBacking(W(this, BACKING)); this.__nrs?.render(); this.__nrs?.syncHeight(); });
      return r;
    };

    proto.onConnectionsChange = function (...args) {
      const r = origConn?.apply(this, args);
      requestAnimationFrame(() => this.__nrs?.render());
      return r;
    };

    proto.onExecuted = function (message) {
      const r = origExecuted?.apply(this, arguments);
      if (message?.studio_info) this.__nrs?.say(message.studio_info[0]);
      return r;
    };

    proto.onRemoved = function (...args) {
      try { this.__nrs?.dispose(); } catch (_) { /* ignore */ }
      this.__nrs = null;
      return origRemoved?.apply(this, args);
    };
  },
});
