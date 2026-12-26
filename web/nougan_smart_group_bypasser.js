import { app } from "../../scripts/app.js";

// Independent Nougan implementation inspired by rgthree's Fast Groups Bypasser.
// No rgthree imports are required. Group visibility is stored per node; hiding a
// row never changes the mode of any node in that group.

const NODE_TYPE = "NouganSmartGroupBypasser";
const NODE_TITLE = "Smart Group Bypasser (Nougan)";
const HIDDEN_PROPERTY = "hiddenGroups";
const MODE_BYPASS = 4;
const HEADER_HEIGHT = 28;
const ROW_HEIGHT = 26;
const MIN_WIDTH = 270;
const GROUP_GRAPH = new WeakMap();
const ACTIVE_NODES = new Set();

let refreshInterval = null;
let queuedRefresh = null;

function isPointerDown(event) {
  return event?.type === "pointerdown" || event?.type === "mousedown";
}

function isRightClick(event) {
  return isPointerDown(event) && event.button === 2;
}

function isLeftClick(event) {
  return isPointerDown(event) && (event.button == null || event.button === 0);
}

function consumeEvent(event) {
  event.preventDefault?.();
  event.stopPropagation?.();
  event.stopImmediatePropagation?.();
  event.__nouganSmartGroupHandled = true;
}

function graphId(graph) {
  return graph?.id ?? graph?.rootGraph?.id ?? "root";
}

function groupKey(group) {
  const graph = group.graph ?? GROUP_GRAPH.get(group);
  const id = group.id ?? group._id;
  return id != null
    ? `${graphId(graph)}:id:${id}`
    : `${graphId(graph)}:title:${group.title ?? "Untitled"}`;
}

function collectGroups() {
  const current = app.canvas?.getCurrentGraph?.() ?? app.graph;
  const root = app.rootGraph ?? current?.rootGraph ?? current;
  const groups = [];
  const visited = new Set();

  function visit(graph) {
    if (!graph || visited.has(graph)) return;
    visited.add(graph);
    for (const group of graph._groups ?? graph.groups ?? []) {
      if (!GROUP_GRAPH.has(group)) GROUP_GRAPH.set(group, graph);
      groups.push(group);
    }
    const subgraphs = graph.subgraphs?.values?.();
    if (subgraphs) {
      for (const subgraph of subgraphs) visit(subgraph);
    }
  }

  visit(root);
  groups.sort((a, b) => {
    const aPos = a._pos ?? a.pos ?? [0, 0];
    const bPos = b._pos ?? b.pos ?? [0, 0];
    const aY = Math.floor((aPos[1] ?? 0) / 30);
    const bY = Math.floor((bPos[1] ?? 0) / 30);
    return aY === bY
      ? Math.floor((aPos[0] ?? 0) / 30) - Math.floor((bPos[0] ?? 0) / 30)
      : aY - bY;
  });
  return groups;
}

function groupNodes(group) {
  group.recomputeInsideNodes?.();
  const children = group._children
    ? Array.from(group._children)
    : (group.nodes ?? group._nodes ?? []);
  // Do not require Array.isArray(child.pos): newer LiteGraph versions may use
  // typed vectors. Rejecting those nodes made every click look like "enable".
  return children.filter((child) => child && typeof child === "object" && "mode" in child);
}

function setNodesMode(nodes, mode) {
  const visited = new Set();
  function apply(node) {
    if (!node || visited.has(node)) return;
    visited.add(node);
    node.mode = mode;
    if (node.isSubgraphNode?.() && node.subgraph?.nodes) {
      for (const child of node.subgraph.nodes) apply(child);
    }
  }
  for (const node of nodes) apply(node);
}

function fittedText(ctx, text, maxWidth) {
  text = String(text ?? "");
  if (maxWidth <= 0) return "";
  if (ctx.measureText(text).width <= maxWidth) return text;
  const ellipsis = "…";
  let low = 0;
  let high = text.length;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (ctx.measureText(text.slice(0, middle) + ellipsis).width <= maxWidth) low = middle;
    else high = middle - 1;
  }
  return text.slice(0, low) + ellipsis;
}

function roundedRect(ctx, x, y, width, height, radius) {
  ctx.beginPath();
  if (ctx.roundRect) ctx.roundRect(x, y, width, height, radius);
  else ctx.rect(x, y, width, height);
}

function refreshActiveNodes() {
  if (!ACTIVE_NODES.size) return;
  const groups = collectGroups();
  for (const node of ACTIVE_NODES) {
    if (!node.removed) node.refreshWidgets(groups);
  }
}

function queueRefresh() {
  if (queuedRefresh != null) return;
  queuedRefresh = setTimeout(() => {
    queuedRefresh = null;
    refreshActiveNodes();
  }, 25);
}

// LiteGraph can open the node context menu before a custom widget receives RMB.
// Capture the event at document level, but only consume it when the pointer is
// actually over one of this node's visible group rows.
let rightClickInterceptorInstalled = false;
let lastHandledRightClick = null;

function rightClickRowAtEvent(event) {
  const canvas = app.canvas;
  if (!canvas?.canvas || event.target !== canvas.canvas) return null;
  if (!canvas.convertEventToCanvasOffset) return null;

  const graphPos = canvas.convertEventToCanvasOffset(event);
  const currentGraph = canvas.getCurrentGraph?.() ?? app.graph;
  for (const node of ACTIVE_NODES) {
    if (node.removed || (node.graph && currentGraph && node.graph !== currentGraph)) continue;
    const localX = graphPos[0] - (node.pos?.[0] ?? 0);
    const localY = graphPos[1] - (node.pos?.[1] ?? 0);
    if (localX < 0 || localX > node.size[0] || localY < 0 || localY > node.size[1]) continue;
    const row = node.groupRows.find((widget) => {
      const y = widget.last_y ?? widget.y ?? -Infinity;
      return localY >= y && localY <= y + (widget.height ?? ROW_HEIGHT);
    });
    if (row) return { node, row };
  }
  return null;
}

function handleCapturedRightClick(event) {
  const isContextMenu = event.type === "contextmenu";
  if (!isContextMenu && event.button !== 2) return;

  const now = performance.now();
  const repeatedEvent = lastHandledRightClick
    && now - lastHandledRightClick.time < 1000
    && Math.abs(lastHandledRightClick.x - event.clientX) < 2
    && Math.abs(lastHandledRightClick.y - event.clientY) < 2;
  if (repeatedEvent) {
    consumeEvent(event);
    return;
  }

  const hit = rightClickRowAtEvent(event);
  if (!hit) return;
  lastHandledRightClick = { time: now, x: event.clientX, y: event.clientY };
  consumeEvent(event);
  hit.node.hideGroup(hit.row.group);
}

function installRightClickInterceptor() {
  if (rightClickInterceptorInstalled || !globalThis.document) return;
  rightClickInterceptorInstalled = true;
  for (const type of ["pointerdown", "mousedown", "contextmenu"]) {
    document.addEventListener(type, handleCapturedRightClick, true);
  }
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

class SmartGroupsHeaderWidget {
  constructor(node) {
    this.node = node;
    this.type = "custom";
    this.name = "nougan_smart_groups_header";
    this.label = "";
    this.height = HEADER_HEIGHT;
    this.value = {};
  }

  buttonWidth(node) {
    return node.hiddenKeys.length ? 84 : 66;
  }

  draw(ctx, node, width, posY, height) {
    const hiddenCount = node.hiddenKeys.length;
    const buttonWidth = this.buttonWidth(node);
    const buttonX = width - buttonWidth - 8;
    const cy = posY + height * 0.5;
    const flags = node.groupRows.map((row) => row.toggled);

    ctx.save();
    ctx.font = "12px Arial";
    ctx.textBaseline = "middle";
    ctx.textAlign = "left";
    ctx.fillStyle = dimColor();
    if (flags.length) {
      knob(ctx, 14, cy, allState(flags));
      ctx.fillText("Toggle All", 44, cy);
    } else {
      ctx.fillText(node.lastGroupCount ? "All groups hidden" : "No groups found", 14, cy);
    }

    if (hiddenCount) {
      pill(ctx, buttonX, posY + 3, buttonWidth, height - 6);
      ctx.fillStyle = textColor();
      ctx.textAlign = "center";
      ctx.fillText(`Restore ${hiddenCount}`, buttonX + buttonWidth * 0.5, cy);
    }
    ctx.restore();
  }

  mouse(event, pos, node) {
    if (!isLeftClick(event)) return false;
    const buttonWidth = this.buttonWidth(node);
    if (pos[0] >= node.size[0] - buttonWidth - 7 && node.hiddenKeys.length) {
      consumeEvent(event);
      node.restoreHiddenGroups();
      return true;
    }
    if (pos[0] <= 120 && node.groupRows.length) {
      consumeEvent(event);
      node.handleAction(node.groupRows.every((row) => row.toggled) ? "Bypass all" : "Enable all");
      return true;
    }
    return false;
  }
}

class SmartGroupRowWidget {
  constructor(group, node) {
    this.type = "custom";
    this.name = `group:${groupKey(group)}`;
    this.label = group.title ?? "Untitled group";
    this.height = ROW_HEIGHT;
    this.value = { toggled: false };
    this.options = { on: "yes", off: "no" };
    this.group = group;
    this.node = node;
    this.key = groupKey(group);
  }

  get toggled() {
    return this.value.toggled;
  }

  set toggled(value) {
    this.value.toggled = Boolean(value);
  }

  syncFromGroup() {
    this.label = this.group.title ?? "Untitled group";
    this.toggled = groupNodes(this.group).some((node) => node.mode === LiteGraph.ALWAYS);
  }

  doModeChange(force) {
    const nodes = groupNodes(this.group);
    const hasActiveNode = nodes.some((node) => node.mode === LiteGraph.ALWAYS);
    const enabled = force == null ? !hasActiveNode : Boolean(force);
    setNodesMode(nodes, enabled ? LiteGraph.ALWAYS : MODE_BYPASS);
    this.toggled = enabled;
    this.group.rgthree_hasAnyActiveNode = enabled;
    this.group.graph?.setDirtyCanvas?.(true, false);
    app.canvas?.setDirty?.(true, true);
  }

  navigateToGroup() {
    const canvas = app.canvas;
    if (!canvas) return;
    canvas.centerOnNode?.(this.group);
    const size = this.group._size ?? this.group.size;
    if (size && canvas.canvas && canvas.setZoom) {
      const currentZoom = canvas.ds?.scale || 1;
      const zoomX = canvas.canvas.width / size[0] - 0.02;
      const zoomY = canvas.canvas.height / size[1] - 0.02;
      canvas.setZoom(Math.min(currentZoom, zoomX, zoomY), [
        canvas.canvas.width * 0.5,
        canvas.canvas.height * 0.5,
      ]);
    }
    canvas.setDirty?.(true, true);
  }

  draw(ctx, node, width, posY, height) {
    const lowQuality = (app.canvas?.ds?.scale || 1) <= 0.5;
    const cy = posY + height * 0.5;

    ctx.save();
    pill(ctx, 8, posY + 2, width - 16, 22);
    knob(ctx, 14, cy, this.toggled);
    // group colour tag
    ctx.fillStyle = this.group.color || "#59636d";
    ctx.beginPath();
    ctx.arc(46, cy, 3.5, 0, Math.PI * 2);
    ctx.fill();

    if (!lowQuality) {
      ctx.textBaseline = "middle";
      ctx.font = "12px Arial";
      ctx.textAlign = "left";
      ctx.fillStyle = textColor();
      ctx.globalAlpha = this.toggled ? 1 : 0.55;
      ctx.fillText(fittedText(ctx, this.label, Math.max(20, width - 120)), 55, cy);
      ctx.globalAlpha = 1;
      ctx.textAlign = "center";
      ctx.fillStyle = dimColor();
      ctx.font = "9px Arial";
      ctx.fillText("▶", width - 46, cy);
      ctx.font = "14px Arial";
      ctx.fillText("×", width - 22, cy);
    }
    ctx.restore();
  }

  mouse(event, pos, node) {
    if (isRightClick(event)) {
      consumeEvent(event);
      node.hideGroup(this.group);
      return true;
    }
    if (!isLeftClick(event)) return false;
    consumeEvent(event);
    if (pos[0] >= node.size[0] - 34) {
      node.hideGroup(this.group);
    } else {
      if (pos[0] >= node.size[0] - 58) this.navigateToGroup();
      else this.doModeChange();
      queueRefresh();
    }
    return true;
  }

  serializeValue() {
    return this.value;
  }
}

export class NouganSmartGroupBypasser extends LGraphNode {
  static type = NODE_TYPE;
  static title = NODE_TITLE;
  static category = "Nougan/Workflow";
  static _category = "Nougan/Workflow";
  static exposedActions = ["Bypass all", "Enable all", "Toggle all", "Restore hidden groups"];

  isVirtualNode = true;
  serialize_widgets = false;
  comfyClass = NODE_TYPE;
  removed = false;
  lastGroupCount = 0;

  constructor(title = NODE_TITLE) {
    super(title);
    this.type = NODE_TYPE;
    this.title = title;
    this.properties = this.properties || {};
    this.normalizeHiddenKeys();
    this.widgets = this.widgets || [];
    this.size = [300, 70];
    this.headerWidget = new SmartGroupsHeaderWidget(this);
    this.widgets.push(this.headerWidget);
    this.setSize(this.computeSize());
  }

  static setUp() {
    LiteGraph.registerNodeType(this.type, this);
    this.category = this._category;
  }

  get hiddenKeys() {
    return Array.isArray(this.properties?.[HIDDEN_PROPERTY])
      ? this.properties[HIDDEN_PROPERTY]
      : [];
  }

  get groupRows() {
    return (this.widgets ?? []).filter((widget) => widget instanceof SmartGroupRowWidget);
  }

  normalizeHiddenKeys() {
    const keys = Array.isArray(this.properties[HIDDEN_PROPERTY])
      ? this.properties[HIDDEN_PROPERTY].filter((key) => typeof key === "string")
      : [];
    this.properties[HIDDEN_PROPERTY] = Array.from(new Set(keys));
  }

  configure(info) {
    super.configure(info);
    this.properties = this.properties || {};
    this.normalizeHiddenKeys();
    if (!this.headerWidget) this.headerWidget = new SmartGroupsHeaderWidget(this);
    setTimeout(() => this.refreshWidgets(), 0);
  }

  clone() {
    const cloned = super.clone();
    if (cloned?.properties && globalThis.structuredClone) {
      cloned.properties = structuredClone(cloned.properties);
    }
    return cloned;
  }

  onAdded() {
    this.removed = false;
    ACTIVE_NODES.add(this);
    if (refreshInterval == null) refreshInterval = setInterval(refreshActiveNodes, 500);
    this.refreshWidgets();
  }

  onRemoved() {
    this.removed = true;
    ACTIVE_NODES.delete(this);
    if (!ACTIVE_NODES.size && refreshInterval != null) {
      clearInterval(refreshInterval);
      refreshInterval = null;
    }
  }

  hideGroup(group) {
    const key = groupKey(group);
    if (!this.hiddenKeys.includes(key)) {
      this.properties[HIDDEN_PROPERTY] = [...this.hiddenKeys, key];
    }
    this.refreshWidgets();
  }

  restoreHiddenGroups() {
    if (!this.hiddenKeys.length) return;
    this.properties[HIDDEN_PROPERTY] = [];
    this.refreshWidgets();
  }

  refreshWidgets(groups = collectGroups()) {
    this.normalizeHiddenKeys();
    if (!this.headerWidget) this.headerWidget = new SmartGroupsHeaderWidget(this);

    const oldKeys = this.groupRows.map((row) => row.key);
    const existing = new Map();
    for (const row of this.groupRows) {
      if (!existing.has(row.key)) existing.set(row.key, []);
      existing.get(row.key).push(row);
    }

    const hidden = new Set(this.hiddenKeys);
    const rows = [];
    for (const group of groups) {
      const key = groupKey(group);
      if (hidden.has(key)) continue;
      const row = existing.get(key)?.shift() ?? new SmartGroupRowWidget(group, this);
      row.group = group;
      row.node = this;
      row.key = key;
      row.name = `group:${key}`;
      row.syncFromGroup();
      rows.push(row);
    }

    this.lastGroupCount = groups.length;
    const newKeys = rows.map((row) => row.key);
    const layoutChanged = oldKeys.length !== newKeys.length || oldKeys.some((key, i) => key !== newKeys[i]);
    const desiredWidgets = [this.headerWidget, ...rows];
    for (const widget of this.widgets) {
      if (!desiredWidgets.includes(widget)) widget.onRemove?.();
    }
    this.widgets.splice(0, this.widgets.length, ...desiredWidgets);

    if (layoutChanged) {
      const width = Math.max(MIN_WIDTH, this.size?.[0] ?? MIN_WIDTH);
      this.setSize([width, this.computeSize()[1]]);
    }
    this.setDirtyCanvas?.(true, false);
    app.canvas?.setDirty?.(true, true);
  }

  computeSize(out) {
    const size = super.computeSize(out) ?? [MIN_WIDTH, 70];
    size[0] = Math.max(MIN_WIDTH, size[0]);
    const minimumHeight = LiteGraph.NODE_TITLE_HEIGHT + HEADER_HEIGHT
      + this.groupRows.length * ROW_HEIGHT + 12;
    size[1] = Math.max(minimumHeight, size[1]);
    return size;
  }

  async handleAction(action) {
    if (action === "Restore hidden groups") {
      this.restoreHiddenGroups();
      return;
    }
    const rows = this.groupRows;
    if (action === "Bypass all") {
      for (const row of rows) row.doModeChange(false);
    } else if (action === "Enable all") {
      for (const row of rows) row.doModeChange(true);
    } else if (action === "Toggle all") {
      for (const row of rows) row.doModeChange(!row.toggled);
    } else {
      return;
    }
    queueRefresh();
  }

  getExtraMenuOptions(canvas, options) {
    super.getExtraMenuOptions?.(canvas, options);
    options.push(null,
      { content: "Bypass all visible groups", callback: () => this.handleAction("Bypass all") },
      { content: "Enable all visible groups", callback: () => this.handleAction("Enable all") },
      { content: "Toggle all visible groups", callback: () => this.handleAction("Toggle all") },
      {
        content: `Restore hidden groups${this.hiddenKeys.length ? ` (${this.hiddenKeys.length})` : ""}`,
        disabled: !this.hiddenKeys.length,
        callback: () => this.restoreHiddenGroups(),
      },
    );
    return options;
  }

}

app.registerExtension({
  name: "Winnougan.NouganSmartGroupBypasser",
  setup() {
    installRightClickInterceptor();
  },
  registerCustomNodes() {
    NouganSmartGroupBypasser.setUp();
  },
  loadedGraphNode(node) {
    if (node.type === NODE_TYPE || node.comfyClass === NODE_TYPE) {
      node.normalizeHiddenKeys?.();
      setTimeout(() => node.refreshWidgets?.(), 0);
    }
  },
});
