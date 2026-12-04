"use strict";

/* ------------------------------------------------------------------ *
 * Dockwisp 视频工具箱窗口
 * 渲染器负责：打开 / 拖入视频、预览播放、时间轴剪切、画面裁剪、
 * 区域打码框编辑、输出设置和导出进度。实际的转码由主进程调用 ffmpeg 完成。
 * 坐标一律使用原视频像素（裁剪之前），时间一律使用原视频秒数。
 * ------------------------------------------------------------------ */

const api = window.videoEditor || {};

const $ = (id) => document.getElementById(id);
const ui = {
  fileLine: $("fileLine"),
  openFile: $("openFile"),
  ffBanner: $("ffBanner"),
  chooseFfmpeg: $("chooseFfmpeg"),
  downloadFfmpeg: $("downloadFfmpeg"),
  stage: $("stage"),
  empty: $("empty"),
  dropzone: $("dropzone"),
  dropVeil: $("dropVeil"),
  workspace: $("workspace"),
  infoChips: $("infoChips"),
  viewport: $("viewport"),
  video: $("video"),
  overlay: $("overlay"),
  videoMsg: $("videoMsg"),
  loading: $("loading"),
  playBtn: $("playBtn"),
  backSec: $("backSec"),
  fwdSec: $("fwdSec"),
  backFrame: $("backFrame"),
  fwdFrame: $("fwdFrame"),
  goIn: $("goIn"),
  goOut: $("goOut"),
  curTime: $("curTime"),
  durTime: $("durTime"),
  setIn: $("setIn"),
  setOut: $("setOut"),
  track: $("track"),
  ticks: $("ticks"),
  shadeL: $("shadeL"),
  shadeR: $("shadeR"),
  range: $("range"),
  maskSpan: $("maskSpan"),
  playhead: $("playhead"),
  handleIn: $("handleIn"),
  handleOut: $("handleOut"),
  labelIn: $("labelIn"),
  labelLen: $("labelLen"),
  labelOut: $("labelOut"),
  side: $("side"),
  resetTrim: $("resetTrim"),
  inInput: $("inInput"),
  outInput: $("outInput"),
  inNow: $("inNow"),
  outNow: $("outNow"),
  ratioSeg: $("ratioSeg"),
  clearCrop: $("clearCrop"),
  cropInfo: $("cropInfo"),
  addMask: $("addMask"),
  maskCount: $("maskCount"),
  maskEmpty: $("maskEmpty"),
  maskList: $("maskList"),
  formatSeg: $("formatSeg"),
  widthSelect: $("widthSelect"),
  customWidth: $("customWidth"),
  gifFpsRow: $("gifFpsRow"),
  gifFps: $("gifFps"),
  qualitySeg: $("qualitySeg"),
  speedSelect: $("speedSelect"),
  removeAudio: $("removeAudio"),
  removeAudioRow: $("removeAudioRow"),
  removeAudioText: $("removeAudioText"),
  exportBar: $("exportBar"),
  exIdle: $("exIdle"),
  exRunning: $("exRunning"),
  exDone: $("exDone"),
  exError: $("exError"),
  summary: $("summary"),
  exportBtn: $("exportBtn"),
  progressLabel: $("progressLabel"),
  progressPct: $("progressPct"),
  progressBar: $("progressBar"),
  cancelBtn: $("cancelBtn"),
  doneText: $("doneText"),
  openOutput: $("openOutput"),
  revealOutput: $("revealOutput"),
  doneClose: $("doneClose"),
  errorText: $("errorText"),
  errorBack: $("errorBack"),
  retryBtn: $("retryBtn"),
  toast: $("toast"),
  recBar: $("recBar"),
  recText: $("recText"),
  recActions: $("recActions"),
  recReveal: $("recReveal"),
  recDiscard: $("recDiscard"),
  recSave: $("recSave"),
  recConfirm: $("recConfirm"),
  recConfirmNo: $("recConfirmNo"),
  recConfirmYes: $("recConfirmYes"),
};

const RATIOS = { free: 0, "16:9": 16 / 9, "4:3": 4 / 3, "1:1": 1, "9:16": 9 / 16 };
const HANDLES = ["nw", "n", "ne", "e", "se", "s", "sw", "w"];
const DRAG_THRESHOLD = 3; // display px before a press becomes a drawn box
const MIN_BOX = 8; // source px

// --- State ---------------------------------------------------------------

let ffmpeg = { available: false };
let loadToken = 0;
let toastTimer = null;
let pendingOpen = null;
let maskSeq = 0;
let rafId = 0;

const state = freshState();

function freshState() {
  return {
    path: null,
    info: null, // probe result (may be partial)
    probeFailed: false,
    fallbackDuration: 0,
    playable: false,
    videoW: 0,
    videoH: 0,
    W: 0, // frame width in source px
    H: 0,
    duration: 0,
    time: 0,
    trim: { start: 0, end: 0 },
    trimInit: false,
    crop: null, // { x, y, width, height } in source px
    ratio: "free",
    masks: [], // { id, x, y, width, height, mode, strength, start, end }
    selectedMask: null,
    tool: "none",
    scale: 1, // display px per source px
    out: {
      format: "mp4",
      width: "original",
      customWidth: "",
      quality: "high",
      speed: 1,
      removeAudio: false,
      gifFps: 15,
    },
    exporting: false,
    lastOutput: null,
  };
}

// --- Helpers ---------------------------------------------------------------

function call(name, ...args) {
  const fn = api[name];
  if (typeof fn !== "function") return undefined;
  return fn.apply(api, args);
}

function showToast(message) {
  ui.toast.hidden = false;
  ui.toast.textContent = message;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (ui.toast.hidden = true), 2200);
}

function clamp(v, lo, hi) {
  return Math.min(hi, Math.max(lo, v));
}

function formatBytes(bytes) {
  if (typeof bytes !== "number" || !Number.isFinite(bytes) || bytes < 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes / 1024;
  let i = 0;
  while (value >= 1024 && i < units.length - 1) {
    value /= 1024;
    i += 1;
  }
  return `${value >= 10 ? value.toFixed(0) : value.toFixed(1)} ${units[i]}`;
}

function pad(n, len = 2) {
  return String(n).padStart(len, "0");
}

/** mm:ss.cc, or h:mm:ss.cc for long videos. */
function formatTime(sec, forceHours) {
  if (!Number.isFinite(sec) || sec < 0) sec = 0;
  const cs = Math.round(sec * 100);
  const h = Math.floor(cs / 360000);
  const m = Math.floor((cs % 360000) / 6000);
  const s = Math.floor((cs % 6000) / 100);
  const c = cs % 100;
  const hours = forceHours ?? state.duration >= 3600;
  return hours ? `${h}:${pad(m)}:${pad(s)}.${pad(c)}` : `${pad(m + h * 60)}:${pad(s)}.${pad(c)}`;
}

function formatShort(sec) {
  if (!Number.isFinite(sec) || sec < 0) sec = 0;
  const total = Math.round(sec);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return h ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

/** Accepts "83.5", "1:23.5", "1:02:03.25". Returns NaN when invalid. */
function parseTime(text) {
  const raw = String(text || "").trim().replace(/：/g, ":");
  if (!raw) return NaN;
  if (!/^[\d:.]+$/.test(raw)) return NaN;
  const parts = raw.split(":");
  if (parts.length > 3 || parts.some((p) => p === "" || Number.isNaN(Number(p)))) return NaN;
  return parts.reduce((acc, p) => acc * 60 + Number(p), 0);
}

function baseName(p) {
  return String(p || "").split(/[\\/]/).pop() || "";
}

function fps() {
  const f = state.info && Number(state.info.fps);
  return Number.isFinite(f) && f > 0 && f < 1000 ? f : 30;
}
function frameDur() {
  return 1 / fps();
}
function minTrim() {
  return Math.max(0.05, frameDur());
}

function hasAudio() {
  if (state.info && typeof state.info.hasAudio === "boolean") return state.info.hasAudio;
  return true; // unknown: allow audio options
}

function isFullTrim() {
  return state.trim.start <= 0.001 && state.trim.end >= state.duration - 0.001;
}

function isFullCrop(c) {
  return !c || (c.x <= 0 && c.y <= 0 && c.width >= state.W && c.height >= state.H);
}

function effectiveWidth() {
  return state.crop && !isFullCrop(state.crop) ? Math.round(state.crop.width) : state.W;
}
function effectiveHeight() {
  return state.crop && !isFullCrop(state.crop) ? Math.round(state.crop.height) : state.H;
}

function even(n) {
  return Math.max(2, Math.floor(n / 2) * 2);
}

function applyTheme(next) {
  const theme = next === "dark" ? "dark" : "light";
  document.documentElement.dataset.theme = theme;
  document.documentElement.style.colorScheme = theme;
}

// --- Frame geometry ----------------------------------------------------------

/**
 * Frame size in source px. Prefer probe size; if the browser reports the
 * swapped aspect (rotation metadata), follow the displayed orientation since
 * ffmpeg auto-rotates before filters run.
 */
function resolveFrameSize() {
  const pw = Number(state.info && state.info.width) || 0;
  const ph = Number(state.info && state.info.height) || 0;
  const vw = state.videoW;
  const vh = state.videoH;
  if (pw > 0 && ph > 0) {
    if (vw > 0 && vh > 0) {
      const pa = pw / ph;
      const va = vw / vh;
      if (Math.abs(pa - va) > 0.02 && Math.abs(ph / pw - va) < 0.02) return { W: ph, H: pw };
    }
    return { W: pw, H: ph };
  }
  return { W: vw, H: vh };
}

/** Place the overlay exactly over the picture that object-fit: contain draws. */
function layoutOverlay() {
  const vpW = ui.viewport.clientWidth;
  const vpH = ui.viewport.clientHeight;
  if (!state.W || !state.H || !vpW || !vpH) {
    ui.overlay.style.width = "0px";
    ui.overlay.style.height = "0px";
    return;
  }
  const scale = Math.min(vpW / state.W, vpH / state.H);
  const dw = state.W * scale;
  const dh = state.H * scale;
  state.scale = scale;
  ui.overlay.style.left = `${(vpW - dw) / 2}px`;
  ui.overlay.style.top = `${(vpH - dh) / 2}px`;
  ui.overlay.style.width = `${dw}px`;
  ui.overlay.style.height = `${dh}px`;
  renderBoxes();
}

/** Pointer position → source px, clamped to the frame. */
function toSource(event) {
  const rect = ui.overlay.getBoundingClientRect();
  const s = state.scale || 1;
  return {
    x: clamp((event.clientX - rect.left) / s, 0, state.W),
    y: clamp((event.clientY - rect.top) / s, 0, state.H),
  };
}

/** Rectangle from a fixed anchor to a moving point, optional aspect ratio, kept inside the frame. */
function anchoredRect(ax, ay, px, py, ratio) {
  const sx = px >= ax ? 1 : -1;
  const sy = py >= ay ? 1 : -1;
  const maxW = sx > 0 ? state.W - ax : ax;
  const maxH = sy > 0 ? state.H - ay : ay;
  let w = Math.min(Math.abs(px - ax), maxW);
  let h = Math.min(Math.abs(py - ay), maxH);
  if (ratio) {
    if (w / Math.max(h, 0.0001) > ratio) h = w / ratio;
    else w = h * ratio;
    if (w > maxW) { w = maxW; h = w / ratio; }
    if (h > maxH) { h = maxH; w = h * ratio; }
  }
  return {
    x: sx > 0 ? ax : ax - w,
    y: sy > 0 ? ay : ay - h,
    width: w,
    height: h,
  };
}

/** Resize rect r0 by dragging handle h to point p. */
function resizeRect(r0, h, p, ratio) {
  const left = r0.x;
  const top = r0.y;
  const right = r0.x + r0.width;
  const bottom = r0.y + r0.height;

  if (h.length === 2) {
    const ax = h.includes("w") ? right : left;
    const ay = h.includes("n") ? bottom : top;
    return anchoredRect(ax, ay, p.x, p.y, ratio);
  }

  if (h === "e" || h === "w") {
    const fixed = h === "e" ? left : right;
    const maxW = h === "e" ? state.W - fixed : fixed;
    let w = clamp(h === "e" ? p.x - fixed : fixed - p.x, MIN_BOX, maxW);
    let hh = r0.height;
    let y = r0.y;
    if (ratio) {
      const cy = r0.y + r0.height / 2;
      const maxH = 2 * Math.min(cy, state.H - cy);
      hh = w / ratio;
      if (hh > maxH) { hh = maxH; w = hh * ratio; }
      y = cy - hh / 2;
    }
    return { x: h === "e" ? fixed : fixed - w, y, width: w, height: hh };
  }

  // n / s
  const fixed = h === "s" ? top : bottom;
  const maxH = h === "s" ? state.H - fixed : fixed;
  let hh = clamp(h === "s" ? p.y - fixed : fixed - p.y, MIN_BOX, maxH);
  let w = r0.width;
  let x = r0.x;
  if (ratio) {
    const cx = r0.x + r0.width / 2;
    const maxW = 2 * Math.min(cx, state.W - cx);
    w = hh * ratio;
    if (w > maxW) { w = maxW; hh = w / ratio; }
    x = cx - w / 2;
  }
  return { x, y: h === "s" ? fixed : fixed - hh, width: w, height: hh };
}

function moveRect(r0, dx, dy) {
  return {
    x: clamp(r0.x + dx, 0, state.W - r0.width),
    y: clamp(r0.y + dy, 0, state.H - r0.height),
    width: r0.width,
    height: r0.height,
  };
}

/** Largest rect of the given ratio centred inside `inside` (defaults to the frame). */
function fitRatio(ratio, inside) {
  const box = inside || { x: 0, y: 0, width: state.W, height: state.H };
  let w = box.width;
  let h = w / ratio;
  if (h > box.height) { h = box.height; w = h * ratio; }
  return { x: box.x + (box.width - w) / 2, y: box.y + (box.height - h) / 2, width: w, height: h };
}

function roundRect(r) {
  const x = Math.round(r.x);
  const y = Math.round(r.y);
  return {
    x,
    y,
    width: Math.max(1, Math.min(Math.round(r.width), state.W - x)),
    height: Math.max(1, Math.min(Math.round(r.height), state.H - y)),
  };
}

/** ffmpeg (yuv420p / libx264) needs even crop sizes. */
function cropForExport(c) {
  const x = Math.floor(c.x / 2) * 2;
  const y = Math.floor(c.y / 2) * 2;
  const width = Math.min(even(c.width), Math.floor((state.W - x) / 2) * 2);
  const height = Math.min(even(c.height), Math.floor((state.H - y) / 2) * 2);
  return { x, y, width, height };
}

// --- Box rendering -----------------------------------------------------------

let cropEl = null;
const maskEls = new Map();

function makeBox(kind) {
  const el = document.createElement("div");
  el.className = `box ${kind}`;
  const tag = document.createElement("span");
  tag.className = "box-tag";
  el.appendChild(tag);
  for (const h of HANDLES) {
    const handle = document.createElement("span");
    handle.className = "h";
    handle.dataset.h = h;
    el.appendChild(handle);
  }
  ui.overlay.appendChild(el);
  return el;
}

function placeBox(el, r) {
  const s = state.scale;
  el.style.left = `${r.x * s}px`;
  el.style.top = `${r.y * s}px`;
  el.style.width = `${r.width * s}px`;
  el.style.height = `${r.height * s}px`;
  el.classList.toggle("tag-below", r.y * s < 24);
}

function maskActiveAt(m, t) {
  const start = m.start ?? 0;
  const end = m.end ?? state.duration;
  return t >= start - 0.001 && t <= end + 0.001;
}

function renderBoxes() {
  ui.overlay.className = `overlay tool-${state.tool}`;
  ui.overlay.classList.toggle("audio-only", state.out.format === "mp3");

  if (state.crop) {
    if (!cropEl) {
      cropEl = makeBox("crop-box");
      cropEl.dataset.kind = "crop";
    }
    placeBox(cropEl, state.crop);
    cropEl.firstChild.textContent = `${Math.round(state.crop.width)} × ${Math.round(state.crop.height)}`;
  } else if (cropEl) {
    cropEl.remove();
    cropEl = null;
  }

  const ids = new Set(state.masks.map((m) => m.id));
  for (const [id, el] of maskEls) {
    if (!ids.has(id)) {
      el.remove();
      maskEls.delete(id);
    }
  }
  state.masks.forEach((m, index) => {
    let el = maskEls.get(m.id);
    if (!el) {
      el = makeBox("mask-box");
      el.dataset.kind = "mask";
      el.dataset.id = String(m.id);
      maskEls.set(m.id, el);
    }
    placeBox(el, m);
    el.classList.toggle("blur", m.mode === "blur");
    el.classList.toggle("selected", m.id === state.selectedMask);
    el.classList.toggle("inactive", !maskActiveAt(m, state.time));
    el.firstChild.textContent = `${index + 1} ${m.mode === "blur" ? "模糊" : "马赛克"}`;
  });
}

function updateMaskActivity() {
  for (const m of state.masks) {
    const el = maskEls.get(m.id);
    if (el) el.classList.toggle("inactive", !maskActiveAt(m, state.time));
  }
}

// --- Overlay pointer interaction --------------------------------------------

let drag = null;

ui.overlay.addEventListener("pointerdown", (event) => {
  if (event.button !== 0 || state.exporting) return;
  if (state.tool === "none" || state.out.format === "mp3") {
    togglePlay();
    return;
  }
  event.preventDefault();
  pauseVideo();
  const p = toSource(event);
  const handleEl = event.target.closest(".h");
  const boxEl = event.target.closest(".box");
  const start = { x: event.clientX, y: event.clientY, p };

  if (state.tool === "crop") {
    if (boxEl && boxEl.dataset.kind === "crop") {
      drag = { kind: "crop", op: handleEl ? "resize" : "move", handle: handleEl && handleEl.dataset.h, r0: { ...state.crop }, start };
    } else {
      drag = { kind: "crop", op: "draw", start, began: false };
    }
  } else if (state.tool === "mask") {
    if (boxEl && boxEl.dataset.kind === "mask") {
      const id = Number(boxEl.dataset.id);
      const m = state.masks.find((x) => x.id === id);
      if (!m) return;
      selectMask(id);
      drag = { kind: "mask", id, op: handleEl ? "resize" : "move", handle: handleEl && handleEl.dataset.h, r0: { x: m.x, y: m.y, width: m.width, height: m.height }, start };
    } else {
      drag = { kind: "mask", op: "draw", start, began: false, id: null };
    }
  }
  if (drag) ui.overlay.setPointerCapture(event.pointerId);
});

ui.overlay.addEventListener("pointermove", (event) => {
  if (!drag) return;
  const p = toSource(event);
  const ratio = drag.kind === "crop" ? RATIOS[state.ratio] : 0;
  let rect;

  if (drag.op === "draw") {
    if (!drag.began) {
      const moved = Math.hypot(event.clientX - drag.start.x, event.clientY - drag.start.y);
      if (moved < DRAG_THRESHOLD) return;
      drag.began = true;
      if (drag.kind === "mask") {
        const m = newMask({ x: drag.start.p.x, y: drag.start.p.y, width: 0, height: 0 });
        drag.id = m.id;
      }
    }
    rect = anchoredRect(drag.start.p.x, drag.start.p.y, p.x, p.y, ratio);
  } else if (drag.op === "move") {
    rect = moveRect(drag.r0, p.x - drag.start.p.x, p.y - drag.start.p.y);
  } else {
    rect = resizeRect(drag.r0, drag.handle, p, ratio);
  }

  if (drag.kind === "crop") {
    state.crop = rect;
    renderBoxes();
    renderCropInfo();
  } else {
    const m = state.masks.find((x) => x.id === drag.id);
    if (!m) return;
    Object.assign(m, rect);
    renderBoxes();
    updateMaskDims(m);
  }
});

function endDrag(event) {
  if (!drag) return;
  const d = drag;
  drag = null;
  try { ui.overlay.releasePointerCapture(event.pointerId); } catch { /* already released */ }

  if (d.kind === "crop") {
    if (d.op === "draw" && !d.began) return;
    if (state.crop && (state.crop.width < MIN_BOX || state.crop.height < MIN_BOX)) {
      state.crop = d.r0 || null;
    }
    if (state.crop) state.crop = roundRect(state.crop);
    if (isFullCrop(state.crop)) state.crop = null;
    renderAll();
    return;
  }

  // mask
  if (d.op === "draw" && !d.began) {
    selectMask(null);
    return;
  }
  const m = state.masks.find((x) => x.id === d.id);
  if (!m) return;
  if (m.width < MIN_BOX || m.height < MIN_BOX) {
    if (d.op === "draw") {
      removeMask(m.id);
      return;
    }
    Object.assign(m, d.r0);
  }
  Object.assign(m, roundRect(m));
  renderAll();
}
ui.overlay.addEventListener("pointerup", endDrag);
ui.overlay.addEventListener("pointercancel", endDrag);

// --- Tools ----------------------------------------------------------------------

const TOOL_HINT = {
  none: "点击画面可播放或暂停",
  crop: "在画面上拖出裁剪框，拖动边角调整大小",
  mask: "在画面上拖出要遮挡的区域，可以加多个",
};

function setTool(tool) {
  if (state.out.format === "mp3" && tool !== "none") return;
  // The tool hint used to live in the toolstrip; now it's a one-off toast so the row stays short.
  if (tool !== "none" && state.tool !== tool && state.path) {
    const empty = tool === "crop" ? !state.crop : state.masks.length === 0;
    if (empty) showToast(TOOL_HINT[tool]);
  }
  state.tool = tool;
  for (const btn of document.querySelectorAll("[data-tool]")) {
    btn.setAttribute("aria-pressed", String(btn.dataset.tool === tool));
  }
  ui.overlay.title = tool === "none" && state.path ? TOOL_HINT.none : "";
  if (tool !== "none") pauseVideo();
  renderBoxes();
}

for (const btn of document.querySelectorAll("[data-tool]")) {
  btn.addEventListener("click", () => setTool(btn.dataset.tool));
}

// --- Crop panel --------------------------------------------------------------

function setRatio(key) {
  state.ratio = key;
  const ratio = RATIOS[key];
  if (ratio) {
    state.crop = roundRect(fitRatio(ratio, state.crop || undefined));
    if (isFullCrop(state.crop)) state.crop = null;
    if (state.tool !== "crop") setTool("crop");
  }
  renderAll();
}

for (const btn of ui.ratioSeg.querySelectorAll("[data-ratio]")) {
  btn.addEventListener("click", () => setRatio(btn.dataset.ratio));
}
ui.clearCrop.addEventListener("click", () => {
  state.crop = null;
  renderAll();
});

function renderCropInfo() {
  for (const btn of ui.ratioSeg.querySelectorAll("[data-ratio]")) {
    btn.setAttribute("aria-pressed", String(btn.dataset.ratio === state.ratio));
  }
  ui.clearCrop.hidden = !state.crop;
  if (state.crop) {
    const c = state.crop;
    ui.cropInfo.textContent = `${Math.round(c.width)} × ${Math.round(c.height)}，左上角 (${Math.round(c.x)}, ${Math.round(c.y)})`;
  } else {
    ui.cropInfo.textContent = state.W
      ? `未裁剪，原始画面 ${state.W} × ${state.H}。切到“裁剪”后在画面上拖出裁剪框`
      : "切到“裁剪”后在画面上拖出裁剪框";
  }
}

// --- Masks --------------------------------------------------------------------

function newMask(rect) {
  maskSeq += 1;
  const m = {
    id: maskSeq,
    x: rect.x,
    y: rect.y,
    width: rect.width,
    height: rect.height,
    mode: "mosaic",
    strength: 6,
    start: null,
    end: null,
  };
  state.masks.push(m);
  state.selectedMask = m.id;
  renderMaskList();
  renderBoxes();
  return m;
}

function removeMask(id) {
  state.masks = state.masks.filter((m) => m.id !== id);
  if (state.selectedMask === id) state.selectedMask = null;
  renderAll();
}

function selectMask(id) {
  if (state.selectedMask === id) return;
  state.selectedMask = id;
  for (const li of ui.maskList.children) {
    li.classList.toggle("selected", Number(li.dataset.id) === id);
  }
  renderBoxes();
  renderTimeline();
}

ui.addMask.addEventListener("click", () => {
  if (!state.W) return;
  const area = state.crop || { x: 0, y: 0, width: state.W, height: state.H };
  // Place new boxes near the centre of the visible (cropped) area, nudged so they don't stack exactly.
  const offset = (state.masks.length % 5) * 0.04;
  const x = area.x + area.width * (0.35 + offset);
  const y = area.y + area.height * (0.4 + offset);
  newMask(roundRect({
    x,
    y,
    width: Math.min(area.width * 0.3, state.W - x),
    height: Math.min(area.height * 0.2, state.H - y),
  }));
  setTool("mask");
  renderAll();
});

function updateMaskDims(m) {
  const li = ui.maskList.querySelector(`[data-id="${m.id}"] .mi-dim`);
  if (li) li.textContent = `${Math.round(m.width)} × ${Math.round(m.height)}`;
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

function renderMaskList() {
  ui.maskList.textContent = "";
  ui.maskCount.textContent = state.masks.length ? `${state.masks.length}` : "";
  ui.maskEmpty.hidden = state.masks.length > 0;

  state.masks.forEach((m, index) => {
    const li = el("li", "mask-item");
    li.dataset.id = String(m.id);
    li.classList.toggle("selected", m.id === state.selectedMask);
    li.addEventListener("pointerdown", () => selectMask(m.id));

    const head = el("div", "mi-head");
    head.appendChild(el("span", "mi-name", `打码 ${index + 1}`));
    head.appendChild(el("span", "mi-dim", `${Math.round(m.width)} × ${Math.round(m.height)}`));
    const del = el("button", "icon-button mi-del");
    del.type = "button";
    del.title = "删除这个打码框";
    del.setAttribute("aria-label", `删除打码 ${index + 1}`);
    del.innerHTML = '<svg viewBox="0 0 24 24"><path d="M5 7h14M10 7V5h4v2M7 7l1 12h8l1-12"/></svg>';
    del.addEventListener("click", (e) => {
      e.stopPropagation();
      removeMask(m.id);
    });
    head.appendChild(del);
    li.appendChild(head);

    const row = el("div", "mi-row");
    const seg = el("div", "seg");
    seg.setAttribute("role", "group");
    seg.setAttribute("aria-label", "打码方式");
    for (const [mode, label] of [["mosaic", "马赛克"], ["blur", "模糊"]]) {
      const b = el("button", "seg-button", label);
      b.type = "button";
      b.setAttribute("aria-pressed", String(m.mode === mode));
      b.addEventListener("click", () => {
        m.mode = mode;
        renderMaskList();
        renderBoxes();
      });
      seg.appendChild(b);
    }
    row.appendChild(seg);
    const range = el("input", "mi-strength");
    range.type = "range";
    range.min = "1";
    range.max = "10";
    range.step = "1";
    range.value = String(m.strength);
    range.title = "强度";
    range.setAttribute("aria-label", "强度");
    const sval = el("span", "mi-sval", String(m.strength));
    range.addEventListener("input", () => {
      m.strength = Number(range.value);
      sval.textContent = range.value;
    });
    row.appendChild(range);
    row.appendChild(sval);
    li.appendChild(row);

    const time = el("div", "mi-time");
    const startBtn = el("button", `mini-button${m.start != null ? " set" : ""}`, m.start != null ? `从 ${formatTime(m.start)}` : "从 片头");
    startBtn.type = "button";
    startBtn.title = "把当前播放位置设为开始";
    startBtn.addEventListener("click", () => setMaskTime(m, "start"));
    const endBtn = el("button", `mini-button${m.end != null ? " set" : ""}`, m.end != null ? `到 ${formatTime(m.end)}` : "到 片尾");
    endBtn.type = "button";
    endBtn.title = "把当前播放位置设为结束";
    endBtn.addEventListener("click", () => setMaskTime(m, "end"));
    const whole = el("button", "link-button", "整段");
    whole.type = "button";
    whole.title = "整段都打码";
    whole.disabled = m.start == null && m.end == null;
    whole.addEventListener("click", () => {
      m.start = null;
      m.end = null;
      renderMaskList();
      renderBoxes();
      renderTimeline();
    });
    time.append(startBtn, endBtn, whole);
    li.appendChild(time);

    ui.maskList.appendChild(li);
  });
}

function setMaskTime(m, which) {
  const t = Math.round(state.time * 1000) / 1000;
  selectMask(m.id);
  if (which === "start") {
    m.start = t <= 0.001 ? null : t;
    if (m.end != null && m.end <= t) m.end = null;
  } else {
    m.end = t >= state.duration - 0.001 ? null : t;
    if (m.start != null && m.start >= t) m.start = null;
    if (m.end != null && m.end <= 0) m.end = null;
  }
  renderMaskList();
  renderBoxes();
  renderTimeline();
}

// --- Playback -------------------------------------------------------------------

function pauseVideo() {
  if (!ui.video.paused) ui.video.pause();
}

function togglePlay() {
  if (!state.playable) return;
  if (ui.video.paused) {
    const t = ui.video.currentTime;
    if (t < state.trim.start - 0.05 || t >= state.trim.end - 0.05) {
      ui.video.currentTime = state.trim.start;
    }
    ui.video.play().catch(() => {});
  } else {
    ui.video.pause();
  }
}

function setTime(t) {
  const next = clamp(t, 0, state.duration || 0);
  state.time = next;
  if (state.playable) ui.video.currentTime = next;
  renderTimeState();
}

function step(delta) {
  pauseVideo();
  const base = state.playable ? ui.video.currentTime : state.time;
  setTime(base + delta);
}

function frameStep(dir) {
  pauseVideo();
  const fd = frameDur();
  const base = state.playable ? ui.video.currentTime : state.time;
  const index = Math.round(base / fd) + dir;
  setTime(index * fd + (dir > 0 ? 0.0005 : 0));
}

function tick() {
  rafId = 0;
  if (!state.playable) return;
  state.time = ui.video.currentTime;
  if (!ui.video.paused && state.time >= state.trim.end - 0.005 && state.trim.end < state.duration - 0.001) {
    ui.video.pause();
    ui.video.currentTime = state.trim.end;
    state.time = state.trim.end;
  }
  renderTimeState();
  if (!ui.video.paused) rafId = requestAnimationFrame(tick);
}

ui.video.addEventListener("play", () => {
  ui.playBtn.classList.add("playing");
  ui.playBtn.setAttribute("aria-label", "暂停");
  if (!rafId) rafId = requestAnimationFrame(tick);
});
ui.video.addEventListener("pause", () => {
  ui.playBtn.classList.remove("playing");
  ui.playBtn.setAttribute("aria-label", "播放");
  tick();
});
ui.video.addEventListener("seeked", () => {
  if (fixingDuration) {
    // Fallback when durationchange didn't arrive: the seek clamped to the real end.
    const end = ui.video.currentTime;
    if (!videoDuration() && Number.isFinite(end) && end > 0 && end < 1e100) {
      state.fallbackDuration = end;
    }
    if (videoDuration() || state.fallbackDuration) {
      fixingDuration = false;
      ui.video.currentTime = 0;
      state.time = 0;
      applyMeta(loadToken);
    }
    return;
  }
  state.time = ui.video.currentTime;
  renderTimeState();
});
ui.video.addEventListener("timeupdate", () => {
  if (fixingDuration) return;
  if (ui.video.paused) {
    state.time = ui.video.currentTime;
    renderTimeState();
  }
});

/*
 * Recorded WebM often has no duration in its header, so the element reports
 * Infinity. Seeking far past the end makes Chromium scan the file and fire
 * durationchange with the real value; then jump back to the start.
 */
let fixingDuration = false;
function videoDuration() {
  const d = ui.video.duration;
  return Number.isFinite(d) && d > 0 ? d : 0;
}

ui.video.addEventListener("loadedmetadata", () => {
  const token = loadToken;
  if (!state.path) return;
  state.playable = true;
  state.videoW = ui.video.videoWidth;
  state.videoH = ui.video.videoHeight;
  ui.videoMsg.hidden = true;
  const probeDur = Number(state.info && state.info.durationSec);
  if (!(probeDur > 0) && !videoDuration()) {
    fixingDuration = true;
    ui.video.currentTime = 1e101;
  }
  applyMeta(token);
});
ui.video.addEventListener("durationchange", () => {
  if (!state.path || !state.playable) return;
  if (fixingDuration && videoDuration()) {
    fixingDuration = false;
    ui.video.currentTime = 0;
    state.time = 0;
  }
  applyMeta(loadToken);
});
ui.video.addEventListener("error", () => {
  if (!state.path || !ui.video.getAttribute("src")) return;
  state.playable = false;
  fixingDuration = false;
  ui.loading.hidden = true;
  if (state.probeFailed) {
    failLoad(ffmpeg.available
      ? "无法读取这个文件，它可能不是视频，或者已损坏"
      : "这个文件无法在窗口内预览，指定 ffmpeg 后可以再试一次");
    return;
  }
  ui.videoMsg.hidden = false;
  ui.videoMsg.textContent = "这个格式无法在窗口内预览，但仍然可以剪切和导出";
  renderAll();
});

ui.playBtn.addEventListener("click", togglePlay);
ui.backSec.addEventListener("click", () => step(-1));
ui.fwdSec.addEventListener("click", () => step(1));
ui.backFrame.addEventListener("click", () => frameStep(-1));
ui.fwdFrame.addEventListener("click", () => frameStep(1));
ui.goIn.addEventListener("click", () => { pauseVideo(); setTime(state.trim.start); });
ui.goOut.addEventListener("click", () => { pauseVideo(); setTime(state.trim.end); });

// --- Trim ----------------------------------------------------------------------

function setTrim(start, end) {
  const d = state.duration;
  const gap = Math.min(minTrim(), d);
  let s = clamp(start, 0, d);
  let e = clamp(end, 0, d);
  if (e - s < gap) {
    if (start !== state.trim.start) s = clamp(e - gap, 0, d);
    else e = clamp(s + gap, 0, d);
  }
  state.trim.start = s;
  state.trim.end = e;
  renderTimeline();
  renderTrimInputs();
  renderSummary();
}

function setInHere() {
  const t = state.time;
  if (t >= state.trim.end - minTrim()) setTrim(t, state.duration);
  else setTrim(t, state.trim.end);
}
function setOutHere() {
  const t = state.time;
  if (t <= state.trim.start + minTrim()) setTrim(0, t);
  else setTrim(state.trim.start, t);
}

ui.setIn.addEventListener("click", setInHere);
ui.setOut.addEventListener("click", setOutHere);
ui.inNow.addEventListener("click", setInHere);
ui.outNow.addEventListener("click", setOutHere);
ui.resetTrim.addEventListener("click", () => setTrim(0, state.duration));

function bindTimeInput(input, which) {
  const commit = () => {
    const v = parseTime(input.value);
    if (Number.isNaN(v)) {
      input.classList.add("invalid");
      showToast("时间格式示例：1:23.5 或 83.5");
      renderTrimInputs(true);
      setTimeout(() => input.classList.remove("invalid"), 900);
      return;
    }
    if (which === "start") setTrim(v, state.trim.end);
    else setTrim(state.trim.start, v);
    renderTrimInputs(true);
  };
  input.addEventListener("change", commit);
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      input.blur();
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      renderTrimInputs(true);
      input.blur();
    }
  });
}
bindTimeInput(ui.inInput, "start");
bindTimeInput(ui.outInput, "end");

function renderTrimInputs(force) {
  if (force || document.activeElement !== ui.inInput) ui.inInput.value = formatTime(state.trim.start);
  if (force || document.activeElement !== ui.outInput) ui.outInput.value = formatTime(state.trim.end);
  ui.resetTrim.disabled = isFullTrim();
}

// --- Timeline -----------------------------------------------------------------

function pct(t) {
  return state.duration > 0 ? (t / state.duration) * 100 : 0;
}

function trackTime(event) {
  const rect = ui.track.getBoundingClientRect();
  const x = clamp((event.clientX - rect.left) / Math.max(rect.width, 1), 0, 1);
  return x * state.duration;
}

let trackDrag = null;
ui.track.addEventListener("pointerdown", (event) => {
  if (event.button !== 0 || !state.duration || state.exporting) return;
  event.preventDefault();
  pauseVideo();
  const handle = event.target.closest(".handle");
  if (handle === ui.handleIn) trackDrag = "in";
  else if (handle === ui.handleOut) trackDrag = "out";
  else trackDrag = "scrub";
  if (handle) handle.classList.add("dragging");
  ui.track.setPointerCapture(event.pointerId);
  onTrackMove(event);
});
function onTrackMove(event) {
  if (!trackDrag) return;
  const t = trackTime(event);
  if (trackDrag === "scrub") {
    setTime(t);
  } else if (trackDrag === "in") {
    setTrim(Math.min(t, state.trim.end - minTrim()), state.trim.end);
    setTime(state.trim.start);
  } else {
    setTrim(state.trim.start, Math.max(t, state.trim.start + minTrim()));
    setTime(state.trim.end);
  }
}
ui.track.addEventListener("pointermove", onTrackMove);
function endTrackDrag(event) {
  if (!trackDrag) return;
  trackDrag = null;
  ui.handleIn.classList.remove("dragging");
  ui.handleOut.classList.remove("dragging");
  try { ui.track.releasePointerCapture(event.pointerId); } catch { /* noop */ }
}
ui.track.addEventListener("pointerup", endTrackDrag);
ui.track.addEventListener("pointercancel", endTrackDrag);

function renderTicks() {
  ui.ticks.textContent = "";
  const width = ui.track.clientWidth;
  const d = state.duration;
  if (!width || !d) return;
  const steps = [0.1, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600];
  const major = steps.find((s) => (s / d) * width >= 86) || steps[steps.length - 1];
  const minor = major / 5;
  const frag = document.createDocumentFragment();
  const count = Math.floor(d / minor);
  for (let i = 1; i <= count; i += 1) {
    const t = i * minor;
    if (t >= d - minor * 0.2) break;
    const isMajor = i % 5 === 0;
    const tickEl = el("span", `tick${isMajor ? " major" : ""}`);
    tickEl.style.left = `${pct(t)}%`;
    frag.appendChild(tickEl);
    if (isMajor) {
      const label = el("span", "tick-label", major < 1 ? `${t.toFixed(major < 0.5 ? 2 : 1)}s` : formatShort(t));
      label.style.left = `${pct(t)}%`;
      frag.appendChild(label);
    }
  }
  ui.ticks.appendChild(frag);
}

function renderTimeline() {
  const s = pct(state.trim.start);
  const e = pct(state.trim.end);
  ui.shadeL.style.width = `${s}%`;
  ui.shadeR.style.width = `${100 - e}%`;
  ui.range.style.left = `${s}%`;
  ui.range.style.width = `${Math.max(0, e - s)}%`;
  ui.handleIn.style.left = `${s}%`;
  ui.handleOut.style.left = `${e}%`;
  ui.handleIn.setAttribute("aria-valuetext", formatTime(state.trim.start));
  ui.handleOut.setAttribute("aria-valuetext", formatTime(state.trim.end));
  ui.labelIn.textContent = `入点 ${formatTime(state.trim.start)}`;
  ui.labelOut.textContent = `出点 ${formatTime(state.trim.end)}`;
  ui.labelLen.textContent = `片段 ${formatTime(state.trim.end - state.trim.start)}`;

  const m = state.masks.find((x) => x.id === state.selectedMask);
  if (m && state.out.format !== "mp3") {
    const ms = pct(m.start ?? 0);
    const me = pct(m.end ?? state.duration);
    ui.maskSpan.hidden = false;
    ui.maskSpan.style.left = `${ms}%`;
    ui.maskSpan.style.width = `${Math.max(0.4, me - ms)}%`;
  } else {
    ui.maskSpan.hidden = true;
  }
  renderPlayhead();
}

function renderPlayhead() {
  ui.playhead.style.left = `${pct(state.time)}%`;
}

function renderTimeState() {
  ui.curTime.textContent = formatTime(state.time);
  renderPlayhead();
  updateMaskActivity();
}

// --- Output settings ----------------------------------------------------------

function bindSeg(seg, attr, apply) {
  for (const btn of seg.querySelectorAll(`[data-${attr}]`)) {
    btn.addEventListener("click", () => {
      if (btn.disabled) return;
      apply(btn.dataset[attr]);
      renderOutput();
      renderSummary();
    });
  }
}
bindSeg(ui.formatSeg, "format", (v) => {
  state.out.format = v;
  if (v === "mp3") setTool("none");
  renderBoxes();
  renderTimeline();
});
bindSeg(ui.qualitySeg, "quality", (v) => (state.out.quality = v));

ui.widthSelect.addEventListener("change", () => {
  state.out.width = ui.widthSelect.value;
  renderOutput();
  renderSummary();
  if (state.out.width === "custom") ui.customWidth.focus();
});
ui.customWidth.addEventListener("input", () => {
  state.out.customWidth = ui.customWidth.value;
  ui.customWidth.classList.remove("invalid");
  renderSummary();
});
ui.gifFps.addEventListener("change", () => {
  state.out.gifFps = Number(ui.gifFps.value) || 15;
  renderSummary();
});
ui.speedSelect.addEventListener("change", () => {
  state.out.speed = Number(ui.speedSelect.value) || 1;
  if (state.playable) ui.video.playbackRate = state.out.speed;
  renderSummary();
});
ui.removeAudio.addEventListener("change", () => {
  state.out.removeAudio = ui.removeAudio.checked;
  renderSummary();
});

function renderOutput() {
  const fmt = state.out.format;
  const audioOnly = fmt === "mp3";
  const audio = hasAudio();

  for (const btn of ui.formatSeg.querySelectorAll("[data-format]")) {
    btn.setAttribute("aria-pressed", String(btn.dataset.format === fmt));
    if (btn.dataset.format === "mp3") {
      btn.disabled = !audio;
      btn.title = audio ? "只导出声音" : "这个视频没有声音";
    }
  }
  for (const btn of ui.qualitySeg.querySelectorAll("[data-quality]")) {
    btn.setAttribute("aria-pressed", String(btn.dataset.quality === state.out.quality));
  }
  for (const node of document.querySelectorAll("[data-visual]")) {
    node.classList.toggle("disabled", audioOnly);
    if (node.classList.contains("panel")) node.title = audioOnly ? "导出 MP3 时不处理画面" : "";
  }
  for (const btn of document.querySelectorAll("[data-tool]")) {
    btn.disabled = audioOnly && btn.dataset.tool !== "none";
  }

  // Width options wider than the (cropped) source would only upscale.
  const effW = effectiveWidth();
  for (const opt of ui.widthSelect.options) {
    const n = Number(opt.value);
    if (Number.isFinite(n) && n > 0) {
      opt.disabled = effW > 0 && n >= effW;
      opt.textContent = opt.disabled ? `${n}（不放大）` : `${n}`;
    }
  }
  const selected = ui.widthSelect.querySelector(`option[value="${state.out.width}"]`);
  if (!selected || selected.disabled) state.out.width = "original";
  ui.widthSelect.value = state.out.width;
  ui.widthSelect.options[0].textContent = effW ? `原始（${effW}）` : "原始";
  ui.customWidth.hidden = state.out.width !== "custom";
  if (ui.customWidth.value !== state.out.customWidth) ui.customWidth.value = state.out.customWidth;

  ui.gifFpsRow.hidden = fmt !== "gif";
  ui.gifFps.value = String(state.out.gifFps);
  ui.speedSelect.value = String(state.out.speed);

  const audioDisabled = fmt !== "mp4" || !audio;
  ui.removeAudio.disabled = audioDisabled;
  ui.removeAudio.checked = fmt === "mp4" && audio && state.out.removeAudio;
  ui.removeAudioRow.classList.toggle("disabled", audioDisabled);
  ui.removeAudioText.textContent = !audio ? "去掉声音（原视频没有声音）" : fmt === "gif" ? "去掉声音（GIF 本身没有声音）" : fmt === "mp3" ? "去掉声音" : "去掉声音";
}

function targetWidth() {
  if (state.out.format === "mp3") return null;
  if (state.out.width === "original") return null;
  if (state.out.width === "custom") {
    const n = Math.round(Number(state.out.customWidth));
    if (!Number.isFinite(n) || n < 16 || n > 7680) return NaN;
    return even(n);
  }
  const n = Number(state.out.width);
  return Number.isFinite(n) ? n : null;
}

function renderSummary() {
  if (!state.duration) {
    ui.summary.textContent = "";
    return;
  }
  const parts = [];
  const len = (state.trim.end - state.trim.start) / (state.out.speed || 1);
  parts.push(`<b>${state.out.format.toUpperCase()}</b>`);
  parts.push(`时长 ${formatTime(len)}`);
  if (state.out.format !== "mp3") {
    const w = targetWidth();
    const effW = effectiveWidth();
    const effH = effectiveHeight();
    if (effW && effH) {
      const outW = w && !Number.isNaN(w) ? w : effW;
      const outH = Math.round((effH * outW) / effW / 2) * 2;
      parts.push(`${outW} × ${outH}`);
    }
    if (state.crop) parts.push("已裁剪");
    if (state.masks.length) parts.push(`打码 ${state.masks.length} 处`);
  }
  if (state.out.speed !== 1) parts.push(`${state.out.speed}× 速度`);
  if (state.out.format === "mp4" && state.out.removeAudio && hasAudio()) parts.push("无声音");
  if (!ffmpeg.available) parts.push('<span class="need-ff">需要 ffmpeg 才能导出</span>');
  ui.summary.innerHTML = parts.join(" · ");
}

// --- File info ----------------------------------------------------------------

function renderInfo() {
  const info = state.info || {};
  const recName = rec.active && rec.defaultName ? rec.defaultName : "";
  const name = state.path ? recName || info.name || baseName(state.path) : "";
  ui.fileLine.textContent = name;
  // Don't expose the temp file path of a recording.
  ui.fileLine.title = state.path ? (recName || state.path) : "";
  ui.fileLine.hidden = !name;
  ui.infoChips.textContent = "";
  const chips = [];
  if (state.W && state.H) chips.push([`${state.W} × ${state.H}`, "分辨率"]);
  if (state.duration) chips.push([formatTime(state.duration), "时长"]);
  const size = formatBytes(info.sizeBytes);
  if (size) chips.push([size, "文件大小"]);
  if (info.fps) chips.push([`${Math.round(Number(info.fps) * 100) / 100} fps`, "帧率"]);
  const codecs = [info.videoCodec, info.hasAudio === false ? "无声音" : info.audioCodec].filter(Boolean).join(" / ");
  if (codecs) chips.push([codecs, "编码"]);
  for (const [text, title] of chips) {
    const chip = el("span", "chip", text);
    chip.title = title;
    ui.infoChips.appendChild(chip);
  }
  ui.durTime.textContent = formatTime(state.duration);
}

function renderControlsEnabled() {
  const playable = state.playable;
  for (const b of [ui.playBtn, ui.backFrame, ui.fwdFrame]) b.disabled = !playable;
  renderExportButton();
}

function renderAll() {
  renderInfo();
  renderCropInfo();
  renderMaskList();
  renderOutput();
  layoutOverlay();
  renderTicks();
  renderTimeline();
  renderTrimInputs();
  renderTimeState();
  renderSummary();
  renderControlsEnabled();
}

// --- Loading files --------------------------------------------------------------

function resetState() {
  pauseVideo();
  const keepOut = { ...state.out };
  Object.assign(state, freshState());
  // Keep output preferences that make sense across files.
  state.out.quality = keepOut.quality;
  state.out.format = keepOut.format === "mp3" ? "mp4" : keepOut.format;
  state.out.gifFps = keepOut.gifFps;
  if (cropEl) { cropEl.remove(); cropEl = null; }
  for (const node of maskEls.values()) node.remove();
  maskEls.clear();
  setTool("none");
  showExportState("idle");
}

function applyMeta(token) {
  if (token !== loadToken) return;
  const size = resolveFrameSize();
  state.W = size.W;
  state.H = size.H;
  const probeDur = Number(state.info && state.info.durationSec);
  const videoDur = videoDuration() || state.fallbackDuration;
  const prev = state.duration;
  if (probeDur > 0) state.duration = probeDur;
  else if (videoDur > 0) state.duration = videoDur;

  if (state.duration > 0) {
    if (!state.trimInit) {
      state.trim = { start: 0, end: state.duration };
      state.trimInit = true;
    } else if (Math.abs(state.trim.end - prev) < 0.001) {
      state.trim.end = state.duration;
    }
    state.trim.end = Math.min(state.trim.end, state.duration);
  }
  const ready = state.duration > 0 && (state.W > 0 || !state.playable);
  ui.loading.hidden = ready || (!state.playable && !!ui.video.error);
  if (state.playable) ui.video.playbackRate = state.out.speed;
  renderAll();
}

function failLoad(message) {
  state.path = null;
  ui.video.removeAttribute("src");
  ui.video.load();
  ui.workspace.hidden = true;
  ui.exportBar.hidden = true;
  ui.empty.hidden = false;
  renderInfo();
  showToast(message);
}

async function loadFile(path) {
  if (!path) return;
  if (state.exporting) {
    pendingOpen = path;
    showToast("正在导出，完成后再打开新文件");
    return;
  }
  loadToken += 1;
  const token = loadToken;
  resetState();
  fixingDuration = false;
  // Drop the previous video right away so it can't flash or fire late events.
  ui.video.removeAttribute("src");
  ui.video.load();
  state.path = path;
  state.info = { path, name: baseName(path) };
  // Every newly opened file starts as "not a recording" until the main process says otherwise.
  applyRecording(null);
  refreshRecording(token);

  ui.empty.hidden = true;
  ui.workspace.hidden = false;
  ui.exportBar.hidden = false;
  ui.videoMsg.hidden = true;
  ui.loading.hidden = false;
  renderAll();

  // probe must finish first: dockwisp-media: only serves files the main process has probed.
  try {
    const info = await call("probe", path);
    if (token !== loadToken) return;
    if (info) state.info = { ...state.info, ...info };
    else state.probeFailed = true;
  } catch (error) {
    if (token !== loadToken) return;
    state.probeFailed = true;
    if (/ffmpeg/i.test(String((error && error.message) || error))) {
      ffmpeg = { ...ffmpeg, available: false };
      ui.ffBanner.hidden = false;
    }
  }

  // Preview doesn't depend on ffmpeg, so try the video even when probe failed.
  try {
    ui.video.src = call("toMediaUrl", path) || "";
    ui.video.load();
  } catch {
    state.playable = false;
  }
  applyMeta(token);
}

async function pickAndLoad() {
  if (state.exporting) {
    showToast("正在导出，请稍候");
    return;
  }
  try {
    const path = await call("pickFile");
    if (path) loadFile(path);
  } catch {
    showToast("无法打开文件选择窗口");
  }
}

ui.openFile.addEventListener("click", pickAndLoad);
ui.dropzone.addEventListener("click", pickAndLoad);
ui.dropzone.addEventListener("keydown", (e) => {
  if (e.key === "Enter" || e.key === " ") {
    e.preventDefault();
    pickAndLoad();
  }
});

// Drag & drop anywhere in the window.
let dragDepth = 0;
function hasFiles(event) {
  return event.dataTransfer && Array.from(event.dataTransfer.types || []).includes("Files");
}
window.addEventListener("dragenter", (event) => {
  if (!hasFiles(event)) return;
  event.preventDefault();
  dragDepth += 1;
  if (!state.exporting) ui.dropVeil.hidden = false;
});
window.addEventListener("dragover", (event) => {
  event.preventDefault();
  if (event.dataTransfer) event.dataTransfer.dropEffect = hasFiles(event) && !state.exporting ? "copy" : "none";
});
window.addEventListener("dragleave", () => {
  dragDepth = Math.max(0, dragDepth - 1);
  if (!dragDepth) ui.dropVeil.hidden = true;
});
window.addEventListener("drop", (event) => {
  event.preventDefault();
  dragDepth = 0;
  ui.dropVeil.hidden = true;
  const file = event.dataTransfer && event.dataTransfer.files && event.dataTransfer.files[0];
  if (!file) return;
  let path = "";
  try {
    path = call("getPathForFile", file) || file.path || "";
  } catch {
    path = file.path || "";
  }
  if (!path) {
    showToast("无法读取拖入的文件路径，请点击“打开视频”");
    return;
  }
  loadFile(path);
});

// --- Recording session ----------------------------------------------------------
/*
 * When the window was opened right after a screen recording, the video is a
 * temp file. The user decides here: save it as-is (no ffmpeg needed), discard
 * it, or edit and export. Without getRecordingState this is never a recording.
 */

let rec = { active: false };
let recBusy = false;

function normalizeRecording(s) {
  if (!s || typeof s !== "object" || !s.active) return { active: false };
  return {
    active: true,
    defaultName: typeof s.defaultName === "string" ? s.defaultName : "",
    saved: !!s.saved,
    savedPath: typeof s.savedPath === "string" ? s.savedPath : "",
  };
}

function applyRecording(s) {
  const next = normalizeRecording(s);
  if (!next.active) setDiscardConfirm(false);
  rec = next;
  renderRecording();
  renderInfo();
}

async function refreshRecording(token) {
  if (typeof api.getRecordingState !== "function") return;
  try {
    const s = await api.getRecordingState();
    if (token !== loadToken) return;
    applyRecording(s);
  } catch {
    if (token === loadToken) applyRecording(null);
  }
}

function setDiscardConfirm(on) {
  ui.recConfirm.hidden = !on;
  ui.recActions.hidden = on;
  if (on) ui.recConfirmNo.focus();
}

function renderRecording() {
  ui.recBar.hidden = !rec.active;
  ui.exportBtn.textContent = rec.active ? "编辑后导出" : "导出";
  if (!rec.active) return;

  ui.recBar.classList.toggle("saved", rec.saved);
  ui.recText.textContent = "";
  if (rec.saved && rec.savedPath) {
    ui.recText.append("已保存到 ");
    const b = el("b", null, rec.savedPath);
    ui.recText.appendChild(b);
    ui.recText.title = rec.savedPath;
  } else if (rec.saved) {
    ui.recText.textContent = "已保存";
    ui.recText.title = "";
  } else {
    ui.recText.append("还没有保存");
    ui.recText.appendChild(el("span", "rec-hint", "。可以原样保存，也可以剪辑后点下方“编辑后导出”"));
    ui.recText.title = "";
  }

  ui.recReveal.hidden = !(rec.saved && rec.savedPath);
  ui.recSave.textContent = recBusy ? "正在保存…" : rec.saved ? "另存一份" : "保存录屏";
  ui.recSave.title = rec.saved ? "再保存一份录屏原文件" : "不做任何处理，直接保存录屏文件";
  ui.recSave.classList.toggle("primary", !rec.saved);
  ui.recSave.disabled = recBusy || typeof api.saveRecording !== "function";
  // The export reads the temp file, so it can't be deleted mid-export.
  ui.recDiscard.disabled = recBusy || state.exporting || typeof api.discardRecording !== "function";
  ui.recDiscard.title = state.exporting ? "正在导出，请先取消导出" : "删除这段录屏并关闭窗口";
}

ui.recSave.addEventListener("click", async () => {
  if (recBusy || typeof api.saveRecording !== "function") return;
  recBusy = true;
  renderRecording();
  let result;
  try {
    result = await api.saveRecording();
  } catch (error) {
    result = { ok: false, error: (error && error.message) || String(error) };
  }
  recBusy = false;
  if (result && result.ok) {
    // onRecordingState will normally follow; update now so the UI never lags.
    rec = { ...rec, saved: true, savedPath: result.path || rec.savedPath };
    showToast("录屏已保存");
  } else if (!(result && result.canceled)) {
    showToast(`保存失败：${(result && result.error) || "未知错误"}`);
  }
  renderRecording();
});

ui.recReveal.addEventListener("click", () => {
  if (rec.savedPath) call("showInFolder", rec.savedPath);
});

ui.recDiscard.addEventListener("click", () => {
  if (ui.recDiscard.disabled) return;
  setDiscardConfirm(true);
});
ui.recConfirmNo.addEventListener("click", () => setDiscardConfirm(false));
ui.recConfirmYes.addEventListener("click", async () => {
  if (recBusy || state.exporting) return;
  recBusy = true;
  ui.recConfirmYes.disabled = true;
  ui.recConfirmNo.disabled = true;
  pauseVideo();
  // Release the file handle before the main process deletes it.
  ui.video.removeAttribute("src");
  ui.video.load();
  try {
    await api.discardRecording();
  } catch (error) {
    showToast(`丢弃失败：${(error && error.message) || String(error)}`);
    // Window stays open: restore the preview.
    if (state.path) {
      try {
        ui.video.src = call("toMediaUrl", state.path) || "";
        ui.video.load();
      } catch { /* preview stays empty */ }
    }
  }
  recBusy = false;
  ui.recConfirmYes.disabled = false;
  ui.recConfirmNo.disabled = false;
  setDiscardConfirm(false);
  renderRecording();
});

// --- ffmpeg -------------------------------------------------------------------

function applyFfmpeg(status) {
  const was = !!ffmpeg.available;
  ffmpeg = status && typeof status === "object" ? status : { available: false };
  ui.ffBanner.hidden = !!ffmpeg.available;
  renderExportButton();
  renderSummary();
  // Preview loaded without ffmpeg: fill in fps / audio / codecs now.
  if (!was && ffmpeg.available && state.path && state.probeFailed && !state.exporting) reprobe();
}

async function reprobe() {
  const token = loadToken;
  const path = state.path;
  try {
    const info = await call("probe", path);
    if (token !== loadToken || !info) return;
    state.info = { ...state.info, ...info };
    state.probeFailed = false;
    applyMeta(token);
  } catch {
    /* keep the preview-only info */
  }
}

function renderExportButton() {
  const ready = !!ffmpeg.available && !!state.path && state.duration > 0;
  ui.exportBtn.disabled = !ready;
  ui.retryBtn.disabled = !ready;
  ui.exportBtn.title = !ffmpeg.available ? "导出需要 ffmpeg，请先在上方指定或下载" : "";
}

ui.chooseFfmpeg.addEventListener("click", async () => {
  try {
    const status = await call("chooseFfmpeg");
    if (!status) return;
    applyFfmpeg(status);
    if (status.available) showToast(status.version ? `已找到 ffmpeg ${status.version}` : "已找到 ffmpeg");
    else showToast("这个文件不能用作 ffmpeg，请选择 ffmpeg.exe");
  } catch {
    showToast("无法指定 ffmpeg");
  }
});
ui.downloadFfmpeg.addEventListener("click", () => {
  call("openFfmpegDownload");
  showToast("下载并解压后，点“指定 ffmpeg.exe”选择其中 bin\\ffmpeg.exe");
});

// --- Export -------------------------------------------------------------------

function showExportState(which) {
  ui.exIdle.hidden = which !== "idle";
  ui.exRunning.hidden = which !== "running";
  ui.exDone.hidden = which !== "done";
  ui.exError.hidden = which !== "error";
}

function buildJob() {
  const fmt = state.out.format;
  const job = {
    input: state.path,
    format: fmt,
    quality: state.out.quality,
    speed: state.out.speed,
  };
  if (!isFullTrim()) {
    job.trim = {
      start: Math.round(state.trim.start * 1000) / 1000,
      end: Math.round(state.trim.end * 1000) / 1000,
    };
  }
  if (fmt === "mp4") job.removeAudio = !hasAudio() || state.out.removeAudio;
  if (fmt === "gif") job.gifFps = state.out.gifFps;

  if (fmt !== "mp3") {
    if (state.crop && !isFullCrop(state.crop)) job.crop = cropForExport(state.crop);
    const masks = state.masks
      .filter((m) => {
        const s = m.start ?? 0;
        const e = m.end ?? state.duration;
        return e > state.trim.start && s < state.trim.end && m.width >= 1 && m.height >= 1;
      })
      .map((m) => {
        const r = roundRect(m);
        const out = { x: r.x, y: r.y, width: r.width, height: r.height, mode: m.mode, strength: m.strength };
        if (m.start != null) out.start = Math.round(m.start * 1000) / 1000;
        if (m.end != null) out.end = Math.round(m.end * 1000) / 1000;
        return out;
      });
    if (masks.length) job.masks = masks;
    const w = targetWidth();
    job.scale = w ? { width: w } : null;
  }
  return job;
}

async function startExport() {
  if (!state.path || state.exporting) return;
  if (!state.duration) {
    showToast("视频还没读取完成");
    return;
  }
  if (!ffmpeg.available) {
    ui.ffBanner.hidden = false;
    showToast("导出需要 ffmpeg，请先指定 ffmpeg.exe 或下载");
    return;
  }
  if (state.out.format === "mp3" && !hasAudio()) {
    showToast("这个视频没有声音，无法导出 MP3");
    return;
  }
  if (Number.isNaN(targetWidth())) {
    ui.customWidth.classList.add("invalid");
    ui.customWidth.focus();
    showToast("自定义宽度请填写 16 到 7680 之间的数字");
    return;
  }

  const job = buildJob();
  pauseVideo();
  setTool("none");
  state.exporting = true;
  ui.workspace.inert = true;
  ui.openFile.disabled = true;
  ui.progressBar.style.width = "0%";
  ui.progressBar.classList.add("indeterminate");
  ui.progressLabel.textContent = "正在准备…";
  ui.progressPct.textContent = "";
  ui.cancelBtn.disabled = false;
  showExportState("running");
  setDiscardConfirm(false);
  renderRecording();

  let result;
  try {
    result = await call("exportVideo", job);
  } catch (error) {
    result = { ok: false, error: (error && error.message) || String(error) };
  }

  state.exporting = false;
  ui.workspace.inert = false;
  ui.openFile.disabled = false;
  renderRecording();

  if (result && result.ok) {
    state.lastOutput = result.outputPath;
    ui.doneText.textContent = `已导出 ${baseName(result.outputPath)}`;
    ui.doneText.title = result.outputPath || "";
    showExportState("done");
  } else if (result && result.canceled) {
    showExportState("idle");
    showToast("已取消导出");
  } else {
    const msg = (result && result.error) || "未知错误";
    ui.errorText.textContent = `导出失败：${msg}`;
    ui.errorText.title = msg;
    showExportState("error");
  }

  if (pendingOpen) {
    const next = pendingOpen;
    pendingOpen = null;
    loadFile(next);
  }
}

function onProgress(p) {
  if (!state.exporting || !p) return;
  const percent = Number(p.percent);
  const total = (state.trim.end - state.trim.start) / (state.out.speed || 1);
  if (Number.isFinite(percent) && percent >= 0) {
    const v = clamp(percent, 0, 100);
    ui.progressBar.classList.remove("indeterminate");
    ui.progressBar.style.width = `${v}%`;
    ui.progressPct.textContent = `${Math.floor(v)}%`;
  }
  const done = Number(p.timeSec);
  ui.progressLabel.textContent = Number.isFinite(done) && done >= 0
    ? `正在导出 ${formatShort(Math.min(done, total))} / ${formatShort(total)}`
    : "正在导出…";
}

ui.exportBtn.addEventListener("click", startExport);
ui.retryBtn.addEventListener("click", startExport);
ui.cancelBtn.addEventListener("click", () => {
  ui.cancelBtn.disabled = true;
  ui.progressLabel.textContent = "正在取消…";
  call("cancelExport");
});
ui.errorBack.addEventListener("click", () => showExportState("idle"));
ui.doneClose.addEventListener("click", () => showExportState("idle"));
ui.openOutput.addEventListener("click", () => state.lastOutput && call("openPath", state.lastOutput));
ui.revealOutput.addEventListener("click", () => state.lastOutput && call("showInFolder", state.lastOutput));

// --- Keyboard -----------------------------------------------------------------

function isTyping(target) {
  if (!target) return false;
  const tag = target.tagName;
  if (tag === "TEXTAREA" || tag === "SELECT") return true;
  if (tag === "INPUT") return !["checkbox", "range", "radio", "button"].includes(target.type);
  return false;
}

window.addEventListener("keydown", (event) => {
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "o") {
    event.preventDefault();
    pickAndLoad();
    return;
  }
  if (event.key === "Escape") {
    if (drag || trackDrag) return;
    if (state.exporting) return;
    if (!ui.recConfirm.hidden) {
      event.preventDefault();
      setDiscardConfirm(false);
      return;
    }
    if (state.tool !== "none") {
      event.preventDefault();
      setTool("none");
      return;
    }
    if (typeof api.close === "function") {
      event.preventDefault();
      api.close();
    }
    return;
  }
  if (!state.path || state.exporting || isTyping(event.target)) return;
  if (event.ctrlKey || event.altKey || event.metaKey) return;

  switch (event.key) {
    case " ":
      if (event.target && event.target.tagName === "BUTTON") return;
      event.preventDefault();
      togglePlay();
      break;
    case "ArrowLeft":
      if (event.target && event.target.type === "range") return;
      event.preventDefault();
      if (event.shiftKey) step(-1);
      else frameStep(-1);
      break;
    case "ArrowRight":
      if (event.target && event.target.type === "range") return;
      event.preventDefault();
      if (event.shiftKey) step(1);
      else frameStep(1);
      break;
    case "Home":
      event.preventDefault();
      pauseVideo();
      setTime(state.trim.start);
      break;
    case "End":
      event.preventDefault();
      pauseVideo();
      setTime(state.trim.end);
      break;
    case "i":
    case "I":
      setInHere();
      break;
    case "o":
    case "O":
      setOutHere();
      break;
    case "Delete":
    case "Backspace":
      if (state.selectedMask != null) {
        event.preventDefault();
        removeMask(state.selectedMask);
      }
      break;
    default:
      break;
  }
});

// --- Layout observers ---------------------------------------------------------

const ro = new ResizeObserver(() => {
  layoutOverlay();
  renderTicks();
});
ro.observe(ui.viewport);
ro.observe(ui.track);

// --- Init --------------------------------------------------------------------

(function initTheme() {
  const media = window.matchMedia ? window.matchMedia("(prefers-color-scheme: dark)") : null;
  let followSystem = true;
  if (media) {
    applyTheme(media.matches ? "dark" : "light");
    media.addEventListener("change", (e) => followSystem && applyTheme(e.matches ? "dark" : "light"));
  }
  if (typeof api.onTheme === "function") {
    api.onTheme((t) => {
      followSystem = false;
      applyTheme(t);
    });
  }
  if (typeof api.getTheme === "function") {
    Promise.resolve(api.getTheme())
      .then((t) => {
        if (t === "dark" || t === "light") {
          followSystem = false;
          applyTheme(t);
        }
      })
      .catch(() => {});
  }
})();

if (typeof api.onProgress === "function") api.onProgress(onProgress);
if (typeof api.onOpenFile === "function") api.onOpenFile((path) => path && loadFile(path));
if (typeof api.onRecordingState === "function") api.onRecordingState((s) => applyRecording(s));

renderOutput();
renderInfo();

Promise.resolve(call("getFfmpegStatus"))
  .then(applyFfmpeg)
  .catch(() => applyFfmpeg({ available: false }));

Promise.resolve(call("getInitialFile"))
  .then((path) => {
    if (path && !state.path) loadFile(path);
  })
  .catch(() => {});
