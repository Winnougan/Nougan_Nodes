import { app } from "../../scripts/app.js";
import { api } from "../../scripts/api.js";
import { createNouganPlayer } from "./nougan_video_player.js";

// Settings are ComfyUI's own widget rows; this script only keeps the codec list valid for the
// chosen container and shows the finished video underneath.

// ---------------------------------------------------------------------------
// Load the Nougan Nodes stylesheet.
// ---------------------------------------------------------------------------
(() => {
    const cssUrl = new URL("./css/nougan_nodes_v2.css", import.meta.url).href;
    const link = document.createElement("link");
    link.rel = "stylesheet";
    link.href = cssUrl;
    document.head.appendChild(link);
})();

// Which codecs each container can hold (mirrors FORMAT_CODECS in nougan_video_save.py).
const FORMAT_CODECS = {
    mp4: ["h264", "h265", "av1"],
    webm: ["vp9", "av1"],
    mkv: ["h264", "h265", "av1", "vp9", "ffv1"],
    mov: ["prores_4444", "prores_422", "h264", "h265"],
    gif: ["none (gif)"],
    webp: ["none (gif)"],
};
const widget = (node, name) => node.widgets?.find((w) => w.name === name);

function filterCodecs(node) {
    const format = widget(node, "format"), codec = widget(node, "codec");
    if (!format || !codec) return;
    const allowed = FORMAT_CODECS[format.value] || FORMAT_CODECS.mp4;
    codec.options = { ...codec.options, values: allowed };   // new object: don't touch other nodes' lists
    if (!allowed.includes(codec.value)) codec.value = allowed[0];
    node.graph?.setDirtyCanvas?.(true, true);
}

function fitNode(node) {
    requestAnimationFrame(() => {
        const height = node.computeSize()[1];
        if (height > node.size[1]) node.setSize([node.size[0], height]);
        node.graph?.setDirtyCanvas?.(true, true);
    });
}

// "Stats for nerds": a button above the player that lays a live readout over it.
function addStats(node, player) {
    const make = (tag, css) => { const e = document.createElement(tag); e.style.cssText = css; return e; };
    const wrap = make("div", "position:relative;width:100%;display:none;");
    const button = make("button", "display:block;margin-left:auto;height:22px;padding:0 8px;cursor:pointer;" +
        "font:11px sans-serif;color:#ddd;background:#222;border:1px solid #666;border-radius:11px;");
    button.type = "button";
    button.textContent = "Stats";
    const panel = make("pre", "display:none;position:absolute;left:4px;top:26px;margin:0;padding:6px 8px;z-index:5;" +
        "font:11px/1.5 monospace;color:#fff;background:rgba(0,0,0,.8);border-radius:6px;pointer-events:none;");
    wrap.append(button, player.el, panel);
    let info = {}, timer = null;

    const render = () => {
        const v = player.el.querySelector("video");
        const quality = v?.getVideoPlaybackQuality?.();
        const rows = [
            ["File", info.filename],
            ["Saved as", info.format && `${info.format} / ${info.codec}`],
            ["Resolution", info.width ? `${info.width}x${info.height}` : v?.videoWidth && `${v.videoWidth}x${v.videoHeight}`],
            ["FPS", info.fps && Number(info.fps.toFixed(3))],
            ["Frames", info.frames],
            ["Duration", Number.isFinite(v?.duration) && `${v.duration.toFixed(2)} s`],
            ["Size", info.size && `${(info.size / 1048576).toFixed(2)} MB`],
            ["Avg bitrate", info.size && v?.duration > 0 && `${(info.size * 8 / v.duration / 1e6).toFixed(2)} Mbps`],
            ["Audio", info.audio === undefined ? null : info.audio ? "yes" : "no"],
            ["Playing", info.preview ? "H.264 preview copy" : "saved file"],
            ["Decoded", v && `${v.videoWidth}x${v.videoHeight}`],
            ["On screen", v ? `${v.clientWidth}x${v.clientHeight}` : "no <video> found"],
            ["Dropped", quality && `${quality.droppedVideoFrames} / ${quality.totalVideoFrames}`],
        ];
        panel.textContent = rows.filter(([, val]) => val || val === 0)
            .map(([key, val]) => `${key.padEnd(12)}${val}`).join("\n");
    };
    const stop = () => { clearInterval(timer); timer = null; panel.style.display = "none"; };
    button.addEventListener("pointerdown", (e) => e.stopPropagation());
    button.onclick = () => {
        if (timer) return stop();
        render();
        panel.style.display = "block";
        timer = setInterval(render, 500);
    };
    return { el: wrap, stop, set: (data) => { info = data; wrap.style.display = "block"; render(); fitNode(node); } };
}

function addPlayer(node) {
    const player = createNouganPlayer({ onLayout: () => fitNode(node) });   // hidden until a video loads
    const stats = addStats(node, player);
    const dom = node.addDOMWidget("nougan_video_panel", "nouganVideoPanel", stats.el, { hideOnZoom: false });
    node._nouganStats = stats;
    dom.serialize = false;
    dom.serializeValue = () => undefined;
    dom.computeSize = (width) => [width || 300,
        stats.el.style.display === "none" ? 0 : (player.el.scrollHeight || 200) + 28];
    node._nouganPlayer = player;
}

// The Python node reports `nougan_video` (with an H.264 `preview` proxy for HEVC / ProRes / FFV1);
// `videos` is kept for the older output shape.
api.addEventListener("executed", ({ detail }) => {
    const info = (detail.output?.nougan_video || detail.output?.videos)?.[0];
    const node = info && app.graph.getNodeById(detail.node);
    if (!node?._nouganPlayer) return;
    const src = info.preview || info;        // play the proxy when there is one
    // no `preview=` param here: that is for image thumbnails and breaks video requests
    const params = new URLSearchParams({
        filename: src.filename,
        type: src.type || "output",
        subfolder: src.subfolder || "",
    });
    node._nouganStats.set(info);
    node._nouganPlayer.load(api.apiURL(`/view?${params.toString()}`), { width: info.width, height: info.height });
});

app.registerExtension({
    name: "NouganNodes.VideoSave",
    beforeRegisterNodeDef(nodeType, nodeData) {
        if (nodeData.name !== "NouganVideoSave") return;

        const hook = (name, fn) => {
            const old = nodeType.prototype[name];
            nodeType.prototype[name] = function (...args) {
                const r = old?.apply(this, args);
                fn.apply(this, args);
                return r;
            };
        };

        hook("onNodeCreated", function () {
            const format = widget(this, "format");
            if (format) {
                const callback = format.callback;
                format.callback = (...args) => {
                    const r = callback?.apply(format, args);
                    filterCodecs(this);
                    return r;
                };
            }
            addPlayer(this);
            filterCodecs(this);
        });
        hook("onConfigure", function () { filterCodecs(this); });
        hook("onRemoved", function () { this._nouganPlayer?.destroy(); this._nouganStats?.stop(); });
    },
});
