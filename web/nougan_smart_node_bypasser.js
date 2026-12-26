import { app } from "../../scripts/app.js";

// Smart Node Bypasser (Nougan): pick nodes from a type-to-filter dropdown
// (subgraphs included), then bypass/enable them from one panel.

const NODE_TYPE = "NouganSmartNodeBypasser";
const NODE_TITLE = "Smart Node Bypasser (Nougan)";
const MODE_ACTIVE = 0;
const MODE_MUTED = 2;
const MODE_BYPASS = 4;
const ROW_HEIGHT = 26;
const HINT_HEIGHT = 24;
const MIN_WIDTH = 320;
const MAX_RESULTS = 60;
const ACTIVE = new Set();
let timer = null;

// Walk from the root through subgraph instances so each hit knows where it lives.
function collectNodes() {
  const root = app.rootGraph ?? app.graph?.rootGraph ?? app.graph;
  const found = new Map();
  const walk = (graph, parents) => {
    for (const node of graph?._nodes ?? graph?.nodes ?? []) {
      if (node.type === NODE_TYPE) continue;
      if (!found.has(node)) found.set(node, parents);
      if (node.subgraph && !parents.includes(node)) walk(node.subgraph, [...parents, node]);
    }
  };
  walk(root, []);
  return found;
}

function searchText(node) {
  const registered = LiteGraph.registered_node_types?.[node.type];
  return [node.title, node.type, node.comfyClass, registered?.title, node.subgraph?.name]
    .filter(Boolean).join(" ").toLowerCase();
}

function findMatches(query) {
  const terms = String(query ?? "").toLowerCase().split(",")
    .map((term) => term.trim().split(/\s+/).filter(Boolean))
    .filter((words) => words.length);
  if (!terms.length) return [];
  const matches = [];
  for (const [node, parents] of collectNodes()) {
    const text = searchText(node);
    if (terms.some((words) => words.every((word) => text.includes(word)))) {
      matches.push({ node, parents });
    }
  }
  return matches;
}

function setMode(nodes, mode) {
  const graphs = new Set(nodes.map((node) => node.graph).filter(Boolean));
  app.canvas?.emitBeforeChange?.();
  for (const node of nodes) node.mode = mode;
  app.canvas?.emitAfterChange?.();
  for (const graph of graphs) graph.setDirtyCanvas?.(true, true);
  app.canvas?.setDirty?.(true, true);
}

function jumpTo(node) {
  const canvas = app.canvas;
  if (!canvas || !node.graph) return;
  if ((canvas.getCurrentGraph?.() ?? canvas.graph) !== node.graph) canvas.setGraph?.(node.graph);
  // Give the canvas a tick to switch graphs before centring.
  setTimeout(() => {
    canvas.centerOnNode?.(node);
    canvas.selectNode?.(node);
    canvas.setDirty?.(true, true);
  }, 50);
}

function fit(ctx, text, max) {
  text = String(text ?? "");
  if (ctx.measureText(text).width <= max) return text;
  while (text && ctx.measureText(text + "…").width > max) text = text.slice(0, -1);
  return text + "…";
}

function isLeftClick(event) {
  return (event.type === "pointerdown" || event.type === "mousedown")
    && (event.button == null || event.button === 0);
}

const keyOf = (node, parents) => [...parents, node].map((n) => n.id).join(".");
const whereOf = (parents) => parents.length
  ? parents.map((parent) => parent.title || "Subgraph").join(" / ")
  : "Main graph";

let closePicker = null;

// Floating input + live result list, in the style of the LoRA chooser.
function openPicker(event, taken, onPick) {
  closePicker?.();
  const box = document.createElement("div");
  box.style.cssText = "position:fixed;z-index:10000;width:340px;padding:6px;border-radius:6px;"
    + "background:var(--comfy-menu-bg,#222);border:1px solid var(--border-color,#4e4e4e);"
    + "box-shadow:0 8px 24px #0008;font:12px sans-serif;color:var(--input-text,#ddd)";
  box.style.left = Math.max(8, Math.min(event.clientX - 20, innerWidth - 360)) + "px";
  box.style.top = Math.max(8, Math.min(event.clientY + 10, innerHeight - 380)) + "px";

  const input = document.createElement("input");
  input.placeholder = "Type a node name…";
  input.style.cssText = "width:100%;box-sizing:border-box;padding:6px 8px;border-radius:4px;"
    + "background:var(--comfy-input-bg,#111);color:inherit;border:1px solid var(--border-color,#4e4e4e)";
  const list = document.createElement("div");
  list.style.cssText = "max-height:310px;overflow-y:auto;margin-top:4px";
  box.append(input, list);
  document.body.append(box);

  let results = [];
  let index = 0;
  const highlight = () => {
    [...list.children].forEach((item, i) => (item.style.background = i === index ? "#3e566b" : ""));
    list.children[index]?.scrollIntoView({ block: "nearest" });
  };
  const choose = (match) => {
    if (!match) return;
    closePicker();
    onPick(match);
  };
  const render = () => {
    const query = input.value.trim();
    const all = query ? findMatches(query) : [...collectNodes()].map(([node, parents]) => ({ node, parents }));
    results = all.filter(({ node, parents }) => !taken.has(keyOf(node, parents))).slice(0, MAX_RESULTS);
    index = 0;
    list.replaceChildren(...results.map((match, i) => {
      const item = document.createElement("div");
      item.style.cssText = "padding:4px 8px;border-radius:4px;cursor:pointer";
      const name = document.createElement("div");
      name.textContent = match.node.title || match.node.type;
      const where = document.createElement("div");
      where.textContent = whereOf(match.parents);
      where.style.cssText = "font-size:10px;opacity:.6";
      item.append(name, where);
      item.onpointermove = () => { index = i; highlight(); };
      item.onclick = () => choose(match);
      return item;
    }));
    if (!results.length) list.textContent = "No nodes match";
    highlight();
  };

  input.oninput = render;
  input.onkeydown = (e) => {
    e.stopPropagation(); // keep ComfyUI shortcuts out of the search box
    if (e.key === "Escape") closePicker();
    else if (e.key === "Enter") { e.preventDefault(); choose(results[index]); }
    else if ((e.key === "ArrowDown" || e.key === "ArrowUp") && results.length) {
      e.preventDefault();
      index = (index + (e.key === "ArrowDown" ? 1 : -1) + results.length) % results.length;
      highlight();
    }
  };
  const outside = (e) => { if (!box.contains(e.target)) closePicker(); };
  closePicker = () => {
    document.removeEventListener("pointerdown", outside, true);
    box.remove();
    closePicker = null;
  };
  render();
  // Wait for the opening click to finish so it doesn't steal focus or close us.
  setTimeout(() => {
    if (!box.isConnected) return;
    document.addEventListener("pointerdown", outside, true);
    input.focus();
  }, 50);
}

// Look shared with the Nougan Lora Loader: pill rows + small switches in theme colours.
function pill(ctx, x, y, w, h) {
  ctx.beginPath();
  if (ctx.roundRect) ctx.roundRect(x, y, w, h, h / 2);
  else ctx.rect(x, y, w, h);
  ctx.fillStyle = LiteGraph.WIDGET_BGCOLOR || "#222";
  ctx.fill();
  ctx.strokeStyle = LiteGraph.WIDGET_OUTLINE_COLOR || "#666";
  ctx.lineWidth = 1;
  ctx.stroke();
}

// state: true = on, false = off, "mid" = some on
function knob(ctx, x, cy, state) {
  ctx.beginPath();
  if (ctx.roundRect) ctx.roundRect(x, cy - 6, 22, 12, 6);
  else ctx.rect(x, cy - 6, 22, 12);
  ctx.fillStyle = "rgba(255,255,255,0.12)";
  ctx.fill();
  ctx.beginPath();
  ctx.arc(x + (state === true ? 16 : state === "mid" ? 11 : 6), cy, 5, 0, Math.PI * 2);
  ctx.fillStyle = state === false ? "#888" : "#89b";
  ctx.fill();
}

const textColor = () => LiteGraph.WIDGET_TEXT_COLOR || "#ddd";
const dimColor = () => LiteGraph.WIDGET_SECONDARY_TEXT_COLOR || "#999";
const allState = (flags) => flags.length && flags.every(Boolean) ? true : flags.some(Boolean) ? "mid" : false;

class AddWidget {
  constructor() {
    this.type = "custom";
    this.name = "nougan_node_bypasser_add";
    this.serialize = false;
  }
  computeSize(width) { return [width, 28]; }
  draw(ctx, node, width, y, height) {
    ctx.save();
    pill(ctx, 8, y + 3, width - 16, 22);
    ctx.fillStyle = textColor();
    ctx.font = "12px Arial";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("＋ Add Node", width / 2, y + 14);
    ctx.restore();
  }
  mouse(event, pos, node) {
    if (!isLeftClick(event)) return false;
    openPicker(event, new Set(node.properties.picked), (match) => node.pick(match));
    return true;
  }
}

class HintWidget {
  constructor() {
    this.type = "custom";
    this.name = "nougan_node_bypasser_hint";
    this.text = "";
    this.serialize = false;
  }
  computeSize(width) { return [width, HINT_HEIGHT]; }
  draw(ctx, node, width, y, height) {
    const flags = node.rows.map((row) => row.match.node.mode === MODE_ACTIVE);
    const cy = y + height / 2;
    ctx.save();
    ctx.font = "12px Arial";
    ctx.textBaseline = "middle";
    ctx.textAlign = "left";
    ctx.fillStyle = dimColor();
    if (flags.length) {
      knob(ctx, 14, cy, allState(flags));
      ctx.fillText("Toggle All", 44, cy);
    } else {
      ctx.fillText(this.text, 14, cy);
    }
    ctx.restore();
  }
  mouse(event, pos, node) {
    if (!isLeftClick(event) || !node.rows.length || pos[0] > 120) return false;
    const targets = node.rows.map((row) => row.match.node);
    setMode(targets, targets.every((n) => n.mode === MODE_ACTIVE) ? MODE_BYPASS : MODE_ACTIVE);
    return true;
  }
}

class NodeRowWidget {
  constructor(match) {
    this.type = "custom";
    this.name = "nougan_node_row";
    this.serialize = false;
    this.match = match;
  }
  computeSize(width) { return [width, ROW_HEIGHT]; }

  draw(ctx, node, width, y, height) {
    const { node: target, parents } = this.match;
    const on = target.mode === MODE_ACTIVE;
    const parentOff = parents.some((parent) => parent.mode !== MODE_ACTIVE);
    const note = target.mode === MODE_MUTED ? "muted" : parentOff ? "parent off" : whereOf(parents);
    const cy = y + height / 2;

    ctx.save();
    pill(ctx, 8, y + 2, width - 16, 22);
    knob(ctx, 14, cy, on);
    ctx.textBaseline = "middle";
    ctx.font = "12px Arial";

    ctx.globalAlpha = on ? 1 : 0.55;
    ctx.textAlign = "left";
    ctx.fillStyle = textColor();
    const name = fit(ctx, target.title || target.type, width - 108);
    ctx.fillText(name, 44, cy);
    const room = width - 114 - ctx.measureText(name).width;
    if (room > 30) {
      ctx.font = "10px Arial";
      ctx.fillStyle = parentOff ? "#d0a45c" : dimColor();
      ctx.textAlign = "right";
      ctx.fillText(fit(ctx, note, room), width - 62, cy);
    }

    ctx.globalAlpha = 1;
    ctx.textAlign = "center";
    ctx.font = "9px Arial";
    ctx.fillStyle = dimColor();
    ctx.fillText("▶", width - 46, cy);
    ctx.font = "14px Arial";
    ctx.fillText("×", width - 22, cy);
    ctx.restore();
  }

  mouse(event, pos, node) {
    if (!isLeftClick(event)) return false;
    const target = this.match.node;
    if (pos[0] >= node.size[0] - 34) node.unpick(this.match);
    else if (pos[0] >= node.size[0] - 58) jumpTo(target);
    else setMode([target], target.mode === MODE_ACTIVE ? MODE_BYPASS : MODE_ACTIVE);
    return true;
  }
}

class NouganSmartNodeBypasser extends LGraphNode {
  constructor(title = NODE_TITLE) {
    super(title);
    this.isVirtualNode = true;
    this.serialize_widgets = false;
    this.properties = this.properties || {};
    this.properties.picked ??= [];
    this.signature = null;
    this.addCustomWidget(new AddWidget());
    this.hint = new HintWidget();
    this.addCustomWidget(this.hint);
    this.size = [MIN_WIDTH, 90];
  }

  configure(info) {
    super.configure(info);
    this.properties.picked ??= [];
    setTimeout(() => {
      // Carry over a search saved by the previous version.
      if (this.properties.search && !this.properties.picked.length) {
        this.properties.picked = findMatches(this.properties.search)
          .map(({ node, parents }) => keyOf(node, parents));
      }
      delete this.properties.search;
      this.refresh(true);
    }, 0);
  }

  pick({ node, parents }) {
    this.properties.picked = [...this.properties.picked, keyOf(node, parents)];
    this.refresh(true);
  }

  unpick({ node, parents }) {
    const key = keyOf(node, parents);
    this.properties.picked = this.properties.picked.filter((k) => k !== key);
    this.refresh(true);
  }

  onAdded() {
    ACTIVE.add(this);
    timer ??= setInterval(() => ACTIVE.forEach((node) => node.refresh()), 500);
    setTimeout(() => this.refresh(true), 0);
  }

  onRemoved() {
    ACTIVE.delete(this);
    closePicker?.();
    if (!ACTIVE.size) {
      clearInterval(timer);
      timer = null;
    }
  }

  get rows() {
    return this.widgets.filter((widget) => widget instanceof NodeRowWidget);
  }

  refresh(force = false) {
    const byKey = new Map([...collectNodes()]
      .map(([node, parents]) => [keyOf(node, parents), { node, parents }]));
    const shown = this.properties.picked.map((key) => byKey.get(key)).filter(Boolean);
    const signature = shown.map(({ node, parents }) => keyOf(node, parents)).join("|");
    this.hint.text = shown.length ? "Click a row to toggle it" : "Add a node to start";

    if (force || signature !== this.signature) {
      this.signature = signature;
      this.widgets.splice(2, this.widgets.length, ...shown.map((match) => new NodeRowWidget(match)));
      this.setSize([Math.max(MIN_WIDTH, this.size[0]), this.computeSize()[1]]);
    } else {
      this.rows.forEach((row, i) => (row.match = shown[i]));
    }
    this.setDirtyCanvas?.(true, false);
  }

  getExtraMenuOptions(canvas, options) {
    const targets = () => this.rows.map((row) => row.match.node);
    options.push(null,
      { content: "Bypass all listed", callback: () => setMode(targets(), MODE_BYPASS) },
      { content: "Enable all listed", callback: () => setMode(targets(), MODE_ACTIVE) },
    );
  }
}

app.registerExtension({
  name: "Winnougan.NouganSmartNodeBypasser",
  registerCustomNodes() {
    NouganSmartNodeBypasser.title = NODE_TITLE;
    LiteGraph.registerNodeType(NODE_TYPE, NouganSmartNodeBypasser);
    NouganSmartNodeBypasser.category = "Nougan/Workflow";
  },
});
