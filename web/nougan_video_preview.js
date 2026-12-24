// web/nougan_video_preview.js — compact player for "Nougan Video Preview".
//  • click the picture to play / pause · drag the pill to scrub
//  • hover + ← → steps one frame · right-click: loop, speed, download
import { app } from "../../scripts/app.js";
import { api } from "../../scripts/api.js";

const NODE_ID = "NouganVideoPreview";

const CSS = `
.ng-vp{display:flex;flex-direction:column;gap:4px;width:100%;height:100%;box-sizing:border-box;outline:none;
  font:12px Arial,sans-serif;color:var(--input-text,#ddd);user-select:none}
.ng-vp-screen{position:relative;flex:1;min-height:0;background:#000;border-radius:8px;overflow:hidden;cursor:pointer}
.ng-vp video{position:absolute;inset:0;width:100%;height:100%;object-fit:contain}
.ng-vp-empty{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;color:#777}
.ng-vp-row{display:flex;gap:4px;flex:0 0 22px}
.ng-vp-btn,.ng-vp-seek{box-sizing:border-box;height:22px;border-radius:11px;
  background:var(--comfy-input-bg,#222);border:1px solid var(--border-color,#666)}
.ng-vp-btn{flex:none;width:28px;padding:0;color:inherit;font:11px Arial,sans-serif;cursor:pointer}
.ng-vp-btn:hover{border-color:#89b}
.ng-vp-seek{position:relative;flex:1;min-width:0;overflow:hidden;cursor:ew-resize;touch-action:none}
.ng-vp-fill{position:absolute;inset:0 auto 0 0;width:0;background:#89b;opacity:.35}
.ng-vp-time{position:relative;display:block;text-align:center;line-height:20px;white-space:nowrap;font-variant-numeric:tabular-nums}
`;

const el = (tag, cls, parent, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  parent?.appendChild(e);
  return e;
};
const clock = (t) => `${Math.floor(t / 60)}:${(t % 60).toFixed(2).padStart(5, "0")}`;

function build(node) {
  const root = el("div", "ng-vp");
  root.tabIndex = 0;
  const screen = el("div", "ng-vp-screen", root);
  const video = el("video", "", screen);
  video.playsInline = true;
  video.muted = true;
  const empty = el("div", "ng-vp-empty", screen, "queue to preview");
  const row = el("div", "ng-vp-row", root);
  const play = el("button", "ng-vp-btn", row, "▶");
  const seek = el("div", "ng-vp-seek", row);
  const fill = el("div", "ng-vp-fill", seek);
  const time = el("span", "ng-vp-time", seek, "0:00.00");
  const mute = el("button", "ng-vp-btn", row, "🔇");

  let info = null;
  const props = node.properties;
  const applyProps = () => {
    video.loop = props.ngLoop !== false;
    video.playbackRate = video.defaultPlaybackRate = props.ngSpeed || 1;
  };
  const paint = () => {
    const d = video.duration || 0;
    fill.style.width = d ? `${(video.currentTime / d) * 100}%` : "0";
    time.textContent = d ? `${clock(video.currentTime)} / ${clock(d)}` : "0:00.00";
    play.textContent = video.paused ? "▶" : "❚❚";
    mute.textContent = video.muted ? "🔇" : "🔊";
  };
  const tick = () => { paint(); if (!video.paused) requestAnimationFrame(tick); };
  const toggle = () => { if (info) video.paused ? video.play().catch(() => {}) : video.pause(); };

  video.addEventListener("play", tick);
  for (const ev of ["pause", "seeked", "loadedmetadata", "volumechange", "ended"]) video.addEventListener(ev, paint);
  video.addEventListener("loadeddata", () => { empty.style.display = "none"; });
  video.addEventListener("error", () => { info = null; empty.style.display = ""; empty.textContent = "preview expired, queue again"; });

  screen.addEventListener("click", toggle);
  play.addEventListener("click", toggle);
  mute.title = "Sound on / off";
  mute.addEventListener("click", () => { video.muted = !video.muted; });

  const seekTo = (e) => {
    const r = seek.getBoundingClientRect();
    if (video.duration) video.currentTime = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * video.duration;
    paint();
  };
  seek.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    video.pause();
    seek.setPointerCapture(e.pointerId);
    seekTo(e);
  });
  seek.addEventListener("pointermove", (e) => { if (seek.hasPointerCapture(e.pointerId)) seekTo(e); });

  root.addEventListener("mouseenter", () => root.focus({ preventScroll: true }));
  root.addEventListener("mouseleave", () => root.blur());
  root.addEventListener("keydown", (e) => {
    if (!info || !["ArrowLeft", "ArrowRight", " "].includes(e.key)) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.key === " ") return toggle();
    video.pause();
    const frame = Math.floor(video.currentTime * info.fps + 0.001) + (e.key === "ArrowRight" ? 1 : -1);
    // aim for the middle of the frame so rounding can't land on its neighbour
    video.currentTime = (Math.max(0, Math.min(info.frames - 1, frame)) + 0.5) / info.fps;
  });

  root.addEventListener("contextmenu", (e) => {
    e.preventDefault();
    e.stopPropagation();
    const LG = window.LiteGraph;
    if (!LG?.ContextMenu) return;
    new LG.ContextMenu([
      { content: `Loop: ${video.loop ? "on" : "off"}`, callback: () => { props.ngLoop = !video.loop; applyProps(); } },
      ...[0.25, 0.5, 1, 2].map((s) => ({
        content: `${(props.ngSpeed || 1) === s ? "● " : ""}Speed ${s}×`,
        callback: () => { props.ngSpeed = s; applyProps(); },
      })),
      { content: "Download MP4", disabled: !info, callback: () => {
        const a = el("a");
        a.href = video.src;
        a.download = info.filename;
        a.click();
      } },
    ], { event: e });
  });
  // keep clicks on the player from dragging the node
  for (const ev of ["pointerdown", "mousedown", "dblclick"]) root.addEventListener(ev, (e) => e.stopPropagation());

  applyProps();
  return {
    root,
    applyProps,
    load(next) {
      info = next;
      empty.style.display = "";
      empty.textContent = "loading…";
      const q = new URLSearchParams({ filename: info.filename, subfolder: info.subfolder, type: info.type });
      video.src = api.apiURL(`/view?${q}`);
      screen.title = `${info.width}×${info.height} · ${info.frames} frames · ${+info.fps.toFixed(3)} fps`;
      applyProps();
      video.play().catch(() => {});
    },
    destroy() { video.pause(); video.removeAttribute("src"); root.remove(); },
  };
}

app.registerExtension({
  name: "Nougan.VideoPreview",
  async beforeRegisterNodeDef(nodeType, nodeData) {
    if (nodeData.name !== NODE_ID) return;
    if (!document.getElementById("ng-vp-css")) el("style", "", document.head, CSS).id = "ng-vp-css";

    const hook = (name, fn) => {
      const old = nodeType.prototype[name];
      nodeType.prototype[name] = function (...args) {
        const r = old?.apply(this, args);
        fn.apply(this, args);
        return r;
      };
    };

    hook("onNodeCreated", function () {
      this.properties ||= {};
      this._ngPlayer = build(this);
      this.addDOMWidget("nougan_video_preview", "div", this._ngPlayer.root, {
        serialize: false, hideOnZoom: false, getMinHeight: () => 200,
      });
      this.setSize([Math.max(this.size[0], 320), Math.max(this.size[1], this.computeSize()[1])]);
    });
    hook("onExecuted", function (message) {
      const info = message?.nougan_video?.[0];
      if (!info) return;
      this.properties.ngVideo = info;          // survives switching workflow tabs
      this._ngPlayer?.load(info);
    });
    hook("onConfigure", function () {
      this._ngPlayer?.applyProps();
      if (this.properties?.ngVideo) this._ngPlayer?.load(this.properties.ngVideo);
    });
    hook("onRemoved", function () { this._ngPlayer?.destroy(); });
  },
});
