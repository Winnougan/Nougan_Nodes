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

function addPlayer(node) {
    const player = createNouganPlayer({ onLayout: () => fitNode(node) });   // hidden until a video loads
    const dom = node.addDOMWidget("nougan_video_panel", "nouganVideoPanel", player.el, { hideOnZoom: false });
    dom.serialize = false;
    dom.serializeValue = () => undefined;
    dom.computeSize = (width) => [width || 300,
        player.el.style.display === "none" ? 0 : (player.el.scrollHeight || 200) + 6];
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
        hook("onRemoved", function () { this._nouganPlayer?.destroy(); });
    },
});
