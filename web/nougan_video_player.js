// Nougan in-node video player.
//
// Replaces the browser's native <video controls> with one slim row of pills, so nothing piles up on
// a narrow node and no volume popup fights the canvas. Pointer / key / wheel events stay off it.
//
//   [▶] [ scrub · time ] [🔊] [volume] [⛶]
//
//   const player = createNouganPlayer({ onLayout: () => resizeNode() });
//   panel.appendChild(player.el);
//   player.load(url, { width, height });     // shows the player and starts playing (muted)
//   player.destroy();                        // call from node.onRemoved
//
// Put this file next to nougan_video_save.js in web/. It injects its own CSS.

const STYLE_ID = "nougan-player-style";

const CSS = `
.nvs-player{display:flex;flex-direction:column;gap:4px;width:100%;box-sizing:border-box;outline:none;
  color:var(--input-text,#ddd);font:11px Arial,sans-serif;user-select:none}
.nvs-stage{position:relative;background:#000;border-radius:8px;overflow:hidden;line-height:0;cursor:pointer}
.nvs-video{display:block;width:100%;max-height:360px;object-fit:contain;background:#000}
.nvs-controls{display:flex;gap:4px}
.nvs-btn,.nvs-pill{box-sizing:border-box;height:22px;border-radius:11px;
  background:var(--comfy-input-bg,#222);border:1px solid var(--border-color,#666)}
.nvs-btn{flex:none;width:28px;padding:0;display:flex;align-items:center;justify-content:center;cursor:pointer;color:inherit}
.nvs-btn:hover,.nvs-btn:focus-visible,.nvs-pill:focus-within{border-color:#89b}
.nvs-btn svg{width:11px;height:11px;fill:currentColor}
.nvs-pill{position:relative;overflow:hidden;
  background-image:linear-gradient(to right,rgba(136,153,187,.35) var(--p,0%),transparent var(--p,0%))}
.nvs-seek{flex:1;min-width:0}
.nvs-vol{flex:none;width:44px}
.nvs-range{position:absolute;inset:0;width:100%;height:100%;margin:0;opacity:0;cursor:ew-resize;touch-action:none}
.nvs-time{display:block;text-align:center;line-height:20px;white-space:nowrap;font-variant-numeric:tabular-nums;pointer-events:none}
.nvs-msg{padding:0 6px;color:#e5534b;font-size:10px}
.nvs-player:fullscreen{background:#000;justify-content:center;padding:16px}
.nvs-player:fullscreen .nvs-video{max-height:calc(100vh - 70px)}
`;

const ICON = {
    play: '<svg viewBox="0 0 16 16"><path d="M4 2.5v11l9-5.5z"/></svg>',
    pause: '<svg viewBox="0 0 16 16"><path d="M3.5 2h3.5v12H3.5zM9 2h3.5v12H9z"/></svg>',
    vol: '<svg viewBox="0 0 16 16"><path d="M2 6h3l4-3.5v11L5 10H2z"/><path d="M11 5.2a4 4 0 0 1 0 5.6M12.8 3.4a6.6 6.6 0 0 1 0 9.2" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>',
    mute: '<svg viewBox="0 0 16 16"><path d="M2 6h3l4-3.5v11L5 10H2z"/><path d="M11.5 6l3.5 4M15 6l-3.5 4" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>',
    fs: '<svg viewBox="0 0 16 16"><path d="M2 6V2h4M10 2h4v4M14 10v4h-4M6 14H2v-4" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>',
};

function ensureStyle() {
    if (document.getElementById(STYLE_ID)) return;
    const s = document.createElement("style");
    s.id = STYLE_ID;
    s.textContent = CSS;
    document.head.appendChild(s);
}

const mk = (tag, cls, text) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
};

const fmt = (t) => {
    if (!Number.isFinite(t) || t < 0) t = 0;
    return `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, "0")}`;
};

export function createNouganPlayer({ muted = true, loop = true, onLayout = null } = {}) {
    ensureStyle();

    const el = mk("div", "nvs-player");
    el.tabIndex = 0;
    el.style.display = "none";

    // ---- picture ----
    const stage = mk("div", "nvs-stage");
    const video = document.createElement("video");
    video.className = "nvs-video";
    video.muted = !!muted;
    video.loop = !!loop;
    video.playsInline = true;
    video.preload = "auto";
    video.controls = false;
    stage.title = "Click to play / pause · double-click for fullscreen";
    stage.append(video);

    // ---- controls: one row of pills ----
    const controls = mk("div", "nvs-controls");
    const seek = mk("input", "nvs-range");
    seek.type = "range"; seek.min = "0"; seek.max = "1000"; seek.step = "1"; seek.value = "0";
    seek.title = "Seek";

    const mkBtn = (icon, title) => {
        const b = mk("button", "nvs-btn");
        b.type = "button";
        b.title = title;
        b.innerHTML = icon;
        return b;
    };
    const playBtn = mkBtn(ICON.play, "Play / pause");
    const time = mk("span", "nvs-time", "0:00 / 0:00");
    const muteBtn = mkBtn(ICON.mute, "Mute / unmute");
    const vol = mk("input", "nvs-range");
    vol.type = "range"; vol.min = "0"; vol.max = "100"; vol.step = "1"; vol.value = "100";
    vol.title = "Volume (drag or scroll)";
    const fsBtn = mkBtn(ICON.fs, "Fullscreen");
    const seekPill = mk("div", "nvs-pill nvs-seek");
    seekPill.append(time, seek);
    const volPill = mk("div", "nvs-pill nvs-vol");
    volPill.append(vol);
    controls.append(playBtn, seekPill, muteBtn, volPill, fsBtn);

    const msg = mk("div", "nvs-msg");
    msg.style.display = "none";
    el.append(stage, controls, msg);

    // ---- state painting ----
    let seeking = false;
    let raf = 0;
    const setFill = (inp) => {
        const span = Number(inp.max) - Number(inp.min) || 1;
        inp.parentElement.style.setProperty("--p", `${((Number(inp.value) - Number(inp.min)) / span) * 100}%`);
    };
    function paint() {
        const dur = video.duration;
        const ok = Number.isFinite(dur) && dur > 0;
        if (!seeking) {
            seek.value = ok ? String(Math.round((video.currentTime / dur) * 1000)) : "0";
            setFill(seek);
        }
        const cur = seeking && ok ? (Number(seek.value) / 1000) * dur : video.currentTime;
        const t = `${fmt(cur)} / ${fmt(ok ? dur : 0)}`;
        if (time.textContent !== t) time.textContent = t;
    }
    function paintPlay() {
        playBtn.innerHTML = video.paused ? ICON.play : ICON.pause;
    }
    function paintVol() {
        const silent = video.muted || video.volume === 0;
        vol.value = String(silent ? 0 : Math.round(video.volume * 100));
        setFill(vol);
        muteBtn.innerHTML = silent ? ICON.mute : ICON.vol;
    }
    function loop_() {
        raf = 0;
        paint();
        if (!video.paused && !video.ended) raf = requestAnimationFrame(loop_);
    }

    // ---- actions ----
    const toggle = () => { if (video.paused) video.play().catch(() => {}); else video.pause(); };
    const toggleFs = () => {
        if (document.fullscreenElement === el) document.exitFullscreen?.();
        else el.requestFullscreen?.().catch?.(() => {});
    };

    playBtn.addEventListener("click", toggle);
    stage.addEventListener("click", toggle);
    stage.addEventListener("dblclick", (e) => { e.preventDefault(); toggleFs(); });
    fsBtn.addEventListener("click", toggleFs);

    muteBtn.addEventListener("click", () => {
        if (video.muted || video.volume === 0) {
            video.muted = false;
            if (video.volume === 0) video.volume = 0.5;
        } else {
            video.muted = true;
        }
    });
    const setVolume = (pct) => {
        const x = Math.max(0, Math.min(100, pct)) / 100;
        video.volume = x;
        video.muted = x === 0;
    };
    vol.addEventListener("input", () => setVolume(Number(vol.value)));
    vol.addEventListener("wheel", (e) => {
        e.preventDefault();
        e.stopPropagation();
        setVolume(Number(vol.value) + (e.deltaY < 0 ? 5 : -5));
    }, { passive: false });

    const endSeek = () => { if (seeking) { seeking = false; paint(); } };
    seek.addEventListener("input", () => {
        seeking = true;
        const dur = video.duration;
        if (Number.isFinite(dur) && dur > 0) video.currentTime = (Number(seek.value) / 1000) * dur;
        setFill(seek);
        paint();
    });
    for (const ev of ["change", "pointerup", "pointercancel", "blur"]) seek.addEventListener(ev, endSeek);

    // keep the controls' pointer / key events away from the canvas and ComfyUI hotkeys
    for (const ev of ["pointerdown", "mousedown", "touchstart", "keydown", "keyup", "dblclick", "contextmenu"]) {
        controls.addEventListener(ev, (e) => e.stopPropagation());
    }
    el.addEventListener("keydown", (e) => {
        e.stopPropagation();
        if (e.target !== el) return;
        if (e.code === "Space") { e.preventDefault(); toggle(); }
        else if (e.code === "ArrowLeft") { e.preventDefault(); video.currentTime = Math.max(0, video.currentTime - 1); }
        else if (e.code === "ArrowRight") { e.preventDefault(); video.currentTime += 1; }
    });
    el.addEventListener("keyup", (e) => e.stopPropagation());

    // ---- video events ----
    video.addEventListener("loadedmetadata", () => {
        if (video.videoWidth > 0 && video.videoHeight > 0) video.style.aspectRatio = `${video.videoWidth} / ${video.videoHeight}`;
        msg.style.display = "none";
        paint();
        onLayout?.();
    });
    video.addEventListener("durationchange", paint);
    video.addEventListener("timeupdate", paint);
    video.addEventListener("volumechange", paintVol);
    video.addEventListener("play", () => { paintPlay(); if (!raf) raf = requestAnimationFrame(loop_); });
    video.addEventListener("pause", () => { paintPlay(); paint(); });
    video.addEventListener("ended", () => { paintPlay(); paint(); });
    video.addEventListener("error", () => {
        msg.textContent = "The browser can't play this file. Turn on preview_proxy, or open the saved file in a player.";
        msg.style.display = "";
        onLayout?.();
    });
    const onFsChange = () => onLayout?.();
    document.addEventListener("fullscreenchange", onFsChange);

    paintPlay();
    paintVol();
    setFill(seek);

    // ---- public ----
    function load(url, meta = {}) {
        msg.style.display = "none";
        el.style.display = "";
        if (meta.width > 0 && meta.height > 0) video.style.aspectRatio = `${meta.width} / ${meta.height}`;
        seeking = false;
        video.src = url;
        video.load();
        video.play().catch(() => {});
        paintPlay();
        paintVol();
        paint();
        onLayout?.();
    }
    function clear() {
        video.pause();
        video.removeAttribute("src");
        video.load();
        el.style.display = "none";
        paint();
    }
    function destroy() {
        if (raf) cancelAnimationFrame(raf);
        raf = 0;
        document.removeEventListener("fullscreenchange", onFsChange);
        try { if (document.fullscreenElement === el) document.exitFullscreen?.(); } catch {}
        video.pause();
        video.removeAttribute("src");
        video.load();
        el.remove();
    }

    return { el, video, load, clear, destroy };
}
