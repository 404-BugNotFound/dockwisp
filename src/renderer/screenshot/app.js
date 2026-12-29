"use strict";

/* ------------------------------------------------------------------ *
 * Dockwisp 截图覆盖层（微信风）
 * 坐标约定：选区与标注一律以“图片原始像素”存储。
 * 显示时按通用视图变换 view = { ox, oy, sx, sy } 换算：
 *   view 坐标 = ox + 图片坐标 * s ；图片坐标 = (view 坐标 - o) / s
 * 普通模式 ox=oy=0，sx=viewW/natW，sy=viewH/natH（铺满视口，可非等比）。
 * 长图模式按 contain 等比缩放居中（sx=sy=s）。
 * ------------------------------------------------------------------ */

const api = window.screenshot || {
  // 开发/自检时的降级桩，真实环境由 preload 注入。
  onState() {},
  onReset() {},
  onShown() {},
  onRevealed() {},
  painted() {},
  close() {},
  ready() {},
  async copyImage() { return false; },
  async copyText() { return false; },
  async saveImage() { return null; },
  async ocr() { return ""; },
  async ocrLayout() { return { text: "", lines: [] }; },
  async translate(t) {
    return { translatedText: t, sourceLanguage: "auto", targetLanguage: "zh", provider: "mock" };
  },
  async translateBatch(texts, target) {
    return {
      translations: texts.map((t) => "[译] " + t),
      sourceLanguage: "en",
      targetLanguage: target || "zh-CN",
      provider: "mock",
    };
  },
  async pin() { return true; },
  longStart() {},
  onLongResult() {},
  onLongCancel() {},
  recordStart() {},
  recordStop() {},
  onRecordState() {},
};

const root = document.getElementById("root");
const shot = document.getElementById("shot");
const trans = document.getElementById("trans");
const anno = document.getElementById("anno");
const selEl = document.getElementById("selection");
const sizeTag = document.getElementById("sizeTag");
const toolbar = document.getElementById("toolbar");
const subbar = document.getElementById("subbar");
const subArrow = document.getElementById("subArrow");
const subContent = document.getElementById("subContent");
const recordBtn = document.getElementById("record");
const recordPop = document.getElementById("recordPop");
const recordArrow = document.getElementById("recordArrow");
const toast = document.getElementById("toast");
const maskTop = document.getElementById("maskTop");
const maskBottom = document.getElementById("maskBottom");
const maskLeft = document.getElementById("maskLeft");
const maskRight = document.getElementById("maskRight");
// 无选区时的“悬停框”：高亮鼠标所在窗体（或全屏），左键单击即采用为选区。
const hoverEl = document.createElement("div");
hoverEl.id = "hoverBox";
hoverEl.hidden = true;
maskRight.after(hoverEl);
const ocrBoxes = document.getElementById("ocrBoxes");
const transLoading = document.getElementById("transLoading");
const transToggle = document.getElementById("transToggle");
const transLabel = document.getElementById("transLabel");
const textEditor = document.getElementById("textEditor");
const brushCursor = document.getElementById("brushCursor");
// 取色放大镜（取色模式下跟随鼠标）。
const loupe = document.createElement("div");
loupe.id = "loupe";
loupe.hidden = true;
const loupeCanvas = document.createElement("canvas");
const LOUPE_CELLS = 11;
const LOUPE_CELL = 10;
loupeCanvas.width = LOUPE_CELLS * LOUPE_CELL;
loupeCanvas.height = LOUPE_CELLS * LOUPE_CELL;
const loupeLabel = document.createElement("div");
loupeLabel.className = "loupe-label";
loupe.append(loupeCanvas, loupeLabel);
document.getElementById("root").appendChild(loupe);
const lctx = loupeCanvas.getContext("2d");

const panel = document.getElementById("panel");
const panelTitle = document.getElementById("panelTitle");
const panelLoading = document.getElementById("panelLoading");
const panelLoadingText = document.getElementById("panelLoadingText");
const panelSourceWrap = document.getElementById("panelSourceWrap");
const panelSource = document.getElementById("panelSource");
const panelTextLabel = document.getElementById("panelTextLabel");
const panelText = document.getElementById("panelText");
const panelTransWrap = document.getElementById("panelTransWrap");
const panelTrans = document.getElementById("panelTrans");
const panelFoot = document.getElementById("panelFoot");

const octx = anno.getContext("2d");
const sctx = shot.getContext("2d", { alpha: false, willReadFrequently: true });
const tctx = trans.getContext("2d");
// 原位翻译的纯像素/排版工具与离屏测量画布。
const TL = window.DockwispTransLayout;
const measureCanvas = document.createElement("canvas");
const measureCtx = measureCanvas.getContext("2d", { willReadFrequently: true });
const coverageCache = new Map();
const FONT_CJK = '"Microsoft YaHei UI","Microsoft YaHei","Segoe UI",sans-serif';
const FONT_LATIN = '"Segoe UI","Microsoft YaHei UI","Microsoft YaHei",sans-serif';

/* ------------------------------ 配置 ------------------------------ */

const MIN_SELECTION_CSS = 8;
// 按下后移动不超过该距离（CSS px）视为单击，采用悬停框。
const CLICK_SLOP_CSS = 4;

// 颜色调色板（红为默认）。
const PALETTE = ["#f5222d", "#fa8c16", "#fadb14", "#52c41a", "#1890ff", "#ffffff", "#000000"];
// 3 档描边粗细（CSS px）。
const STROKE_W = [3, 5, 8];
// 3 档马赛克块大小（CSS px，会换算到图片像素）。
const MOSAIC_BLOCK = [12, 20, 30];
// 3 档马赛克笔刷半径（CSS px）。
const MOSAIC_RADIUS = [10, 18, 28];
// 3 档文字字号（CSS px）。
const FONT_SIZE = [18, 26, 38];
// 3 档表情大小（CSS px）。
const EMOJI_SIZE = [44, 72, 110];

// 常用 emoji（约 40 个）。
const EMOJIS = [
  "😀", "😁", "😂", "🤣", "😊", "😍", "😎", "🤔", "😅", "😭",
  "😡", "😱", "🥳", "😴", "🤯", "😏", "🙄", "😬", "🤗", "😇",
  "👍", "👎", "👌", "👏", "🙏", "💪", "✌️", "👀", "💯", "🔥",
  "❤️", "💔", "⭐", "✅", "❌", "❗", "❓", "⚠️", "🎉", "💡",
];

// 每个工具独立记忆设置。
const toolSettings = {
  rect: { weight: 0, color: "#f5222d" },
  ellipse: { weight: 0, color: "#f5222d" },
  arrow: { weight: 0, color: "#f5222d" },
  pen: { weight: 0, color: "#f5222d" },
  mosaic: { size: 0 },
  text: { font: 0, color: "#f5222d" },
  emoji: { char: "😀", size: 0 },
};

/* ------------------------------ 状态 ------------------------------ */

let imageReady = false;
let stateToken = 0;
let annoDirty = false;
let baseImage = null;
let natW = 0;
let natH = 0;

let selection = null; // { x, y, w, h } —— 原始像素
let selectionVersion = 0;
// 顶层窗口矩形（原始像素，Z 序从上到下），由主进程随截图推送。
let windowRects = [];
// 悬停框跟随的指针位置（原始像素）；null 表示未知，悬停框取全屏。
let hoverPoint = null;
let annotations = [];
let selectedIndex = -1; // 当前选中的已完成标注下标（-1 无）
let activeTool = null; // rect|ellipse|arrow|pen|mosaic|text|emoji|null

// 长图模式。
let longMode = false;
// 从启动器“录屏”进入：首次确认选区后自动打开录屏弹层（只触发一次）。
let recordIntent = false;
// 作为取色器（"color"）或二维码区域选择（"qr"）打开；null 为普通截图。
let pickMode = null;

// 录屏状态（主进程推送）：录制中工具栏“录屏”变为“结束录制”。
let recState = { recording: false, active: false, paused: false, elapsedMs: 0 };

// 译文层数据。
let transLayer = null; // { paragraphs:[{box,text}], info:{src,dst,provider} }
let transVisible = false; // 当前是否显示译文（切换胶囊）
let translating = false;

// 提取文字高亮数据。
let ocrLayout = null; // { lines:[{text,box}] }
// 提取文字模型：阅读顺序的行 + 字符矩形 + 全文映射。
let ocrModel = null; // { lines:[{text, box, chars:[{x,w}], startOffset, len}], fullText }
// 文字选择（全局字符偏移，含行间 \n）。
let ocrSel = null; // { anchor, focus } 或 null
let ocrSelecting = false; // 图上正在拖动选字
let suppressPanelSelSync = false; // 防止面板/图互相触发死循环
// 面板译文缓存。
let panelTransText = null;

// 识别缓存（提取文字面板用）。
let ocrText = null;

// 撤销历史（标注数组的快照）。
let history = [];

const pointer = {
  mode: "idle", // idle|creating|moving|resizing|drawing|annoMove|annoResize
  handle: null,
  startX: 0,
  startY: 0,
  originSel: null,
  draft: null,
  annoOrigin: null, // 选中标注拖动前的快照
  preSnapshot: null, // 拖动前整组标注快照（用于撤销）
  moved: false,
  ocrAnchor: 0, // 提取文字选字的起点偏移
};

/* --------------------------- 视图变换 --------------------------- */

let viewW = window.innerWidth;
let viewH = window.innerHeight;
const view = { ox: 0, oy: 0, sx: 1, sy: 1 };

function updateView() {
  viewW = window.innerWidth;
  viewH = window.innerHeight;
  if (!natW || !natH) return;
  if (longMode) {
    const s = Math.min(viewW / natW, viewH / natH);
    const dispW = natW * s;
    const dispH = natH * s;
    view.ox = (viewW - dispW) / 2;
    view.oy = (viewH - dispH) / 2;
    view.sx = s;
    view.sy = s;
    for (const c of [shot, trans, anno]) {
      c.style.left = `${view.ox}px`;
      c.style.top = `${view.oy}px`;
      c.style.width = `${dispW}px`;
      c.style.height = `${dispH}px`;
    }
  } else {
    view.ox = 0;
    view.oy = 0;
    view.sx = viewW / natW;
    view.sy = viewH / natH;
    for (const c of [shot, trans, anno]) {
      c.style.left = "";
      c.style.top = "";
      c.style.width = "";
      c.style.height = "";
    }
  }
}

// 图片像素 → 视口 CSS 坐标。
function vx(x) { return view.ox + x * view.sx; }
function vy(y) { return view.oy + y * view.sy; }
// 平均比例（用于线宽/容差换算）。
function avgScale() { return (view.sx + view.sy) / 2; }

// 指针事件 → 图片原始像素坐标。
function toImageCoords(ev) {
  return {
    x: clamp((ev.clientX - view.ox) / view.sx, 0, natW),
    y: clamp((ev.clientY - view.oy) / view.sy, 0, natH),
  };
}

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

/* --------------------------- 初始化 / 显示握手 --------------------------- */

api.onState((state) => {
  if (!state || (!state.pixels && typeof state.imageUrl !== "string")) return;
  resetAll();
  updateView();
  recordIntent = state.recordIntent === true;
  pickMode = state.pickMode === "color" || state.pickMode === "qr" ? state.pickMode : null;
  root.dataset.pick = pickMode || "none";
  windowRects = sanitizeWindowRects(state.windowRects);
  hoverPoint =
    state.cursor && Number.isFinite(state.cursor.x) && Number.isFinite(state.cursor.y)
      ? { x: state.cursor.x, y: state.cursor.y }
      : null;
  const token = ++stateToken;

  if (state.pixels) {
    try {
      const bytes = state.pixels;
      const data = new Uint8ClampedArray(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      showBase(new ImageData(data, state.width, state.height), state.width, state.height);
    } catch {
      /* 尺寸不符等异常也要通知，避免窗口卡住 */
    }
    notifyReady();
    return;
  }

  const img = new Image();
  img.src = state.imageUrl;
  img
    .decode()
    .catch(() => undefined)
    .then(() => {
      if (token !== stateToken) return;
      if (img.naturalWidth) showBase(img, img.naturalWidth, img.naturalHeight);
      notifyReady();
    });
});

function sanitizeWindowRects(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const r of list) {
    if (!r) continue;
    const { x, y, width, height } = r;
    if (![x, y, width, height].every(Number.isFinite) || width < 1 || height < 1) continue;
    out.push({ x, y, w: width, h: height });
  }
  return out;
}

/** 包含 p 的最上层窗口矩形（裁剪到图片范围）；无则全屏。 */
function hoverRectAt(p) {
  const full = { x: 0, y: 0, w: natW, h: natH };
  if (!p) return full;
  for (const r of windowRects) {
    if (p.x >= r.x && p.x < r.x + r.w && p.y >= r.y && p.y < r.y + r.h) {
      const x = clamp(r.x, 0, natW);
      const y = clamp(r.y, 0, natH);
      const w = clamp(r.x + r.w, 0, natW) - x;
      const h = clamp(r.y + r.h, 0, natH) - y;
      if (w >= 1 && h >= 1) return { x, y, w, h };
    }
  }
  return full;
}

function showBase(source, width, height) {
  natW = width;
  natH = height;
  for (const canvas of [shot, anno, trans]) {
    if (canvas.width !== natW || canvas.height !== natH) {
      canvas.width = natW;
      canvas.height = natH;
    }
  }
  if (source instanceof ImageData) {
    sctx.putImageData(source, 0, 0);
  } else {
    sctx.drawImage(source, 0, 0, natW, natH);
  }
  octx.clearRect(0, 0, natW, natH);
  tctx.clearRect(0, 0, natW, natH);
  annoDirty = false;
  baseImage = shot;
  mosaicCache = null;
  imageReady = true;
  updateView();
  render();
}

api.onShown(() => {
  let sent = false;
  const fire = () => {
    if (sent) return;
    sent = true;
    api.painted();
  };
  requestAnimationFrame(() => requestAnimationFrame(fire));
  setTimeout(fire, 120);
});

api.onRevealed(() => {
  requestAnimationFrame(() => {
    root.dataset.entering = "false";
  });
  if (pickMode === "color") showToast("单击取色 · 右键或 Esc 退出");
  else if (pickMode === "qr") showToast("框选二维码区域 · 右键或 Esc 退出");
});

api.onReset(() => {
  stateToken += 1;
  resetAll();
  if (natW > 0 && natH > 0) {
    sctx.clearRect(0, 0, natW, natH);
    octx.clearRect(0, 0, natW, natH);
    tctx.clearRect(0, 0, natW, natH);
  }
  annoDirty = false;
  render();
});

function resetAll() {
  imageReady = false;
  baseImage = null;
  mosaicCache = null;
  selection = null;
  selectionVersion += 1;
  windowRects = [];
  hoverPoint = null;
  annotations = [];
  selectedIndex = -1;
  activeTool = null;
  longMode = false;
  recordIntent = false;
  pickMode = null;
  root.dataset.pick = "none";
  loupe.hidden = true;
  transLayer = null;
  transVisible = false;
  translating = false;
  ocrLayout = null;
  ocrModel = null;
  ocrSel = null;
  ocrSelecting = false;
  panelTransText = null;
  ocrText = null;
  history = [];
  currentPanel = null;
  busy = false;
  readyNotified = false;
  pointer.mode = "idle";
  pointer.handle = null;
  pointer.originSel = null;
  pointer.draft = null;
  pointer.annoOrigin = null;
  pointer.preSnapshot = null;
  pointer.moved = false;
  pointer.hoverPick = null;

  // DOM 复位。
  root.dataset.hovering = "false";
  hoverEl.hidden = true;
  root.dataset.entering = "true";
  root.dataset.mode = "idle";
  root.dataset.toolActive = "false";
  root.dataset.brush = "false";
  brushCursor.hidden = true;
  root.dataset.hasSelection = "false";
  root.dataset.long = "false";
  root.dataset.ocr = "false";
  if (typeof CSS !== "undefined" && CSS.highlights) CSS.highlights.delete("ocr-sel");
  selEl.hidden = true;
  toolbar.hidden = true;
  subbar.hidden = true;
  closeRecordPop();
  panel.hidden = true;
  toast.hidden = true;
  toast.classList.remove("show");
  transLoading.hidden = true;
  transToggle.hidden = true;
  setTransTarget(DEFAULT_TRANS_TARGET);
  trans.hidden = true;
  textEditor.hidden = true;
  ocrBoxes.innerHTML = "";
  if (toastTimer) {
    clearTimeout(toastTimer);
    toastTimer = null;
  }
  restoreBtn("ocr");
  restoreBtn("translate");
  syncToolbar();
}

function restoreBtn(btnId) {
  const btn = document.getElementById(btnId);
  if (!btn) return;
  btn.classList.remove("busy");
  btn.disabled = false;
}

let readyNotified = false;
function notifyReady() {
  if (readyNotified) return;
  const fire = () => {
    if (readyNotified) return;
    readyNotified = true;
    if (typeof api.ready === "function") api.ready();
  };
  requestAnimationFrame(fire);
  setTimeout(fire, 32);
}

/* --------------------------- 撤销历史 --------------------------- */

function snapshotAnnos() {
  return JSON.stringify(annotations);
}
function pushHistory(snap) {
  history.push(snap != null ? snap : snapshotAnnos());
  if (history.length > 120) history.shift();
  syncToolbar();
}
function undo() {
  if (history.length === 0) return;
  annotations = JSON.parse(history.pop());
  selectedIndex = -1;
  annoDirty = true;
  render();
  syncToolbar();
}

/* --------------------------- 工具栏事件 --------------------------- */

for (const btn of document.querySelectorAll("#tools .tb-btn")) {
  btn.addEventListener("pointerdown", (e) => e.stopPropagation());
  btn.addEventListener("click", () => setTool(btn.dataset.tool));
}

for (const stop of [toolbar, subbar, panel, transToggle, recordPop]) {
  stop.addEventListener("pointerdown", (e) => e.stopPropagation());
}

document.getElementById("undo").addEventListener("click", undo);
document.getElementById("close").addEventListener("click", () => api.close());
document.getElementById("done").addEventListener("click", async () => {
  const copied = await doCopy();
  if (copied) api.close();
});
document.getElementById("save").addEventListener("click", doSave);
document.getElementById("pin").addEventListener("click", doPin);
document.getElementById("ocr").addEventListener("click", toggleOcr);
document.getElementById("translate").addEventListener("click", toggleTranslate);
document.getElementById("long").addEventListener("click", startLong);

document.getElementById("panelClose").addEventListener("click", hidePanel);
document.getElementById("panelCopy").addEventListener("click", copyPanel);
document.getElementById("panelTranslate").addEventListener("click", translatePanel);
document.getElementById("panelTransCopy").addEventListener("click", copyPanelTrans);
panel.addEventListener("pointerdown", (e) => e.stopPropagation());
// 面板里用鼠标选择文字 → 反向联动到图上高亮。
document.addEventListener("selectionchange", onPanelSelectionChange);

for (const btn of transToggle.querySelectorAll(".seg button")) {
  btn.addEventListener("click", () => setTransView(btn.dataset.trans === "dst"));
}

function setTool(tool) {
  // 切工具前结束文字编辑。
  commitTextEditor();
  activeTool = activeTool === tool ? null : tool;
  selectedIndex = -1;
  // 选了画图工具时退出文字选择交互（保留 OCR 行框高亮）。
  if (activeTool && ocrModel && ocrSel) {
    ocrSel = null;
    ocrSelecting = false;
    renderOcrSelection();
    if (typeof CSS !== "undefined" && CSS.highlights) CSS.highlights.delete("ocr-sel");
  }
  root.dataset.toolActive = activeTool ? "true" : "false";
  if (activeTool !== "mosaic") updateBrushCursor(null);
  annoDirty = true;
  buildSubbar();
  syncToolbar();
  render();
}

function syncToolbar() {
  for (const btn of document.querySelectorAll("#tools .tb-btn")) {
    btn.setAttribute("aria-pressed", btn.dataset.tool === activeTool ? "true" : "false");
  }
  const undoBtn = document.getElementById("undo");
  undoBtn.disabled = history.length === 0;
  const translateBtn = document.getElementById("translate");
  translateBtn.setAttribute("aria-pressed", transVisible ? "true" : "false");
  const ocrBtn = document.getElementById("ocr");
  ocrBtn.setAttribute("aria-pressed", ocrLayout ? "true" : "false");
  // 长图模式禁用“长截图”按钮。
  document.getElementById("long").disabled = longMode;
  // 长图是拼接后的静态图，不能录屏；但录制中始终可以“结束录制”。
  recordBtn.disabled = longMode && !recState.recording;
}

/* --------------------------- 二级栏 --------------------------- */

const DRAW_TOOLS = ["rect", "ellipse", "arrow", "pen", "mosaic", "text", "emoji"];

function buildSubbar() {
  subContent.innerHTML = "";
  subbar.classList.remove("emoji-panel");
  if (!activeTool || !DRAW_TOOLS.includes(activeTool)) {
    subbar.hidden = true;
    return;
  }
  const s = toolSettings[activeTool];
  if (activeTool === "emoji") {
    buildEmojiPanel();
  } else if (activeTool === "mosaic") {
    appendSizeDots(MOSAIC_RADIUS.map((_, i) => i), s.size, (i) => {
      s.size = i;
      buildSubbar();
    });
  } else if (activeTool === "text") {
    appendFontSizes(s.font, (i) => { s.font = i; buildSubbar(); });
    appendSep();
    appendColors(s.color, (c) => { s.color = c; buildSubbar(); });
  } else {
    appendSizeDots([0, 1, 2], s.weight, (i) => { s.weight = i; buildSubbar(); });
    appendSep();
    appendColors(s.color, (c) => { s.color = c; buildSubbar(); });
  }
  subbar.hidden = false;
  positionSubbar();
}

function appendSep() {
  const sep = document.createElement("span");
  sep.className = "sub-sep";
  subContent.appendChild(sep);
}

function appendSizeDots(levels, current, onPick) {
  const sizes = [7, 11, 16];
  levels.forEach((lvl, i) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "sub-size";
    btn.setAttribute("aria-pressed", i === current ? "true" : "false");
    const dot = document.createElement("i");
    const d = sizes[i] || 10;
    dot.style.width = `${d}px`;
    dot.style.height = `${d}px`;
    btn.appendChild(dot);
    btn.addEventListener("pointerdown", (e) => e.stopPropagation());
    btn.addEventListener("click", () => onPick(i));
    subContent.appendChild(btn);
  });
}

function appendFontSizes(current, onPick) {
  const labels = ["A", "A", "A"];
  const fs = [13, 17, 22];
  labels.forEach((t, i) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "sub-font";
    btn.textContent = t;
    btn.style.fontSize = `${fs[i]}px`;
    btn.setAttribute("aria-pressed", i === current ? "true" : "false");
    btn.addEventListener("pointerdown", (e) => e.stopPropagation());
    btn.addEventListener("click", () => onPick(i));
    subContent.appendChild(btn);
  });
}

function appendColors(current, onPick) {
  for (const c of PALETTE) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "sub-color";
    btn.style.background = c;
    btn.setAttribute("aria-pressed", c === current ? "true" : "false");
    btn.addEventListener("pointerdown", (e) => e.stopPropagation());
    btn.addEventListener("click", () => onPick(c));
    subContent.appendChild(btn);
  }
}

function buildEmojiPanel() {
  subbar.classList.add("emoji-panel");
  const s = toolSettings.emoji;
  const grid = document.createElement("div");
  grid.className = "emoji-grid";
  for (const ch of EMOJIS) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "emoji-cell";
    b.textContent = ch;
    b.setAttribute("aria-pressed", ch === s.char ? "true" : "false");
    b.addEventListener("pointerdown", (e) => e.stopPropagation());
    b.addEventListener("click", () => { s.char = ch; buildSubbar(); });
    grid.appendChild(b);
  }
  subContent.appendChild(grid);

  const hint = document.createElement("div");
  hint.className = "emoji-hint";
  hint.textContent = "选好表情后，在选区内点击放置";
  subContent.appendChild(hint);

  const sizes = document.createElement("div");
  sizes.className = "emoji-sizes";
  ["小", "中", "大"].forEach((t, i) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "sub-font";
    b.textContent = t;
    b.style.fontSize = "13px";
    b.setAttribute("aria-pressed", i === s.size ? "true" : "false");
    b.addEventListener("pointerdown", (e) => e.stopPropagation());
    b.addEventListener("click", () => { s.size = i; buildSubbar(); });
    sizes.appendChild(b);
  });
  subContent.appendChild(sizes);
}

/* --------------------------- 指针交互 --------------------------- */

root.addEventListener("pointerdown", onPointerDown);
window.addEventListener("pointermove", onPointerMove);
window.addEventListener("pointerup", onPointerUp);

root.addEventListener("contextmenu", (e) => {
  e.preventDefault();
  if (longMode) {
    api.close();
    return;
  }
  if (selection) {
    hoverPoint = toImageCoords(e);
    selection = null;
    selectionVersion += 1;
    annotations = [];
    history = [];
    selectedIndex = -1;
    annoDirty = true;
    ocrText = null;
    if (ocrLayout || ocrModel) exitOcrMode();
    clearTranslation();
    activeTool = null;
    root.dataset.toolActive = "false";
    hidePanel();
    buildSubbar();
    render();
  } else {
    api.close();
  }
});

function hitHandle(ev) {
  const el = ev.target;
  if (el && el.classList && el.classList.contains("handle")) {
    return el.dataset.handle;
  }
  return null;
}

function insideSelection(p) {
  return (
    selection &&
    p.x >= selection.x &&
    p.x <= selection.x + selection.w &&
    p.y >= selection.y &&
    p.y <= selection.y + selection.h
  );
}

function invalidateSelectionState(clearAnnotations) {
  selectionVersion += 1;
  ocrText = null;
  if (ocrLayout || ocrModel) exitOcrMode();
  clearTranslation();
  if (clearAnnotations && annotations.length > 0) {
    annotations = [];
    history = [];
    selectedIndex = -1;
    annoDirty = true;
  }
  hidePanel();
}

function onPointerDown(ev) {
  if (!imageReady || ev.button !== 0) return;
  const p = toImageCoords(ev);

  if (pickMode === "color") {
    const c = pixelAt(p);
    if (c) api.pickResult({ kind: "color", r: c[0], g: c[1], b: c[2] });
    return;
  }

  // 文字编辑中：点击别处先提交。
  if (!textEditor.hidden) {
    commitTextEditor();
  }

  // 长图模式：不动选区，但支持选中标注与绘制。
  if (longMode) {
    if (handleAnnoPointerDown(ev, p)) return;
    if (activeTool && insideSelection(p)) {
      if (startAnnotationDraw(p)) return;
    }
    return;
  }

  // 1) 命中已完成标注的控制点 / 本体（无工具或同类工具）→ 选中 / 移动 / 缩放。
  if (selection && handleAnnoPointerDown(ev, p)) return;

  // 2) 已有选区 + 选了标注工具 + 在选区内 → 绘制 / 放置新标注。
  if (selection && activeTool && insideSelection(p)) {
    if (startAnnotationDraw(p)) return;
  }

  // 2.5) 提取文字模式（无工具）：在选区内按下 → 自由选字，不移动/重框选。
  if (ocrModel && !activeTool && selection && insideSelection(p)) {
    ocrSelecting = true;
    pointer.mode = "ocrSelect";
    pointer.moved = false;
    const off = pointToOffset(p);
    pointer.ocrAnchor = off;
    pointer.ocrClickLine = offsetLineRange(p); // 单击选整行用
    ocrSel = { anchor: off, focus: off };
    root.dataset.mode = "idle";
    renderOcrSelection();
    return;
  }

  // 3) 命中选区手柄 → 调整大小。
  const handle = hitHandle(ev);
  if (selection && handle && !activeTool) {
    invalidateSelectionState(false);
    pointer.mode = "resizing";
    pointer.handle = handle;
    pointer.originSel = { ...selection };
    pointer.startX = p.x;
    pointer.startY = p.y;
    root.dataset.mode = "dragging";
    return;
  }

  // 4) 选区内部（无工具）→ 移动选区。
  if (selection && !activeTool && insideSelection(p)) {
    invalidateSelectionState(false);
    pointer.mode = "moving";
    pointer.originSel = { ...selection };
    pointer.startX = p.x;
    pointer.startY = p.y;
    root.dataset.mode = "dragging";
    return;
  }

  // 5) 其它 → 重新拉选区；未拖动就松开则采用按下处的悬停框。
  selectedIndex = -1;
  invalidateSelectionState(true);
  hoverPoint = p;
  pointer.hoverPick = hoverRectAt(p);
  pointer.moved = false;
  pointer.startClientX = ev.clientX;
  pointer.startClientY = ev.clientY;
  pointer.mode = "creating";
  pointer.startX = p.x;
  pointer.startY = p.y;
  selection = null;
  root.dataset.mode = "dragging";
  render();
}

/** 马赛克工具下，在选区内用圆圈显示笔刷大小（随鼠标移动）。 */
function updateBrushCursor(ev) {
  const overUi = !!ev && ev.target instanceof Element &&
    !!ev.target.closest("#toolbar, #subbar, #panel, #transToggle, #recordPop");
  const on =
    !!ev && !overUi && activeTool === "mosaic" && imageReady && !!selection &&
    insideSelection(toImageCoords(ev)) && textEditor.hidden;
  root.dataset.brush = on ? "true" : "false";
  if (!on) {
    brushCursor.hidden = true;
    return;
  }
  const d = (MOSAIC_RADIUS[toolSettings.mosaic.size || 0] || 10) * 2;
  brushCursor.style.width = `${d}px`;
  brushCursor.style.height = `${d}px`;
  brushCursor.style.transform = `translate(${ev.clientX - d / 2}px, ${ev.clientY - d / 2}px)`;
  brushCursor.hidden = false;
}

window.addEventListener("pointerleave", () => updateBrushCursor(null));

function onPointerMove(ev) {
  if (pickMode === "color") {
    if (imageReady) renderLoupe(ev);
    return;
  }
  updateBrushCursor(ev);
  if (pointer.mode === "idle") {
    if (imageReady && !longMode && !selection) {
      hoverPoint = toImageCoords(ev);
      renderHover();
    }
    return;
  }
  const p = toImageCoords(ev);

  if (pointer.mode === "creating") {
    if (!pointer.moved) {
      const dx = ev.clientX - pointer.startClientX;
      const dy = ev.clientY - pointer.startClientY;
      if (dx * dx + dy * dy < CLICK_SLOP_CSS * CLICK_SLOP_CSS) return;
      pointer.moved = true;
      pointer.hoverPick = null;
    }
    selection = normalizeRect(pointer.startX, pointer.startY, p.x, p.y);
    render();
  } else if (pointer.mode === "moving") {
    const dx = p.x - pointer.startX;
    const dy = p.y - pointer.startY;
    const o = pointer.originSel;
    selection = {
      x: clamp(o.x + dx, 0, natW - o.w),
      y: clamp(o.y + dy, 0, natH - o.h),
      w: o.w,
      h: o.h,
    };
    render();
  } else if (pointer.mode === "resizing") {
    selection = resizeSelection(pointer.originSel, pointer.handle, p);
    render();
  } else if (pointer.mode === "drawing") {
    updateDraft(pointer.draft, p);
    annoDirty = true;
    render();
  } else if (pointer.mode === "annoMove" || pointer.mode === "annoResize") {
    handleAnnoPointerMove(p);
  } else if (pointer.mode === "ocrSelect") {
    pointer.moved = true;
    const off = pointToOffset(p);
    ocrSel = { anchor: pointer.ocrAnchor, focus: off };
    renderOcrSelection();
    syncSelectionToPanel();
  }
}

function onPointerUp() {
  if (pointer.mode === "idle") return;
  const wasCreating = pointer.mode === "creating";

  if (pointer.mode === "creating") {
    const pick = pointer.hoverPick;
    pointer.hoverPick = null;
    if (!pointer.moved && pick) {
      // 单击：把悬停框确定为选区。
      selection = { ...pick };
      selectionVersion += 1;
    } else if (
      !selection ||
      selection.w * view.sx < MIN_SELECTION_CSS ||
      selection.h * view.sy < MIN_SELECTION_CSS
    ) {
      // 拖出的框过小：回到悬停态，不关闭。
      selection = null;
      pointer.mode = "idle";
      pointer.handle = null;
      pointer.originSel = null;
      pointer.moved = false;
      root.dataset.mode = "idle";
      render();
      return;
    }
    pointer.moved = false;
  } else if (pointer.mode === "drawing" && pointer.draft) {
    if (draftIsValid(pointer.draft)) {
      pushHistory();
      annotations.push(pointer.draft);
      selectedIndex = -1;
    }
    pointer.draft = null;
    annoDirty = true;
  } else if (pointer.mode === "annoMove" || pointer.mode === "annoResize") {
    finishAnnoDrag();
  } else if (pointer.mode === "ocrSelect") {
    if (!pointer.moved) {
      // 单击：选中整行；点在空白（行外）则取消选择。
      ocrSel = pointer.ocrClickLine || null;
      renderOcrSelection();
      syncSelectionToPanel();
    }
    ocrSelecting = false;
    pointer.mode = "idle";
    pointer.ocrClickLine = null;
    root.dataset.mode = "idle";
    render();
    return;
  }

  pointer.mode = "idle";
  pointer.handle = null;
  pointer.originSel = null;
  root.dataset.mode = longMode ? "idle" : "idle";
  render();
  if (wasCreating && pickMode === "qr" && selection) {
    sendQrRegion();
    return;
  }
  if (wasCreating && recordIntent && selection) {
    // 选区刚确认、工具栏刚出现：直接弹出录屏选项。
    recordIntent = false;
    openRecordPop();
  }
}

function normalizeRect(x0, y0, x1, y1) {
  const x = Math.min(x0, x1);
  const y = Math.min(y0, y1);
  return {
    x: clamp(x, 0, natW),
    y: clamp(y, 0, natH),
    w: clamp(Math.abs(x1 - x0), 0, natW - x),
    h: clamp(Math.abs(y1 - y0), 0, natH - y),
  };
}

function resizeSelection(o, handle, p) {
  let left = o.x;
  let top = o.y;
  let right = o.x + o.w;
  let bottom = o.y + o.h;
  if (handle.includes("w")) left = clamp(p.x, 0, natW);
  if (handle.includes("e")) right = clamp(p.x, 0, natW);
  if (handle.includes("n")) top = clamp(p.y, 0, natH);
  if (handle.includes("s")) bottom = clamp(p.y, 0, natH);
  return normalizeRect(left, top, right, bottom);
}

/* --------------------------- 标注草稿 --------------------------- */

function startAnnotationDraw(p) {
  // 文字 / 表情是点击放置，不走拖拽草稿。
  if (activeTool === "text") {
    openTextEditorAt(p);
    return true;
  }
  if (activeTool === "emoji") {
    placeEmojiAt(p);
    return true;
  }
  pointer.mode = "drawing";
  pointer.draft = startDraft(activeTool, p);
  root.dataset.mode = "drawing";
  render();
  return true;
}

function startDraft(tool, p) {
  const s = toolSettings[tool];
  if (tool === "pen") {
    return { tool, color: s.color, weight: s.weight, points: [{ x: p.x, y: p.y }] };
  }
  if (tool === "mosaic") {
    return { tool, size: s.size, points: [{ x: p.x, y: p.y }] };
  }
  return { tool, color: s.color, weight: s.weight, x0: p.x, y0: p.y, x1: p.x, y1: p.y };
}

function updateDraft(draft, p) {
  if (!draft) return;
  if (draft.tool === "pen" || draft.tool === "mosaic") {
    draft.points.push({ x: p.x, y: p.y });
  } else {
    draft.x1 = p.x;
    draft.y1 = p.y;
  }
}

function draftIsValid(draft) {
  if (draft.tool === "mosaic") return draft.points.length >= 1; // 单击也打一块
  if (draft.tool === "pen") return draft.points.length > 1;
  const w = Math.abs(draft.x1 - draft.x0);
  const h = Math.abs(draft.y1 - draft.y0);
  return w * view.sx > 2 || h * view.sy > 2;
}

/* --------------------------- 渲染 --------------------------- */

function render() {
  if (!imageReady) return;

  const hasSel = !!(selection && selection.w > 0 && selection.h > 0);
  root.dataset.hasSelection = hasSel ? "true" : "false";
  const dragging =
    pointer.mode === "creating" || pointer.mode === "moving" || pointer.mode === "resizing";

  if (hasSel) {
    const l = vx(selection.x);
    const t = vy(selection.y);
    const w = selection.w * view.sx;
    const h = selection.h * view.sy;
    selEl.hidden = false;
    selEl.style.transform = `translate(${l}px, ${t}px)`;
    selEl.style.width = `${w}px`;
    selEl.style.height = `${h}px`;
    setBox(maskTop, 0, 0, viewW, t);
    setBox(maskBottom, 0, t + h, viewW, Math.max(0, viewH - t - h));
    setBox(maskLeft, 0, t, l, h);
    setBox(maskRight, l + w, t, Math.max(0, viewW - l - w), h);
    sizeTag.textContent = `${Math.round(selection.w)} × ${Math.round(selection.h)}`;
    selEl.dataset.tag = t < 26 ? "inside" : "outside";
  } else {
    selEl.hidden = true;
  }
  renderHover();

  // 译文层可见性。
  trans.hidden = !(transVisible && transLayer);

  if (annoDirty || pointer.mode === "drawing" || pointer.mode === "annoMove" || pointer.mode === "annoResize") {
    annoDirty = false;
    drawAnnotations();
  }

  positionToolbar(hasSel && !dragging);
  positionTransUi();
  if (ocrLayout && ocrBoxes.childElementCount) repositionOcrBoxes();
  if (!dragging && pointer.mode !== "drawing") syncToolbar();
}

function repositionOcrBoxes() {
  // 行框与选中高亮都按当前视图变换重建（行数不多，开销可忽略）。
  renderOcrBoxes();
}

function setBox(el, x, y, w, h) {
  el.style.transform = `translate(${x}px, ${y}px)`;
  el.style.width = `${w}px`;
  el.style.height = `${h}px`;
}

/** 无选区时用 4 块遮罩高亮悬停框（鼠标所在窗体或全屏）。 */
function renderHover() {
  const hasSel = !!(selection && selection.w > 0 && selection.h > 0);
  const active =
    imageReady &&
    pickMode !== "color" &&
    !longMode &&
    !hasSel &&
    (pointer.mode === "idle" || (pointer.mode === "creating" && !pointer.moved));
  root.dataset.hovering = active ? "true" : "false";
  if (!active) {
    hoverEl.hidden = true;
    return;
  }
  const r = (pointer.mode === "creating" && pointer.hoverPick) || hoverRectAt(hoverPoint);
  const l = vx(r.x);
  const t = vy(r.y);
  const w = r.w * view.sx;
  const h = r.h * view.sy;
  setBox(maskTop, 0, 0, viewW, t);
  setBox(maskBottom, 0, t + h, viewW, Math.max(0, viewH - t - h));
  setBox(maskLeft, 0, t, l, h);
  setBox(maskRight, l + w, t, Math.max(0, viewW - l - w), h);
  setBox(hoverEl, l, t, w, h);
  hoverEl.hidden = false;
}

function drawAnnotations() {
  octx.clearRect(0, 0, natW, natH);
  const list = pointer.draft ? annotations.concat(pointer.draft) : annotations;
  for (const a of list) drawOne(octx, a, baseImage, false);
  // 选中标注的虚线框 + 控制点。
  if (selectedIndex >= 0 && selectedIndex < annotations.length && pointer.mode !== "drawing") {
    drawSelectionChrome(octx, annotations[selectedIndex]);
  }
}

function strokeWidthFor(a) {
  const base = STROKE_W[a.weight || 0] || STROKE_W[0];
  return Math.max(1, base / avgScale());
}

function drawOne(ctx, a, base, forExport) {
  ctx.save();
  if (a.tool === "rect" || a.tool === "ellipse" || a.tool === "arrow" || a.tool === "pen") {
    const lw = strokeWidthFor(a);
    ctx.strokeStyle = a.color;
    ctx.fillStyle = a.color;
    ctx.lineWidth = lw;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    if (a.tool === "rect") {
      const r = normalizeRect(a.x0, a.y0, a.x1, a.y1);
      ctx.strokeRect(r.x, r.y, r.w, r.h);
    } else if (a.tool === "ellipse") {
      const r = normalizeRect(a.x0, a.y0, a.x1, a.y1);
      ctx.beginPath();
      ctx.ellipse(r.x + r.w / 2, r.y + r.h / 2, r.w / 2, r.h / 2, 0, 0, Math.PI * 2);
      ctx.stroke();
    } else if (a.tool === "arrow") {
      drawArrow(ctx, a.x0, a.y0, a.x1, a.y1, lw);
    } else if (a.tool === "pen") {
      ctx.beginPath();
      ctx.moveTo(a.points[0].x, a.points[0].y);
      for (let i = 1; i < a.points.length; i++) ctx.lineTo(a.points[i].x, a.points[i].y);
      ctx.stroke();
    }
  } else if (a.tool === "mosaic") {
    drawMosaic(ctx, a, base || baseImage);
  } else if (a.tool === "text") {
    drawText(ctx, a);
  } else if (a.tool === "emoji") {
    drawEmoji(ctx, a);
  }
  ctx.restore();
}

function drawArrow(ctx, x0, y0, x1, y1, lw) {
  const angle = Math.atan2(y1 - y0, x1 - x0);
  const head = Math.max(12, lw * 4.5);
  ctx.beginPath();
  ctx.moveTo(x0, y0);
  ctx.lineTo(x1, y1);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x1 - head * Math.cos(angle - Math.PI / 7), y1 - head * Math.sin(angle - Math.PI / 7));
  ctx.lineTo(x1 - head * Math.cos(angle + Math.PI / 7), y1 - head * Math.sin(angle + Math.PI / 7));
  ctx.closePath();
  ctx.fill();
}

// 绘制函数分派到各自实现。
function drawMosaic(ctx, a, base) {
  smearMosaic(ctx, a, base);
}
function drawText(ctx, a) {
  renderTextAnno(ctx, a);
}
function drawEmoji(ctx, a) {
  renderEmojiAnno(ctx, a);
}
function drawSelectionChrome(ctx, a) {
  const s = avgScale();
  const dash = 4 / s;
  ctx.save();
  ctx.strokeStyle = "rgba(7,193,96,0.95)";
  ctx.lineWidth = Math.max(1, 1.2 / s);
  ctx.setLineDash([dash, dash]);
  const b = annoBBox(a);
  const pad = 4 / s;
  ctx.strokeRect(b.x - pad, b.y - pad, b.w + pad * 2, b.h + pad * 2);
  ctx.setLineDash([]);
  // 控制点。
  const hs = 5 / s;
  ctx.fillStyle = "#fff";
  ctx.strokeStyle = "#07c160";
  ctx.lineWidth = Math.max(1, 1.2 / s);
  for (const h of getAnnoHandles(a)) {
    ctx.beginPath();
    ctx.rect(h.x - hs, h.y - hs, hs * 2, hs * 2);
    ctx.fill();
    ctx.stroke();
  }
  ctx.restore();
}

/* 标注包围盒（图片像素坐标）。 */
function annoBBox(a) {
  if (a.tool === "rect" || a.tool === "ellipse" || a.tool === "arrow") {
    return normalizeRect(a.x0, a.y0, a.x1, a.y1);
  }
  if (a.tool === "pen" || a.tool === "mosaic") {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const pt of a.points) {
      if (pt.x < minX) minX = pt.x;
      if (pt.y < minY) minY = pt.y;
      if (pt.x > maxX) maxX = pt.x;
      if (pt.y > maxY) maxY = pt.y;
    }
    const pad = a.tool === "mosaic" ? (MOSAIC_RADIUS[a.size || 0] || 10) / avgScale() : strokeWidthFor(a);
    return { x: minX - pad, y: minY - pad, w: maxX - minX + pad * 2, h: maxY - minY + pad * 2 };
  }
  if (a.tool === "text") {
    const m = measureTextAnno(a);
    return { x: a.x, y: a.y, w: m.w, h: m.h };
  }
  if (a.tool === "emoji") {
    const sz = a.sizePx;
    return { x: a.cx - sz / 2, y: a.cy - sz / 2, w: sz, h: sz };
  }
  return { x: 0, y: 0, w: 0, h: 0 };
}

/* 选中标注的控制点（图片坐标）。 */
function getAnnoHandles(a) {
  if (a.tool === "arrow") {
    return [
      { name: "p0", x: a.x0, y: a.y0 },
      { name: "p1", x: a.x1, y: a.y1 },
    ];
  }
  if (a.tool === "pen" || a.tool === "mosaic") return [];
  const b = annoBBox(a);
  if (a.tool === "text" || a.tool === "emoji") {
    return [
      { name: "nw", x: b.x, y: b.y },
      { name: "ne", x: b.x + b.w, y: b.y },
      { name: "se", x: b.x + b.w, y: b.y + b.h },
      { name: "sw", x: b.x, y: b.y + b.h },
    ];
  }
  // rect / ellipse：8 个。
  return [
    { name: "nw", x: b.x, y: b.y },
    { name: "n", x: b.x + b.w / 2, y: b.y },
    { name: "ne", x: b.x + b.w, y: b.y },
    { name: "e", x: b.x + b.w, y: b.y + b.h / 2 },
    { name: "se", x: b.x + b.w, y: b.y + b.h },
    { name: "s", x: b.x + b.w / 2, y: b.y + b.h },
    { name: "sw", x: b.x, y: b.y + b.h },
    { name: "w", x: b.x, y: b.y + b.h / 2 },
  ];
}

/* 命中检测：返回被命中的标注下标；-1 无。顶层优先。 */
function hitTestAnno(p) {
  const tol = 6 / avgScale();
  for (let i = annotations.length - 1; i >= 0; i--) {
    if (annoHit(annotations[i], p, tol)) return i;
  }
  return -1;
}

function annoHit(a, p, tol) {
  if (a.tool === "rect") {
    const r = normalizeRect(a.x0, a.y0, a.x1, a.y1);
    return nearRectStroke(r, p, tol);
  }
  if (a.tool === "ellipse") {
    const r = normalizeRect(a.x0, a.y0, a.x1, a.y1);
    const cx = r.x + r.w / 2, cy = r.y + r.h / 2;
    const rx = r.w / 2, ry = r.h / 2;
    if (rx < 1 || ry < 1) return false;
    const d = Math.abs(Math.hypot((p.x - cx) / rx, (p.y - cy) / ry) - 1);
    return d * Math.min(rx, ry) < tol + 2 / avgScale();
  }
  if (a.tool === "arrow") {
    return distToSeg(p, { x: a.x0, y: a.y0 }, { x: a.x1, y: a.y1 }) < tol + strokeWidthFor(a);
  }
  if (a.tool === "pen") {
    for (let i = 1; i < a.points.length; i++) {
      if (distToSeg(p, a.points[i - 1], a.points[i]) < tol + strokeWidthFor(a)) return true;
    }
    return false;
  }
  if (a.tool === "mosaic") {
    // 只有真正涂到的笔迹才算命中，而不是整个包围盒。
    const r = tol + (MOSAIC_RADIUS[a.size || 0] || 10) / avgScale();
    if (a.points.length === 1) return Math.hypot(p.x - a.points[0].x, p.y - a.points[0].y) < r;
    for (let i = 1; i < a.points.length; i++) {
      if (distToSeg(p, a.points[i - 1], a.points[i]) < r) return true;
    }
    return false;
  }
  // text / emoji：包围盒内。
  const b = annoBBox(a);
  return p.x >= b.x - tol && p.x <= b.x + b.w + tol && p.y >= b.y - tol && p.y <= b.y + b.h + tol;
}

function nearRectStroke(r, p, tol) {
  const insideOuter =
    p.x >= r.x - tol && p.x <= r.x + r.w + tol && p.y >= r.y - tol && p.y <= r.y + r.h + tol;
  if (!insideOuter) return false;
  const insideInner =
    p.x > r.x + tol && p.x < r.x + r.w - tol && p.y > r.y + tol && p.y < r.y + r.h - tol;
  return !insideInner;
}

function distToSeg(p, a, b) {
  const dx = b.x - a.x, dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  if (len2 === 0) return Math.hypot(p.x - a.x, p.y - a.y);
  let t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2;
  t = clamp(t, 0, 1);
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

/* 指针按下：命中已完成标注的控制点或本体。 */
function handleAnnoPointerDown(ev, p) {
  // 马赛克是涂抹工具：按下就涂，不去选中或拖动已有标注。
  if (activeTool === "mosaic") return false;
  // 绘制工具激活且落在选区内空白处时，交给绘制逻辑（返回 false）。
  // 先检查当前选中标注的控制点（更易抓取）。
  const handleTol = 8 / avgScale();
  if (selectedIndex >= 0 && selectedIndex < annotations.length) {
    const a = annotations[selectedIndex];
    for (const h of getAnnoHandles(a)) {
      if (Math.hypot(p.x - h.x, p.y - h.y) < handleTol) {
        pointer.mode = "annoResize";
        pointer.handle = h.name;
        pointer.annoOrigin = JSON.parse(JSON.stringify(a));
        pointer.preSnapshot = snapshotAnnos();
        pointer.moved = false;
        root.dataset.mode = "dragging";
        return true;
      }
    }
  }

  // 命中标注本体 → 选中并准备移动。
  const idx = hitTestAnno(p);
  if (idx >= 0) {
    selectedIndex = idx;
    const a = annotations[idx];
    pointer.mode = "annoMove";
    pointer.annoOrigin = JSON.parse(JSON.stringify(a));
    pointer.preSnapshot = snapshotAnnos();
    pointer.startX = p.x;
    pointer.startY = p.y;
    pointer.moved = false;
    root.dataset.mode = "dragging";
    annoDirty = true;
    render();
    return true;
  }

  // 没命中任何标注：若之前有选中则取消选中（但不拦截后续逻辑）。
  if (selectedIndex >= 0 && !activeTool) {
    selectedIndex = -1;
    annoDirty = true;
    render();
  }
  return false;
}

function handleAnnoPointerMove(p) {
  if (selectedIndex < 0) return;
  const a = annotations[selectedIndex];
  const o = pointer.annoOrigin;
  pointer.moved = true;
  if (pointer.mode === "annoMove") {
    const dx = p.x - pointer.startX;
    const dy = p.y - pointer.startY;
    translateAnno(a, o, dx, dy);
  } else if (pointer.mode === "annoResize") {
    resizeAnno(a, o, pointer.handle, p);
  }
  annoDirty = true;
  render();
}

function finishAnnoDrag() {
  if (pointer.moved && pointer.preSnapshot != null) {
    // 把拖动前快照压入历史（替换当前，因为拖动过程只记一次）。
    history.push(pointer.preSnapshot);
    if (history.length > 120) history.shift();
  }
  pointer.annoOrigin = null;
  pointer.preSnapshot = null;
  pointer.moved = false;
  syncToolbar();
}

function translateAnno(a, o, dx, dy) {
  if (a.tool === "rect" || a.tool === "ellipse" || a.tool === "arrow") {
    a.x0 = o.x0 + dx; a.y0 = o.y0 + dy;
    a.x1 = o.x1 + dx; a.y1 = o.y1 + dy;
  } else if (a.tool === "pen" || a.tool === "mosaic") {
    a.points = o.points.map((pt) => ({ x: pt.x + dx, y: pt.y + dy }));
  } else if (a.tool === "text") {
    a.x = o.x + dx; a.y = o.y + dy;
  } else if (a.tool === "emoji") {
    a.cx = o.cx + dx; a.cy = o.cy + dy;
  }
}

function resizeAnno(a, o, handle, p) {
  if (a.tool === "arrow") {
    if (handle === "p0") { a.x0 = clamp(p.x, 0, natW); a.y0 = clamp(p.y, 0, natH); }
    else { a.x1 = clamp(p.x, 0, natW); a.y1 = clamp(p.y, 0, natH); }
    return;
  }
  if (a.tool === "rect" || a.tool === "ellipse") {
    const r0 = normalizeRect(o.x0, o.y0, o.x1, o.y1);
    const r = resizeSelection(r0, handle, p);
    a.x0 = r.x; a.y0 = r.y; a.x1 = r.x + r.w; a.y1 = r.y + r.h;
    return;
  }
  if (a.tool === "text" || a.tool === "emoji") {
    // 以对角为锚点等比缩放。
    const b0 = annoBBox(o.tool === "text" ? o : o);
    const box = (o.tool === "text")
      ? { x: o.x, y: o.y, w: measureTextAnno(o).w, h: measureTextAnno(o).h }
      : { x: o.cx - o.sizePx / 2, y: o.cy - o.sizePx / 2, w: o.sizePx, h: o.sizePx };
    // 锚点 = 与拖动角相对的角。
    const anchor = {
      x: handle.includes("w") ? box.x + box.w : box.x,
      y: handle.includes("n") ? box.y + box.h : box.y,
    };
    const newW = Math.abs(p.x - anchor.x);
    const newH = Math.abs(p.y - anchor.y);
    const scale = Math.max(newW / box.w, newH / box.h);
    if (a.tool === "text") {
      const minFont = 8, maxFont = 400;
      a.fontPx = clamp((o.fontPx || 24) * scale, minFont, maxFont);
      const m = measureTextAnno(a);
      // 保持锚角固定。
      a.x = handle.includes("w") ? anchor.x - m.w : anchor.x;
      a.y = handle.includes("n") ? anchor.y - m.h : anchor.y;
    } else {
      const minSz = 16, maxSz = 800;
      a.sizePx = clamp((o.sizePx || 48) * scale, minSz, maxSz);
      const nx = handle.includes("w") ? anchor.x - a.sizePx : anchor.x;
      const ny = handle.includes("n") ? anchor.y - a.sizePx : anchor.y;
      a.cx = nx + a.sizePx / 2;
      a.cy = ny + a.sizePx / 2;
    }
    void b0;
  }
}

/* --------------------------- 工具栏定位（右对齐选区） --------------------------- */

function positionToolbar(hasSel) {
  if (!hasSel && !longMode) {
    toolbar.hidden = true;
    subbar.hidden = true;
    closeRecordPop();
    return;
  }
  toolbar.hidden = false;

  const tbW = toolbar.offsetWidth;
  const tbH = toolbar.offsetHeight;
  const gap = 8;
  const vw = window.innerWidth;
  const vh = window.innerHeight;

  let selLeft, selRight, selTop, selBottom;
  if (longMode) {
    // 长图模式：工具栏贴视口底部居中。
    selLeft = view.ox;
    selRight = view.ox + natW * view.sx;
    selTop = view.oy;
    selBottom = Math.min(vh, view.oy + natH * view.sy);
  } else {
    selLeft = vx(selection.x);
    selRight = vx(selection.x + selection.w);
    selTop = vy(selection.y);
    selBottom = vy(selection.y + selection.h);
  }

  // 水平：右边缘与选区右边缘对齐，放不下再贴边。
  let left = selRight - tbW;
  left = clamp(left, 8, vw - tbW - 8);

  // 垂直：优先选区下方，不足放上方，再不足贴选区内底部。
  let top;
  if (selBottom + gap + tbH <= vh - 4) {
    top = selBottom + gap;
  } else if (selTop - gap - tbH >= 4) {
    top = selTop - gap - tbH;
  } else {
    top = clamp(selBottom - tbH - gap, 4, vh - tbH - 4);
  }
  if (longMode) {
    // 长图模式强制贴底部居中。
    left = clamp((vw - tbW) / 2, 8, vw - tbW - 8);
    top = vh - tbH - 14;
  }

  toolbar.style.left = `${left}px`;
  toolbar.style.top = `${top}px`;
  toolbar.dataset.left = String(left);
  toolbar.dataset.top = String(top);
  toolbar.dataset.h = String(tbH);
  positionSubbar();
  positionRecordPop();
}

function positionSubbar() {
  if (subbar.hidden) return;
  const left = parseFloat(toolbar.dataset.left || "0");
  const top = parseFloat(toolbar.dataset.top || "0");
  const tbH = parseFloat(toolbar.dataset.h || "40");
  const sbW = subbar.offsetWidth;
  const sbH = subbar.offsetHeight;
  const vw = window.innerWidth;
  const vh = window.innerHeight;

  // 紧贴主工具栏下方，左对齐主工具栏（放不下回收）。
  let sl = left;
  sl = clamp(sl, 8, vw - sbW - 8);
  let st = top + tbH + 8;
  if (st + sbH > vh - 4) {
    // 放到主工具栏上方。
    st = top - 8 - sbH;
  }
  subbar.style.left = `${sl}px`;
  subbar.style.top = `${st}px`;

  // 小三角指向当前工具按钮。
  const toolBtn = document.querySelector(`#tools .tb-btn[data-tool="${activeTool}"]`);
  if (toolBtn && st > top) {
    const r = toolBtn.getBoundingClientRect();
    const cx = r.left + r.width / 2;
    subArrow.style.left = `${clamp(cx - sl - 6, 8, sbW - 20)}px`;
    subArrow.style.display = "block";
  } else {
    subArrow.style.display = "none";
  }
}

/* --------------------------- 导出 --------------------------- */

async function exportSelectionPng(opts) {
  const o = opts || {};
  const withAnno = o.annotations !== false;
  const withTrans = o.translation !== false;
  if (!selection || selection.w < 1 || selection.h < 1) return null;
  const w = Math.max(1, Math.round(selection.w));
  const h = Math.max(1, Math.round(selection.h));
  const sx = Math.round(selection.x);
  const sy = Math.round(selection.y);

  const out = document.createElement("canvas");
  out.width = w;
  out.height = h;
  const ctx = out.getContext("2d");

  // 1) 原图。
  ctx.drawImage(baseImage, sx, sy, w, h, 0, 0, w, h);
  // 2) 译文层。
  if (withTrans && transVisible && transLayer) {
    ctx.save();
    ctx.translate(-sx, -sy);
    ctx.drawImage(trans, 0, 0);
    ctx.restore();
  }
  // 3) 标注层。
  if (withAnno) {
    ctx.save();
    ctx.translate(-sx, -sy);
    for (const a of annotations) drawOne(ctx, a, baseImage, true);
    ctx.restore();
  }
  return out.toDataURL("image/png");
}

/* --------------------------- 复制 / 保存 / 钉图 --------------------------- */

async function doCopy() {
  const url = await exportSelectionPng();
  if (!url) return false;
  try {
    const ok = await api.copyImage(url);
    if (ok !== false) showToast("已复制到剪贴板");
    return ok !== false;
  } catch (err) {
    showToast("复制失败：" + messageOf(err));
    return false;
  }
}

async function doSave() {
  const url = await exportSelectionPng();
  if (!url) return;
  try {
    const result = await api.saveImage(url);
    if (result) showToast("已保存");
  } catch (err) {
    showToast("保存失败：" + messageOf(err));
  }
}

async function doPin() {
  const url = await exportSelectionPng();
  if (!url || !selection) return;
  if (typeof api.pin !== "function") {
    showToast("当前版本不支持钉图");
    return;
  }
  try {
    const payload = longMode
      ? { dataUrl: url, x: 0, y: 0, width: Math.round(selection.w), height: Math.round(selection.h) }
      : {
          dataUrl: url,
          x: Math.round(selection.x),
          y: Math.round(selection.y),
          width: Math.round(selection.w),
          height: Math.round(selection.h),
        };
    await api.pin(payload);
    // 主进程负责关闭覆盖层。
  } catch (err) {
    showToast("钉图失败：" + messageOf(err));
  }
}

/* --------------------------- 文字标注编辑 --------------------------- */

function openTextEditorAt(p) {
  // 开始一个新文字标注的编辑。
  startTextEditing(null, p);
}

// 双击已完成文字标注 → 重新编辑。
root.addEventListener("dblclick", (ev) => {
  if (!imageReady) return;
  const p = toImageCoords(ev);
  const idx = hitTestAnno(p);
  if (idx >= 0 && annotations[idx].tool === "text") {
    selectedIndex = idx;
    startTextEditing(idx, null);
  }
});

let editingTextIndex = -1; // >=0 表示在编辑已有标注
function startTextEditing(index, p) {
  commitTextEditor();
  const s = toolSettings.text;
  let a;
  if (index != null && index >= 0) {
    a = annotations[index];
    editingTextIndex = index;
    // 编辑时临时从标注数组移除以免重复绘制，提交时放回。
    textEditor.dataset.color = a.color;
    textEditor.dataset.fontPx = String(a.fontPx);
    textEditor.value = a.text;
    textEditor.dataset.ix = String(a.x);
    textEditor.dataset.iy = String(a.y);
    annotations.splice(index, 1);
    selectedIndex = -1;
    annoDirty = true;
    render();
  } else {
    editingTextIndex = -1;
    const fontPx = FONT_SIZE[s.font] / avgScale();
    textEditor.dataset.color = s.color;
    textEditor.dataset.fontPx = String(fontPx);
    textEditor.value = "";
    textEditor.dataset.ix = String(p.x);
    textEditor.dataset.iy = String(p.y);
  }
  // 定位编辑框（CSS 像素）。
  layoutTextEditor();
  textEditor.hidden = false;
  textEditor.dataset.editing = "true";
  requestAnimationFrame(() => {
    textEditor.focus();
    const len = textEditor.value.length;
    textEditor.setSelectionRange(len, len);
    autoGrowEditor();
  });
}

function layoutTextEditor() {
  const ix = parseFloat(textEditor.dataset.ix || "0");
  const iy = parseFloat(textEditor.dataset.iy || "0");
  const fontPx = parseFloat(textEditor.dataset.fontPx || "24");
  const cssFont = fontPx * avgScale();
  textEditor.style.left = `${vx(ix)}px`;
  textEditor.style.top = `${vy(iy)}px`;
  textEditor.style.fontSize = `${cssFont}px`;
  textEditor.style.color = textEditor.dataset.color || "#f5222d";
  textEditor.style.maxWidth = `${Math.max(60, viewW - vx(ix) - 20)}px`;
}

function autoGrowEditor() {
  textEditor.style.width = "auto";
  textEditor.style.height = "auto";
  textEditor.style.width = `${Math.min(textEditor.scrollWidth + 4, viewW - vx(parseFloat(textEditor.dataset.ix || "0")) - 16)}px`;
  textEditor.style.height = `${textEditor.scrollHeight}px`;
}

textEditor.addEventListener("input", autoGrowEditor);
textEditor.addEventListener("pointerdown", (e) => e.stopPropagation());
textEditor.addEventListener("blur", () => {
  if (textEditor.dataset.editing === "true") commitTextEditor();
});

function commitTextEditor() {
  if (textEditor.hidden || textEditor.dataset.editing !== "true") return;
  textEditor.dataset.editing = "";
  const text = textEditor.value.replace(/\s+$/g, "");
  const ix = parseFloat(textEditor.dataset.ix || "0");
  const iy = parseFloat(textEditor.dataset.iy || "0");
  const fontPx = parseFloat(textEditor.dataset.fontPx || "24");
  const color = textEditor.dataset.color || "#f5222d";
  textEditor.hidden = true;
  textEditor.value = "";

  if (text.trim() === "") {
    // 空文本丢弃；若在编辑已有标注则等于删除它。
    if (editingTextIndex >= 0) {
      pushHistory();
    }
    editingTextIndex = -1;
    annoDirty = true;
    render();
    return;
  }

  pushHistory();
  const annoObj = { tool: "text", text, x: ix, y: iy, fontPx, color };
  annotations.push(annoObj);
  editingTextIndex = -1;
  selectedIndex = annotations.length - 1;
  annoDirty = true;
  render();
}

function measureTextAnno(a) {
  const lines = String(a.text).split("\n");
  octx.save();
  octx.font = `${a.fontPx}px "Segoe UI","Microsoft YaHei",sans-serif`;
  let maxW = 0;
  for (const ln of lines) {
    const w = octx.measureText(ln || " ").width;
    if (w > maxW) maxW = w;
  }
  octx.restore();
  const lineH = a.fontPx * 1.25;
  const padX = 4, padY = 2;
  return { w: maxW + padX * 2, h: lineH * lines.length + padY * 2, lineH, padX, padY };
}

function renderTextAnno(ctx, a) {
  const m = measureTextAnno(a);
  const lines = String(a.text).split("\n");
  ctx.save();
  ctx.font = `${a.fontPx}px "Segoe UI","Microsoft YaHei",sans-serif`;
  ctx.textBaseline = "top";
  ctx.fillStyle = a.color;
  let y = a.y + m.padY;
  for (const ln of lines) {
    ctx.fillText(ln, a.x + m.padX, y);
    y += m.lineH;
  }
  ctx.restore();
}

function placeEmojiAt(p) {
  const s = toolSettings.emoji;
  const sizePx = EMOJI_SIZE[s.size] / avgScale();
  pushHistory();
  const a = { tool: "emoji", char: s.char, cx: p.x, cy: p.y, sizePx };
  annotations.push(a);
  selectedIndex = annotations.length - 1;
  annoDirty = true;
  render();
}

function renderEmojiAnno(ctx, a) {
  ctx.save();
  ctx.font = `${a.sizePx}px "Segoe UI Emoji","Apple Color Emoji",sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(a.char, a.cx, a.cy);
  ctx.restore();
}
// 马赛克底图缓存：整幅底图按块大小像素化一次，网格固定对齐图片原点，
// 这样涂抹过程中已涂区域不会因包围盒变化而跳动。底图更换时置空。
let mosaicCache = null; // { block, canvas }

function mosaicSource(src, block) {
  if (mosaicCache && mosaicCache.block === block) return mosaicCache.canvas;
  const sw = Math.max(1, Math.ceil(natW / block));
  const sh = Math.max(1, Math.ceil(natH / block));
  const small = document.createElement("canvas");
  small.width = sw;
  small.height = sh;
  const smc = small.getContext("2d");
  // 缩小时开平滑，每块取的是区域平均色，而不是某一个像素。
  smc.imageSmoothingEnabled = true;
  smc.imageSmoothingQuality = "high";
  smc.drawImage(src, 0, 0, sw * block, sh * block, 0, 0, sw, sh);
  const full = document.createElement("canvas");
  full.width = natW;
  full.height = natH;
  const fc = full.getContext("2d");
  fc.imageSmoothingEnabled = false;
  fc.drawImage(small, 0, 0, sw, sh, 0, 0, sw * block, sh * block);
  mosaicCache = { block, canvas: full };
  return full;
}

function smearMosaic(ctx, a, base) {
  // 涂抹式马赛克：鼠标经过的地方（笔刷宽度内）显示像素化底图。
  if (!a.points || a.points.length === 0) return;
  const src = base || baseImage;
  if (!src) return;
  const block = Math.max(2, Math.round((MOSAIC_BLOCK[a.size || 0] || 12) / avgScale()));
  const radius = Math.max(2, (MOSAIC_RADIUS[a.size || 0] || 10) / avgScale());
  const pixelated = mosaicSource(src, block);

  const b = annoBBox(a);
  const bx = clamp(Math.floor(b.x - radius), 0, natW);
  const by = clamp(Math.floor(b.y - radius), 0, natH);
  const bw = clamp(Math.ceil(b.w + radius * 2) + 1, 1, natW - bx);
  const bh = clamp(Math.ceil(b.h + radius * 2) + 1, 1, natH - by);
  if (bw < 1 || bh < 1) return;

  // 先把笔刷轨迹画成蒙版（圆头粗线），再只保留蒙版内的像素化内容。
  const mask = document.createElement("canvas");
  mask.width = bw;
  mask.height = bh;
  const mc = mask.getContext("2d");
  mc.translate(-bx, -by);
  mc.fillStyle = "#000";
  mc.strokeStyle = "#000";
  mc.lineWidth = radius * 2;
  mc.lineCap = "round";
  mc.lineJoin = "round";
  const pts = a.points;
  if (pts.length === 1) {
    mc.beginPath();
    mc.arc(pts[0].x, pts[0].y, radius, 0, Math.PI * 2);
    mc.fill();
  } else {
    mc.beginPath();
    mc.moveTo(pts[0].x, pts[0].y);
    for (let i = 1; i < pts.length; i++) mc.lineTo(pts[i].x, pts[i].y);
    mc.stroke();
  }
  mc.globalCompositeOperation = "source-in";
  mc.imageSmoothingEnabled = false;
  mc.drawImage(pixelated, bx, by, bw, bh, bx, by, bw, bh);

  ctx.drawImage(mask, bx, by);
}

function clearTranslation() {
  transLayer = null;
  transVisible = false;
  transToggle.hidden = true;
  trans.hidden = true;
  if (natW && natH) tctx.clearRect(0, 0, natW, natH);
}
function setTransView(showDst) {
  transVisible = showDst;
  trans.hidden = !(transVisible && transLayer);
  for (const btn of transToggle.querySelectorAll(".seg button")) {
    btn.setAttribute("aria-pressed", (btn.dataset.trans === "dst") === showDst ? "true" : "false");
  }
  syncToolbar();
}

// 截图翻译的目标语言。每次截图都从中文开始（resetAll 里复位），
// 切换只对当前这张截图生效；原文语言始终由主进程自动识别。
const DEFAULT_TRANS_TARGET = "zh-CN";
const LANG_LABELS = {
  "zh-CN": "中文",
  en: "英文",
  ja: "日文",
  ko: "韩文",
  mixed: "多语言",
  none: "无需翻译",
};
let transTargetLang = DEFAULT_TRANS_TARGET;
const transTargetSelect = document.getElementById("transTarget");
const panelTargetSelect = document.getElementById("panelTarget");

function setTransTarget(code) {
  transTargetLang = code || DEFAULT_TRANS_TARGET;
  transTargetSelect.value = transTargetLang;
  panelTargetSelect.value = transTargetLang;
}

/* 把段落翻译成当前目标语言并画到原位；paragraphs 缓存到译文层，切换语言时复用。
 * 返回 "ok" / "retry"（请求期间目标语言变了，调用方用新语言重试）/ "stale"。 */
async function translateParagraphsInPlace(paragraphs, version) {
  const target = transTargetLang;
  const res = await api.translateBatch(paragraphs.map((p) => p.text), target);
  if (version !== selectionVersion) return "stale";
  if (target !== transTargetLang) return "retry";
  const translations = (res && res.translations) || [];
  const skipped = (res && res.skipped) || [];
  if (paragraphs.length > 0 && paragraphs.every((_, i) => skipped[i])) {
    showToast(`没有需要翻译成${LANG_LABELS[target] || target}的文字`);
  }
  buildTransLayer(paragraphs, translations, skipped);
  transLayer.sourceParagraphs = paragraphs;
  transLayer.info = {
    src: (res && res.sourceLanguage) || "auto",
    dst: (res && res.targetLanguage) || target,
    provider: (res && res.provider) || "",
  };
  transVisible = true;
  trans.hidden = false;
  transToggle.hidden = false;
  setTransView(true);
  render();
  return "ok";
}

/* 原位翻译胶囊里切换目标语言：沿用已识别的段落，只重新翻译。
 * 翻译途中再次切换语言时丢弃旧请求结果并用最新语言重试，不会丢结果。 */
let pendingRetranslate = false;
async function retranslateInPlace() {
  if (!transLayer || !transLayer.sourceParagraphs || translating) return;
  const paragraphs = transLayer.sourceParagraphs;
  const version = selectionVersion;
  translating = true;
  busy = true;
  transTargetSelect.disabled = true;
  panelTargetSelect.disabled = true;
  setBtnBusy("translate", true);
  showTransLoading(true);
  let status = "ok";
  try {
    let attempts = 0;
    do {
      if (version !== selectionVersion) break;
      status = await translateParagraphsInPlace(paragraphs, version);
      attempts++;
    } while (status === "retry" && attempts < 8);
    if (status === "retry" && version === selectionVersion) pendingRetranslate = true;
  } catch (err) {
    if (version !== selectionVersion) return;
    showToast("翻译失败：" + messageOf(err));
  } finally {
    translating = false;
    busy = false;
    transTargetSelect.disabled = false;
    panelTargetSelect.disabled = false;
    setBtnBusy("translate", false);
    showTransLoading(false);
    syncToolbar();
    if (pendingRetranslate) {
      pendingRetranslate = false;
      void retranslateInPlace();
    }
  }
}

transTargetSelect.addEventListener("change", () => {
  setTransTarget(transTargetSelect.value);
  void retranslateInPlace();
});
transTargetSelect.addEventListener("pointerdown", (e) => e.stopPropagation());
panelTargetSelect.addEventListener("change", () => {
  setTransTarget(panelTargetSelect.value);
  // 面板里已经有译文时，切换语言直接重新翻译。
  if (!panelTransWrap.hidden) void translatePanel();
});
async function toggleTranslate() {
  if (busy || translating) return;
  // 已显示译文 → 关闭译文层。
  if (transVisible && transLayer) {
    transVisible = false;
    trans.hidden = true;
    syncToolbar();
    render();
    return;
  }
  // 已有缓存译文层（之前关过）→ 直接显示。
  if (transLayer) {
    transVisible = true;
    trans.hidden = false;
    transToggle.hidden = false;
    setTransView(true);
    render();
    return;
  }
  if (!selection) return;
  if (typeof api.ocrLayout !== "function" || typeof api.translateBatch !== "function") {
    showToast("当前版本不支持原位翻译");
    return;
  }
  // 原位翻译与提取文字互斥：开始翻译前退出提取模式。
  if (ocrLayout || ocrModel) exitOcrMode();

  const version = selectionVersion;
  const url = await exportSelectionPng({ annotations: false, translation: false });
  if (!url) return;

  translating = true;
  busy = true;
  transTargetSelect.disabled = true;
  panelTargetSelect.disabled = true;
  setBtnBusy("translate", true);
  showTransLoading(true);
  try {
    const layout = await api.ocrLayout(url);
    if (version !== selectionVersion) return;
    const lines = (layout && layout.lines) || [];
    if (lines.length === 0) {
      showToast("未识别到文字");
      return;
    }
    const paragraphs = mergeLines(lines);
    // 初始翻译途中切换目标语言时，translateParagraphsInPlace 返回 "retry"，
    // 用最新目标语言重新请求，保证最终译文层是用户最后选择的语言。
    let status = "ok";
    let attempts = 0;
    do {
      if (version !== selectionVersion) break;
      status = await translateParagraphsInPlace(paragraphs, version);
      attempts++;
    } while (status === "retry" && attempts < 8);
    if (status === "retry" && version === selectionVersion) pendingRetranslate = true;
  } catch (err) {
    if (version !== selectionVersion) return;
    showToast("翻译失败：" + messageOf(err));
  } finally {
    translating = false;
    busy = false;
    transTargetSelect.disabled = false;
    panelTargetSelect.disabled = false;
    setBtnBusy("translate", false);
    showTransLoading(false);
    syncToolbar();
    if (pendingRetranslate) {
      pendingRetranslate = false;
      void retranslateInPlace();
    }
  }
}

function setBtnBusy(id, on) {
  const btn = document.getElementById(id);
  if (!btn) return;
  btn.classList.toggle("busy", on);
  btn.disabled = on;
}

function showTransLoading(on) {
  if (!on || !selection) {
    transLoading.hidden = true;
    return;
  }
  transLoading.hidden = false;
  const cx = vx(selection.x + selection.w / 2);
  const cy = vy(selection.y + selection.h / 2);
  transLoading.style.left = `${cx}px`;
  transLoading.style.top = `${cy}px`;
}

/* --------------------------- 原位翻译：像素分析 / 排版 --------------------------- */

function transFontFamily(text) {
  return TL.CJK_RE.test(String(text || "")) ? FONT_CJK : FONT_LATIN;
}

function fontSpec(weight, px, family) {
  return `${weight || 400} ${px}px ${family}`;
}

function measureTextWidth(text, px, weight, family) {
  measureCtx.font = fontSpec(weight, px, family);
  return measureCtx.measureText(text).width;
}

function measureInk(text, px, weight, family) {
  measureCtx.font = fontSpec(weight, px, family);
  const m = measureCtx.measureText(text);
  return {
    width: m.width,
    ascent: m.actualBoundingBoxAscent || 0,
    descent: m.actualBoundingBoxDescent || 0,
  };
}

/* 用同一字体把原文渲染到离屏画布，比较墨迹覆盖率判断粗体。 */
function referenceCoverage(text, px, weight, family) {
  const key = `${weight}|${px}|${family}|${text}`;
  const cached = coverageCache.get(key);
  if (cached !== undefined) return cached;
  const m = measureInk(text, px, weight, family);
  const w = Math.ceil(m.width) + 8;
  const h = Math.ceil(px * 2) + 8;
  if (w < 4 || h < 4 || w > 2000) return 0;
  measureCanvas.width = w;
  measureCanvas.height = h;
  measureCtx.font = fontSpec(weight, px, family);
  measureCtx.textBaseline = "alphabetic";
  measureCtx.fillStyle = "#000";
  const baseY = Math.ceil(px * 1.4) + 4;
  measureCtx.fillText(text, 4, baseY);
  const data = measureCtx.getImageData(0, 0, w, h).data;
  const cov = TL.coverageOfAlpha(data, w, h);
  if (coverageCache.size > 400) coverageCache.clear();
  coverageCache.set(key, cov);
  return cov;
}

function detectWeight(analysis, sourceText, fontPx, family) {
  if (!analysis) return 400;
  const reg = referenceCoverage(sourceText, fontPx, 400, family);
  const bold = referenceCoverage(sourceText, fontPx, 700, family);
  if (!reg || !bold || bold <= reg) return analysis.strokeRatio >= 0.17 ? 700 : 400;
  const obs = analysis.coverageStrong;
  const gain = obs - reg;
  // Regular glyphs can overshoot the reference coverage slightly (different
  // rasterizer); only call it bold when the extra ink is substantial and
  // clearly on the bold side of the midpoint.
  return gain >= 0.08 && gain >= (bold - reg) * 0.6 ? 700 : 400;
}

function medianNumber(list) {
  if (!list || list.length === 0) return 0;
  const sorted = list.slice().sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function avgInkH(lines) {
  if (!lines || lines.length === 0) return 14;
  return lines.reduce((s, l) => s + l.inkBox.h, 0) / lines.length;
}

// 判断字符是否 CJK（含中日韩及常见全角标点）。
const CJK_PUNCT_RE = /[\u3000-\u303f\uff00-\uffef]/;
function isCjkChar(ch) {
  return !!ch && TL.CJK_RE.test(ch);
}

/* 给一行里的每个字符标上类别：中日韩文字与全角标点为 "cjk"，字母为 "latin"。
 * 其余字符（数字、— – - · " " ( ) 空格、半角标点等）中英文都会用，本身不定类别：
 * 两侧同类就归那一类；两侧不同时，紧跟在中文标点后、后面是英文的归英文
 * （「作文范文：Reading — A Good Habit」里的 — 和空格归英文），否则归前一类
 * （「版本 1.2.3」里的版本号跟着中文，不会被单独切出来覆盖）。 */
function classifyChars(chars) {
  const kinds = chars.map((ch) => (isCjkChar(ch) ? "cjk" : /\p{L}/u.test(ch) ? "latin" : null));
  const resolved = kinds.slice();
  for (let i = 0; i < kinds.length; i++) {
    if (kinds[i]) continue;
    let p = i - 1;
    while (p >= 0 && !kinds[p]) p--;
    let n = i + 1;
    while (n < kinds.length && !kinds[n]) n++;
    const before = p >= 0 ? kinds[p] : null;
    const after = n < kinds.length ? kinds[n] : null;
    if (!before || !after) resolved[i] = before || after || "latin";
    else if (before === after) resolved[i] = before;
    else if (before === "cjk" && after === "latin" && CJK_PUNCT_RE.test(chars[p])) resolved[i] = "latin";
    else resolved[i] = before;
  }
  return resolved;
}

/* 整行回退排版时拼接各片段译文：CJK-CJK 直接接，其余补一个空格。 */
function joinTranslatedSegments(parts) {
  let out = "";
  for (const raw of parts) {
    const part = String(raw || "").trim();
    if (!part) continue;
    if (!out) {
      out = part;
      continue;
    }
    const a = out.slice(-1);
    const b = part.slice(0, 1);
    if (isCjkChar(a) && isCjkChar(b)) out += part;
    else out += " " + part;
  }
  return out;
}

// 决定两行之间如何拼接：CJK-CJK 直接接；连字符换行去连字符接；否则空格。
function joinLineText(prevText, nextText) {
  const a = prevText.slice(-1);
  const b = nextText.slice(0, 1);
  if (/-$/.test(prevText) && /^[a-z]/.test(nextText)) {
    return prevText.slice(0, -1) + nextText;
  }
  if (isCjkChar(a) && isCjkChar(b)) return prevText + nextText;
  return prevText + " " + nextText;
}

/** 读取底图 box 区域像素并做墨迹/背景分析（返回坐标基准 + 分析结果）。 */
function analyzeImageBox(box, otherBoxes) {
  const bx0 = Math.floor(box.x);
  const by0 = Math.floor(box.y);
  const bx1 = Math.ceil(box.x + box.width);
  const by1 = Math.ceil(box.y + box.height);
  let x0 = clamp(bx0 - 1, 0, natW - 1);
  let y0 = clamp(by0 - 1, 0, natH - 1);
  let x1 = clamp(bx1 + 1, x0 + 1, natW);
  let y1 = clamp(by1 + 1, y0 + 1, natH);
  // 相邻的 OCR 框会相互重叠（同一行左右列或上下紧邻行）：不要向相邻框所在
  // 方向多扩 1px，也不要把重叠区里邻列/邻行的字形吞进本行墨迹（会让字号
  // 变大、补丁擦到邻行）。
  if (otherBoxes) {
    for (const o of otherBoxes) {
      if (!o) continue;
      const ox0 = o.x;
      const ox1 = o.x + o.width;
      const oy0 = o.y;
      const oy1 = o.y + o.height;
      if (ox0 < bx1 && ox1 > bx0) {
        if (oy0 >= box.y + box.height * 0.5) {
          y1 = Math.min(y1, Math.max(by1, Math.floor(oy0)));
        } else if (oy1 <= box.y + box.height * 0.5) {
          y0 = Math.max(y0, Math.min(by0, Math.ceil(oy1)));
        }
      }
      if (oy0 < box.y + box.height && oy1 > box.y) {
        if (ox0 >= box.x + box.width * 0.5 && ox0 < bx1) {
          const mid = Math.ceil((Math.max(bx0, ox0) + Math.min(bx1, ox1)) / 2);
          if (mid > x0 + 1) x1 = Math.min(x1, mid);
        } else if (ox1 <= box.x + box.width * 0.5 && ox1 > bx0) {
          const mid = Math.floor((Math.max(bx0, ox0) + Math.min(bx1, ox1)) / 2);
          if (mid < x1 - 1) x0 = Math.max(x0, mid);
        }
      }
    }
  }
  const w = x1 - x0;
  const h = y1 - y0;
  if (w < 2 || h < 2) return null;
  let data;
  try {
    data = sctx.getImageData(x0, y0, w, h).data;
  } catch {
    return null;
  }
  const ring = ringTextureAndPalette(box, otherBoxes);
  const opts =
    ring.textured && ring.palette && ring.palette.length
      ? { textured: true, palette: ring.palette }
      : undefined;
  const analysis = TL.analyzeRegion(data, w, h, opts);
  if (!analysis) return null;
  return { x0, y0, analysis };
}

function inkBoxOf(entry) {
  const a = entry.analysis;
  return {
    x: entry.x0 + a.ink.x,
    y: entry.y0 + a.ink.y,
    w: a.ink.width,
    h: a.ink.height,
  };
}

function fallbackSegment(text, box, kind, lineStart, lineEnd) {
  return {
    text,
    kind,
    box,
    inkBox: { x: box.x, y: box.y, w: box.width, h: box.height },
    analysis: null,
    regionX: 0,
    regionY: 0,
    fontPx: Math.max(8, Math.round(box.height * 0.86)),
    weight: 400,
    lineStart,
    lineEnd,
    partial: !(lineStart && lineEnd),
  };
}

/* 同一行内被很宽空白隔开的多个列（表格/设置项左右列）拆成独立片段。 */
function splitColumnSegments(text, analysis, entry, inkBox, fontPx, weight, wideGaps) {
  const tokens = String(text || "").split(/\s+/).filter(Boolean);
  const edges = [inkBox.x, ...wideGaps.map((g) => entry.x0 + (g.start + g.end) / 2), inkBox.x + inkBox.w];
  const groups = [];
  for (let gi = 0; gi < edges.length - 1; gi++) {
    // 首/尾组向行外多扩 3px，把墨迹边界外残留的淡抗锯齿列一并纳入擦除范围
    // （与混排片段路径一致；中间组以空白列中点为界，不向邻组扩张）。
    const padL = gi === 0 ? 3 : 0;
    const padR = gi === edges.length - 2 ? 3 : 0;
    const rel0 = clamp(Math.floor(edges[gi] - entry.x0 - padL), 0, analysis.width - 1);
    const rel1 = clamp(Math.ceil(edges[gi + 1] - entry.x0 + padR), rel0 + 1, analysis.width);
    let first = -1;
    let last = -1;
    for (let x = rel0; x < rel1; x++) {
      if (analysis.colInk[x] > 0) {
        if (first < 0) first = x;
        last = x;
      }
    }
    if (first < 0) continue;
    groups.push({ sliceX0: rel0, sliceX1: rel1, x0: entry.x0 + first, x1: entry.x0 + last + 1 });
  }
  if (groups.length < 2 || tokens.length < groups.length) return null;
  const tokenWidths = tokens.map((tk) => measureTextWidth(tk, fontPx, weight, transFontFamily(tk)));
  const spaceW = measureTextWidth(" ", fontPx, weight, FONT_LATIN);
  const assign = [];
  let ti = 0;
  for (let gi = 0; gi < groups.length; gi++) {
    const g = groups[gi];
    const gw = g.x1 - g.x0;
    const needAfter = groups.length - gi - 1;
    const start = ti;
    let width = 0;
    while (ti < tokens.length) {
      if (tokens.length - ti <= needAfter) break;
      const add = tokenWidths[ti] + (ti > start ? spaceW : 0);
      if (ti > start && width + add > gw * 1.3) break;
      width += add;
      ti++;
      if (width >= gw * 0.8) break;
    }
    if (ti === start) return null;
    assign.push(tokens.slice(start, ti));
  }
  if (ti < tokens.length) return null;
  const segs = [];
  for (let gi = 0; gi < groups.length; gi++) {
    const g = groups[gi];
    const seg = TL.sliceAnalysis(analysis, g.sliceX0, g.sliceX1);
    if (!seg) return null;
    segs.push({
      text: assign[gi].join(" "),
      analysis: seg,
      inkBox: {
        x: entry.x0 + g.sliceX0 + seg.ink.x,
        y: entry.y0 + seg.ink.y,
        w: seg.ink.width,
        h: seg.ink.height,
      },
      regionX: entry.x0 + g.sliceX0,
      regionY: entry.y0,
    });
  }
  return segs;
}

/* 把 OCR 行拆成同类文字的片段：先按字符类别分段，再用检测器 item 框 /
 * 底图墨迹空白列把切分点对齐到真实文字边界。每段带自己的墨迹框、背景模型、字号和粗细。 */
function buildSegments(lines) {
  const sx = selection.x;
  const sy = selection.y;
  const out = [];
  let lineSeq = 0;
  const entries = [];
  for (const l of lines) {
    if (!l || !l.box) continue;
    const text = String(l.text || "").trim();
    if (text === "") continue;
    entries.push({
      text,
      box: {
        x: l.box.x + sx,
        y: l.box.y + sy,
        width: l.box.width,
        height: l.box.height,
      },
      items: l.items,
    });
  }
  const boxes = entries.map((e) => e.box);
  for (const ent of entries) {
    const text = ent.text;
    const box = ent.box;
    const l = { items: ent.items };
    const chars = Array.from(text);
    const kinds = classifyChars(chars);
    const firstKind = kinds[0];
    const mixed = kinds.some((k) => k !== firstKind);
    const entry = analyzeImageBox(box, boxes.filter((b) => b !== box));
    if (!entry) {
      const seg = fallbackSegment(text, box, firstKind, true, true);
      seg.line = {
        id: lineSeq++,
        box,
        inkBox: { x: box.x, y: box.y, w: box.width, h: box.height },
        analysis: null,
        regionX: 0,
        regionY: 0,
        fontPx: seg.fontPx,
        weight: seg.weight,
        text,
      };
      out.push(seg);
      continue;
    }
    const analysis = entry.analysis;
    const inkBox = inkBoxOf(entry);
    const sourceFamily = transFontFamily(text);
    const ref = measureInk(text, 100, 400, sourceFamily);
    const inkRatio = Math.max(0.2, (ref.ascent + ref.descent) / 100);
    let fontPx = TL.solveFontSize(inkBox.h, inkRatio, box.height, 6, 200);
    // 部分字形在 100px 下的墨迹比例与目标字号光栅化后的墨高不一致（如「取消」
    // 在 16px 时墨高只有 13px，按比例估算会偏低到 13.4px）。估算字号下测得
    // 墨高与实测墨高相差 ≥1px 时，按实测墨高搜索最接近的字号。
    const curInk = measureInk(text, fontPx, 400, sourceFamily);
    const inkH = (f) => {
      const m = measureInk(text, f, 400, sourceFamily);
      return m.ascent + m.descent;
    };
    if (Math.abs(curInk.ascent + curInk.descent - inkBox.h) >= 1) {
      // 墨高随字号单调不减，二分查找满足 inkH(f) <= inkBox.h + 0.5 的最大字号
      // （步长 0.5px，约 9 次 measureText）。
      let lo = 12;
      let hi = 400;
      let best = 0;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (inkH(mid / 2) <= inkBox.h + 0.5) {
          best = mid;
          lo = mid + 1;
        } else {
          hi = mid - 1;
        }
      }
      const bestF = best / 2;
      if (bestF > 0 && Math.abs(bestF - fontPx) > 0.75) fontPx = bestF;
    }
    const weight = detectWeight(analysis, text, fontPx, sourceFamily);
    const lineInfo = {
      id: lineSeq++,
      box,
      inkBox,
      analysis,
      regionX: entry.x0,
      regionY: entry.y0,
      fontPx,
      weight,
      text,
    };
    const inkLeftRel = inkBox.x - entry.x0;
    const inkRightRel = inkBox.x + inkBox.w - entry.x0;
    const gapsAll = TL.blankRuns(analysis.colInk, inkLeftRel, inkRightRel);
    if (!mixed) {
      const wideGaps = gapsAll.filter((g) => g.end - g.start >= Math.max(fontPx * 1.2, 14));
      const colSegs = wideGaps.length
        ? splitColumnSegments(text, analysis, entry, inkBox, fontPx, weight, wideGaps)
        : null;
      if (colSegs) {
        for (const cs of colSegs) {
          out.push({
            text: cs.text,
            kind: firstKind,
            box,
            inkBox: cs.inkBox,
            analysis: cs.analysis,
            regionX: cs.regionX,
            regionY: cs.regionY,
            fontPx,
            weight,
            lineStart: true,
            lineEnd: true,
            partial: false,
            line: lineInfo,
          });
        }
        continue;
      }
      out.push({
        text,
        kind: firstKind,
        box,
        inkBox,
        analysis,
        regionX: entry.x0,
        regionY: entry.y0,
        fontPx,
        weight,
        lineStart: true,
        lineEnd: true,
        partial: false,
        line: lineInfo,
      });
      continue;
    }

    const runs = [];
    for (let start = 0, i = 1; i <= chars.length; i++) {
      if (i < chars.length && kinds[i] === kinds[start]) continue;
      runs.push({ start, end: i, kind: kinds[start] });
      start = i;
    }
    const charWidths = chars.map((ch) => {
      const fam = isCjkChar(ch) ? FONT_CJK : FONT_LATIN;
      return Math.max(1, measureTextWidth(ch, fontPx, weight, fam));
    });
    const totalW = charWidths.reduce((s, w) => s + w, 0) || 1;
    const gapsWide = gapsAll.filter((g) => g.end - g.start >= Math.max(1.5, fontPx * 0.14));
    const gapCandidates = gapsWide.map((g) => entry.x0 + (g.start + g.end) / 2);
    const allGapCandidates = gapsAll.map((g) => entry.x0 + (g.start + g.end) / 2);
    const spans = TL.locateItemSpans(text, l.items);
    const boundaries = [];
    for (let r = 1; r < runs.length; r++) {
      const b = runs[r].start;
      let prefix = 0;
      for (let i = 0; i < b; i++) prefix += charWidths[i];
      let est = inkBox.x + (prefix / totalW) * inkBox.w;
      if (spans) {
        for (let si = 0; si < spans.length - 1; si++) {
          const prevSpan = spans[si];
          const nextSpan = spans[si + 1];
          if (prevSpan.end <= b && nextSpan.start >= b) {
            est = (prevSpan.box.x + prevSpan.box.width + nextSpan.box.x) / 2 + sx;
            break;
          }
        }
      }
      let snapped = TL.snapBoundary(est, gapCandidates, Math.max(4, fontPx * 0.75));
      if (snapped === est) snapped = TL.snapBoundary(est, allGapCandidates, Math.max(2, fontPx * 0.4));
      boundaries.push(snapped);
    }
    const edges = [inkBox.x, ...boundaries, inkBox.x + inkBox.w];
    for (let i = 1; i < edges.length - 1; i++) {
      edges[i] = clamp(edges[i], edges[i - 1] + 1, inkBox.x + inkBox.w - (edges.length - 1 - i));
    }
    runs.forEach((run, r) => {
      const piece = chars.slice(run.start, run.end).join("");
      if (piece.trim() === "") return;
      const x0 = edges[r];
      const x1 = edges[r + 1];
      if (x1 - x0 < 1) return;
      // 首/尾片段向行外多扩 3px，把墨迹边界外残留的淡抗锯齿一并纳入擦除范围。
      const padL = r === 0 ? 3 : 0;
      const padR = r === runs.length - 1 ? 3 : 0;
      const sliceX0 = clamp(Math.floor(x0 - padL - entry.x0), 0, analysis.width - 1);
      const sliceX1 = clamp(Math.ceil(x1 + padR - entry.x0), sliceX0 + 1, analysis.width);
      const seg = TL.sliceAnalysis(analysis, sliceX0, sliceX1);
      if (!seg) return;
      out.push({
        text: piece.trim(),
        kind: run.kind,
        box,
        inkBox: {
          x: entry.x0 + sliceX0 + seg.ink.x,
          y: entry.y0 + seg.ink.y,
          w: seg.ink.width,
          h: seg.ink.height,
        },
        analysis: seg,
        regionX: entry.x0 + sliceX0,
        regionY: entry.y0,
        fontPx,
        weight,
        lineStart: run.start === 0,
        lineEnd: run.end === chars.length,
        partial: true,
        line: lineInfo,
      });
    });
  }
  return out;
}

function alignedPair(a, b, tol) {
  const t = tol * 0.8;
  const ar = a.inkBox.x + a.inkBox.w;
  const br = b.inkBox.x + b.inkBox.w;
  return (
    Math.abs(a.inkBox.x - b.inkBox.x) <= t ||
    Math.abs(ar - br) <= t ||
    Math.abs(a.inkBox.x + a.inkBox.w / 2 - (b.inkBox.x + b.inkBox.w / 2)) <= t
  );
}

function axisAligned(align, a, b, tol) {
  const t = tol * 0.8;
  if (align === "center") {
    return Math.abs(a.inkBox.x + a.inkBox.w / 2 - (b.inkBox.x + b.inkBox.w / 2)) <= t;
  }
  if (align === "right") {
    return Math.abs(a.inkBox.x + a.inkBox.w - (b.inkBox.x + b.inkBox.w)) <= t;
  }
  return Math.abs(a.inkBox.x - b.inkBox.x) <= t;
}

/* 判断两行墨迹框的对齐方式：left / center / right / null（无法判断）。
 * 多种对齐同时落在容差内时取残差最小的一种（右对齐数值列常等宽，左/右/中
 * 都会“对齐”，此时右边残差最小）。 */
function pairAlignKind(a, b, tol) {
  const t = tol * 0.8;
  const dl = Math.abs(a.inkBox.x - b.inkBox.x);
  const dr = Math.abs(a.inkBox.x + a.inkBox.w - (b.inkBox.x + b.inkBox.w));
  const dc = Math.abs(a.inkBox.x + a.inkBox.w / 2 - (b.inkBox.x + b.inkBox.w / 2));
  const l = dl <= t;
  const r = dr <= t;
  const c = dc <= t;
  if (!l && !r && !c) return null;
  if (l && dl <= dr + 0.5 && dl <= dc + 0.5) return "left";
  if (r && dr <= dc + 0.5) return "right";
  if (c) return "center";
  if (l) return "left";
  if (r) return "right";
  return null;
}

function startPara(it) {
  return {
    lines: [it],
    box: { x: it.inkBox.x, y: it.inkBox.y, width: it.inkBox.w, height: it.inkBox.h },
  };
}

function finishPara(cur) {
  const lines = cur.lines;
  let left = Infinity;
  let top = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  for (const l of lines) {
    const b = l.inkBox;
    left = Math.min(left, b.x);
    top = Math.min(top, b.y);
    right = Math.max(right, b.x + b.w);
    bottom = Math.max(bottom, b.y + b.h);
  }
  const box = { x: left, y: top, width: right - left, height: bottom - top };
  let text = lines[0].text;
  for (let i = 1; i < lines.length; i++) text = joinLineText(text, lines[i].text);
  const fontList = lines.map((l) => l.fontPx).sort((a, b) => a - b);
  const fontPx = fontList[(fontList.length - 1) >> 1] || 14;
  const weight = lines.filter((l) => l.weight >= 600).length * 2 >= lines.length ? 700 : 400;
  const rows = lines.map((l) => {
    const fam = transFontFamily(l.text);
    const m = measureInk(l.text, l.fontPx, l.weight, fam);
    return {
      inkBox: l.inkBox,
      analysis: l.analysis,
      regionX: l.regionX,
      regionY: l.regionY,
      text: l.text,
      fontPx: l.fontPx,
      weight: l.weight,
      baselineY: l.inkBox.y + l.inkBox.h - m.descent,
    };
  });
  let lineStep;
  if (rows.length > 1) {
    const steps = [];
    for (let i = 1; i < rows.length; i++) steps.push(rows[i].baselineY - rows[i - 1].baselineY);
    lineStep = medianNumber(steps);
  } else {
    lineStep = Math.round(fontPx * 1.35);
  }
  // Only accept a clear line-edge winner; equal-width centered blocks look
  // left-aligned from edges alone and are resolved from container margins later.
  // Two-line blocks prefer left unless the left edge clearly disagrees, and
  // hanging-indent list continuations are always left-aligned.
  let alignment = null;
  if (lines.length >= 2) {
    const left = lines.map((l) => l.inkBox.x);
    const right = lines.map((l) => l.inkBox.x + l.inkBox.w);
    const center = lines.map((l) => l.inkBox.x + l.inkBox.w / 2);
    const spread = (arr) => Math.max.apply(null, arr) - Math.min.apply(null, arr);
    const ls = spread(left);
    const rs = spread(right);
    const cs = spread(center);
    const tol = Math.max(4, avgInkH(lines) * 0.75);
    const listCont = linesAreListContinuation(lines);
    const tolL = listCont
      ? Math.max(tol, fontPx * 1.5)
      : lines.length === 2
        ? Math.max(tol, fontPx * 1.1)
        : tol;
    if (listCont && ls <= tolL) {
      alignment = "left";
    } else if (lines.length === 2) {
      if (ls <= tolL) alignment = "left";
      else if (cs <= tol) alignment = "center";
      else if (rs <= tol) alignment = "right";
    } else if (ls <= tol && cs > tol && rs > tol) alignment = "left";
    else if (cs <= tol && ls > tol && rs > tol) alignment = "center";
    else if (rs <= tol && ls > tol && cs > tol) alignment = "right";
  }
  const sortY = lines.reduce((m, l) => Math.min(m, l.box.y), Infinity);
  const partial = lines.some((l) => l.partial);
  const lineInfo = lines.length === 1 ? lines[0].line || null : null;
  return { box, text, rows, lineStep, lineH: avgInkH(lines), fontPx, weight, alignment, sortY, partial, lineInfo };
}

function looksLikeListItem(text) {
  return /^\s*(?:[•·▪◦‣⁃●○■□◆◇※→]|(?:[-–—*+]|\d{1,3}[.)、]|[A-Za-z][.)])\s+)/.test(
    String(text || ""),
  );
}

function linesAreListContinuation(lines) {
  if (!lines || !lines.length || !looksLikeListItem(lines[0].text)) return false;
  for (let i = 1; i < lines.length; i++) {
    if (!/^[a-z\u3000-\u303f\u4e00-\u9fff]/.test(String(lines[i].text || "").trim())) return false;
  }
  return true;
}

/* 纯数值/货币单元格（如表格数字列），禁止跨行合并成段落。 */
function isNumericCell(text) {
  const s = String(text || "").trim();
  if (!s || !/\d/.test(s)) return false;
  return /^[$€£¥￥+\-–—()\s\d.,%:;/]+$/.test(s);
}

function hasRowNeighbor(item, items) {
  const b = item.inkBox;
  for (const it of items) {
    if (it === item) continue;
    const o = it.inkBox;
    const overlap = Math.min(b.y + b.h, o.y + o.h) - Math.max(b.y, o.y);
    if (overlap < Math.min(b.h, o.h) * 0.5) continue;
    if (o.x >= b.x + b.w + 1 || o.x + o.w <= b.x - 1) return true;
  }
  return false;
}

function hasLineBetween(prev, cand, items) {
  const top = prev.inkBox.y;
  const bottom = cand.inkBox.y;
  const x0 = Math.min(prev.inkBox.x, cand.inkBox.x);
  const x1 = Math.max(prev.inkBox.x + prev.inkBox.w, cand.inkBox.x + cand.inkBox.w);
  for (const it of items) {
    if (it === prev || it === cand) continue;
    const y = it.inkBox.y;
    if (y <= top + 1 || y >= bottom - 1) continue;
    if (it.inkBox.x + it.inkBox.w <= x0 || it.inkBox.x >= x1) continue;
    return true;
  }
  return false;
}

/* 相邻行合并成段落。行框/对齐/行距都按墨迹框算，支持左/中/右对齐的多行块；
 * 列表项、表格行（同行有左右列）、中间夹了其他文字的行、颜色/字号差太多的行不合并。 */
function mergeLines(lines) {
  const items = buildSegments(lines);
  items.sort((a, b) => a.box.y - b.box.y || a.inkBox.x - b.inkBox.x);
  const paras = [];
  const used = new Array(items.length).fill(false);
  for (let i = 0; i < items.length; i++) {
    if (used[i]) continue;
    const it = items[i];
    used[i] = true;
    const cur = startPara(it);
    let searching = true;
    while (searching) {
      searching = false;
      const prev = cur.lines[cur.lines.length - 1];
      const curAlign =
        cur.lines.length >= 2
          ? linesAreListContinuation(cur.lines)
            ? "left"
            : TL.alignmentOf(
                cur.lines.map((l) => ({ x: l.inkBox.x, w: l.inkBox.w })),
                Math.max(4, avgInkH(cur.lines) * 0.75),
              )
          : null;
      const curFont = medianNumber(cur.lines.map((l) => l.fontPx)) || 14;
      let bestIdx = -1;
      let bestPitch = Infinity;
      for (let j = 0; j < items.length; j++) {
        if (used[j]) continue;
        const cand = items[j];
        const pitch = cand.inkBox.y - prev.inkBox.y;
        const lineH = (prev.inkBox.h + cand.inkBox.h) / 2;
        if (pitch < lineH * 0.5) continue;
        if (cand.kind !== prev.kind) continue;
        if (!prev.lineEnd || !cand.lineStart) continue;
        // 列表项不与其他项合并；但列表项自己的续行（小写字母或 CJK 开头、
        // 行距紧凑且左对齐）应并回同一段，避免把换行拆成独立段落。
        const candItem = looksLikeListItem(cand.text);
        if (candItem) continue;
        if (isNumericCell(prev.text) && isNumericCell(cand.text)) continue;
        const prevInList = looksLikeListItem(prev.text) || linesAreListContinuation(cur.lines);
        const listCont =
          prevInList && /^[a-z\u3000-\u303f\u4e00-\u9fff]/.test(cand.text.trim());
        if (prevInList && !listCont) continue;
        if (hasRowNeighbor(prev, items) || hasRowNeighbor(cand, items)) continue;
        if (hasLineBetween(prev, cand, items)) continue;
        const prevFg = prev.analysis ? prev.analysis.fg : [0, 0, 0];
        const candFg = cand.analysis ? cand.analysis.fg : [0, 0, 0];
        if (TL.colorDist(prevFg, candFg) > 90) continue;
        const tol = Math.max(lineH * 0.75, 4);
        const maxFont = Math.max(curFont, cand.fontPx);
        let kind;
        if (listCont) {
          // 悬挂缩进容差放宽到 1.5×字号，覆盖 17–19px 的列表续行缩进。
          if (Math.abs(prev.inkBox.x - cand.inkBox.x) > Math.max(tol, maxFont * 1.5)) continue;
          kind = "left";
        } else if (curAlign) {
          if (!axisAligned(curAlign, prev, cand, tol)) continue;
          kind = curAlign;
        } else {
          kind = pairAlignKind(prev, cand, tol);
          if (!kind) continue;
        }
        // 右对齐/居中的多行块只在行距非常紧凑（≤1.2 倍字号）、宽度基本
        // 一致且不含数字时才合并；数值列/表格行绝不跨行合并。
        const tight = kind === "right" || kind === "center";
        if (tight) {
          if (/\d/.test(prev.text) || /\d/.test(cand.text)) continue;
          if (pitch > maxFont * 1.2) continue;
          const maxW = Math.max(prev.inkBox.w, cand.inkBox.w);
          if (prev.inkBox.w < maxW * 0.85) continue;
          if (Math.abs(prev.inkBox.w - cand.inkBox.w) > maxW * 0.15) continue;
        } else if (pitch > maxFont * 1.85) {
          continue;
        }
        if (pitch < bestPitch) {
          bestPitch = pitch;
          bestIdx = j;
        }
      }
      if (bestIdx >= 0) {
        const cand = items[bestIdx];
        used[bestIdx] = true;
        cur.lines.push(cand);
        searching = true;
      }
    }
    paras.push(finishPara(cur));
  }
  paras.sort((a, b) => a.sortY - b.sortY || a.box.x - b.box.x);
  return paras;
}

/* --------------------------- 原位翻译：空白探测 / 绘制 --------------------------- */

/* --------------------------- 原位翻译：局部背景采样 --------------------------- */

const SCAN_TOL = 30; // 单通道最大允许偏差（局部背景重建后的残差）

function maxChanDiff(a, b) {
  const dr = Math.abs(a[0] - b[0]);
  const dg = Math.abs(a[1] - b[1]);
  const db = Math.abs(a[2] - b[2]);
  return dr > dg ? (dr > db ? dr : db) : dg > db ? dg : db;
}

function medianRgb(list) {
  if (!list || list.length === 0) return null;
  const r = [];
  const g = [];
  const b = [];
  for (const s of list) {
    r.push(s[0]);
    g.push(s[1]);
    b.push(s[2]);
  }
  r.sort((x, y) => x - y);
  g.sort((x, y) => x - y);
  b.sort((x, y) => x - y);
  const m = list.length >> 1;
  if (list.length % 2 === 1) return [r[m], g[m], b[m]];
  return [(r[m - 1] + r[m]) / 2, (g[m - 1] + g[m]) / 2, (b[m - 1] + b[m]) / 2];
}

function selectionBounds() {
  if (!selection) return { x0: 0, y0: 0, x1: natW, y1: natH };
  const x0 = clamp(Math.floor(selection.x), 0, natW);
  const y0 = clamp(Math.floor(selection.y), 0, natH);
  const x1 = clamp(Math.ceil(selection.x + selection.w), x0, natW);
  const y1 = clamp(Math.ceil(selection.y + selection.h), y0, natH);
  return { x0, y0, x1, y1 };
}

function readStrip(x, y, w, h) {
  const x0 = clamp(Math.floor(x), 0, natW);
  const y0 = clamp(Math.floor(y), 0, natH);
  const x1 = clamp(Math.ceil(x + w), x0, natW);
  const y1 = clamp(Math.ceil(y + h), y0, natH);
  if (x1 <= x0 || y1 <= y0) return null;
  let data;
  try {
    data = sctx.getImageData(x0, y0, x1 - x0, y1 - y0).data;
  } catch {
    return null;
  }
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0, data };
}

function stripPx(strip, x, y) {
  const i = ((y - strip.y) * strip.w + (x - strip.x)) * 4;
  return [strip.data[i], strip.data[i + 1], strip.data[i + 2]];
}

function inkLikeColor(c, fg, bg) {
  if (!fg) return false;
  return TL.colorDist(c, fg) <= Math.max(36, TL.colorDist(bg, fg) * 0.35);
}

function fillSide(arr) {
  let last = null;
  for (let i = 0; i < arr.length; i++) {
    if (arr[i]) last = arr[i];
    else if (last) arr[i] = last;
  }
  last = null;
  for (let i = arr.length - 1; i >= 0; i--) {
    if (arr[i]) last = arr[i];
    else if (last) arr[i] = last;
  }
}

/* 行带 [y0, y1) 上方/下方各至多 3 行、左右各 3 列中值采样，逐列纵向插值。
 * 返回 (x, y) => [r,g,b]；上下都采不到样本时返回 null。
 * 传入 fg 时剔除疑似前景墨迹的样本，避免相邻文字污染背景。 */
function columnBgModel(x0, x1, y0, y1, fg, bg) {
  const sb = selectionBounds();
  const K = 3;
  x0 = clamp(Math.floor(x0), sb.x0, sb.x1);
  x1 = clamp(Math.ceil(x1), x0, sb.x1);
  y0 = clamp(Math.floor(y0), sb.y0, sb.y1);
  y1 = clamp(Math.ceil(y1), y0, sb.y1);
  const w = x1 - x0;
  if (w <= 0) return null;
  const upH = Math.min(K, y0 - sb.y0);
  const dnH = Math.min(K, sb.y1 - y1);
  if (upH <= 0 && dnH <= 0) return null;
  const strip = readStrip(x0, y0 - upH, w, upH + (y1 - y0) + dnH);
  if (!strip) return null;
  const top = new Array(w).fill(null);
  const bot = new Array(w).fill(null);
  for (let i = 0; i < w; i++) {
    const x = x0 + i;
    // 只采同一列：横向 3 列中值会被相邻条纹/边缘带偏（周期 2 的竖条纹会翻成反色）。
    const ts = [];
    for (let k = 0; k < upH; k++) {
      const c = stripPx(strip, x, y0 - upH + k);
      if (!inkLikeColor(c, fg, bg)) ts.push(c);
    }
    if (ts.length) top[i] = medianRgb(ts);
    const bs = [];
    for (let k = 0; k < dnH; k++) {
      const c = stripPx(strip, x, y1 + k);
      if (!inkLikeColor(c, fg, bg)) bs.push(c);
    }
    if (bs.length) bot[i] = medianRgb(bs);
  }
  if (!top.some(Boolean) && !bot.some(Boolean)) return null;
  fillSide(top);
  fillSide(bot);
  const t0 = y0 - upH / 2;
  const t1 = y1 + dnH / 2;
  const span = t1 - t0 || 1;
  return (x, y) => {
    const i = clamp(Math.floor(x) - x0, 0, w - 1);
    const T = top[i];
    const B = bot[i];
    if (!T && !B) return null;
    const a = T || B;
    const b = B || T;
    const t = clamp((y - t0) / span, 0, 1);
    return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
  };
}

/* 矩形 [x0, x1)×[y0, y1) 左侧/右侧各至多 3 列、上下各 3 行中值采样，逐行横向插值。
 * 左右都采不到样本时返回 null。 */
function rowBgModel(x0, x1, y0, y1, fg, bg) {
  const sb = selectionBounds();
  const K = 3;
  x0 = clamp(Math.floor(x0), sb.x0, sb.x1);
  x1 = clamp(Math.ceil(x1), x0, sb.x1);
  y0 = clamp(Math.floor(y0), sb.y0, sb.y1);
  y1 = clamp(Math.ceil(y1), y0, sb.y1);
  const h = y1 - y0;
  if (h <= 0) return null;
  const lw = Math.min(K, x0 - sb.x0);
  const rw = Math.min(K, sb.x1 - x1);
  if (lw <= 0 && rw <= 0) return null;
  const strip = readStrip(x0 - lw, y0, lw + (x1 - x0) + rw, h);
  if (!strip) return null;
  const left = new Array(h).fill(null);
  const right = new Array(h).fill(null);
  for (let i = 0; i < h; i++) {
    const y = y0 + i;
    // 只采同一行：纵向 3 行中值会被相邻条纹/边缘带偏（周期 2 的横条纹会翻成反色）。
    const ls = [];
    for (let k = 0; k < lw; k++) {
      const c = stripPx(strip, x0 - lw + k, y);
      if (!inkLikeColor(c, fg, bg)) ls.push(c);
    }
    if (ls.length) left[i] = medianRgb(ls);
    const rs = [];
    for (let k = 0; k < rw; k++) {
      const c = stripPx(strip, x1 + k, y);
      if (!inkLikeColor(c, fg, bg)) rs.push(c);
    }
    if (rs.length) right[i] = medianRgb(rs);
  }
  if (!left.some(Boolean) && !right.some(Boolean)) return null;
  fillSide(left);
  fillSide(right);
  const l0 = x0 - lw / 2;
  const l1 = x1 + rw / 2;
  const span = l1 - l0 || 1;
  return (x, y) => {
    const i = clamp(Math.floor(y) - y0, 0, h - 1);
    const L = left[i];
    const R = right[i];
    if (!L && !R) return null;
    const a = L || R;
    const b = R || L;
    const t = clamp((x - l0) / span, 0, 1);
    return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
  };
}

/* 用矩形上下（"v"）或左右（"h"）的局部背景样本逐列/逐行插值重建矩形区域，
 * 返回不透明 patch；样本全部被前景污染或采不到时返回 null（调用方退回平涂）。 */
function reconstructRectBg(x0, y0, x1, y1, mode, fg, bg) {
  x0 = clamp(Math.floor(x0), 0, natW);
  y0 = clamp(Math.floor(y0), 0, natH);
  x1 = clamp(Math.ceil(x1), x0, natW);
  y1 = clamp(Math.ceil(y1), y0, natH);
  const w = x1 - x0;
  const h = y1 - y0;
  if (w <= 0 || h <= 0) return null;
  const model =
    mode === "h" ? rowBgModel(x0, x1, y0, y1, fg, bg) : columnBgModel(x0, x1, y0, y1, fg, bg);
  if (!model) return null;
  const out = new Uint8ClampedArray(w * h * 4);
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const c = model(x, y) || bg;
      const idx = ((y - y0) * w + (x - x0)) * 4;
      out[idx] = c[0];
      out[idx + 1] = c[1];
      out[idx + 2] = c[2];
      out[idx + 3] = 255;
    }
  }
  return { x: x0, y: y0, width: w, height: h, data: out };
}

/* 从 box 向左/右扫描连续空白列（返回像素数）。
 * 用行带上下方局部背景逐列插值判断，能适应渐变和照片背景；
 * 纹理残差超过阈值即停止，不会把纹理当作可扩展空白。 */
function scanFreeCols(box, bg, dir, selL, selR, occupied, allInk) {
  if (backgroundIsTextured(box, allInk)) return 0;
  const y0 = clamp(Math.floor(box.y), 0, natH - 1);
  const y1 = clamp(Math.ceil(box.y + box.height), y0 + 1, natH);
  const h = y1 - y0;
  const boxRight = box.x + box.width;
  const boxLeft = box.x;
  if (dir > 0) {
    // Skip the glyph antialiasing fringe just outside the tight ink box.
    const start = clamp(Math.ceil(boxRight) + 2, 0, natW);
    const end = clamp(Math.floor(selR), start, natW);
    const w = end - start;
    if (w <= 0) return 0;
    const model = columnBgModel(start, end, y0, y1, null, bg);
    const strip = readStrip(Math.max(0, start - 1), y0, w + (start > 0 ? 1 : 0), h);
    if (!strip) return 0;
    let free = 0;
    for (let x = start; x < end; x++) {
      let ok = true;
      for (let y = y0; y < y1; y++) {
        const exp = (model && model(x, y)) || bg;
        const c = stripPx(strip, x, y);
        if (maxChanDiff(c, exp) > SCAN_TOL) {
          ok = false;
          break;
        }
        // 容器边界（按钮/色块边缘）：相邻列背景突变即停止扩展。
        if (x > start && x > 0 && maxChanDiff(c, stripPx(strip, x - 1, y)) > 24) {
          ok = false;
          break;
        }
      }
      if (!ok) break;
      free++;
    }
    for (const r of occupied) {
      if (r.y + r.height <= y0 || r.y >= y1) continue;
      if (r.x >= boxRight) free = Math.min(free, Math.max(0, Math.floor(r.x - boxRight)));
    }
    if (allInk) {
      for (const o of allInk) {
        const ow = o.w != null ? o.w : o.width;
        const oh = o.h != null ? o.h : o.height;
        if (o.y + oh <= y0 || o.y >= y1) continue;
        if (o.x >= boxRight) free = Math.min(free, Math.max(0, Math.floor(o.x - boxRight)));
      }
    }
    return free;
  }
  const start = clamp(Math.floor(boxLeft) - 2, 0, natW);
  const end = clamp(Math.ceil(selL), 0, start);
  const w = start - end;
  if (w <= 0) return 0;
  const model = columnBgModel(end, start, y0, y1, null, bg);
  const strip = readStrip(end, y0, w + (start < natW ? 1 : 0), h);
  if (!strip) return 0;
  let free = 0;
  for (let x = start - 1; x >= end; x--) {
    let ok = true;
    for (let y = y0; y < y1; y++) {
      const exp = (model && model(x, y)) || bg;
      const c = stripPx(strip, x, y);
      if (maxChanDiff(c, exp) > SCAN_TOL) {
        ok = false;
        break;
      }
      if (x < start - 1 && x + 1 < natW && maxChanDiff(c, stripPx(strip, x + 1, y)) > 24) {
        ok = false;
        break;
      }
    }
    if (!ok) break;
    free++;
  }
  for (const r of occupied) {
    if (r.y + r.height <= y0 || r.y >= y1) continue;
    if (r.x + r.width <= boxLeft) {
      free = Math.min(free, Math.max(0, Math.floor(boxLeft - (r.x + r.width))));
    }
  }
  if (allInk) {
    for (const o of allInk) {
      const ow = o.w != null ? o.w : o.width;
      const oh = o.h != null ? o.h : o.height;
      if (o.y + oh <= y0 || o.y >= y1) continue;
      if (o.x + ow <= boxLeft) {
        free = Math.min(free, Math.max(0, Math.floor(boxLeft - (o.x + ow))));
      }
    }
  }
  return free;
}

/* 高纹理背景上的单行块扩展：不重绘背景（trans 透明，原纹理直接透出），
 * 仅按选区/已占用区域/其他原文墨迹框和上限计算安全空间。 */
function scanFreeColsGeometry(box, dir, selL, selR, occupied, allInk, maxFree) {
  const y0 = clamp(Math.floor(box.y), 0, natH - 1);
  const y1 = clamp(Math.ceil(box.y + box.height), y0 + 1, natH);
  const boxRight = box.x + box.width;
  const boxLeft = box.x;
  const cap = Math.max(0, Math.floor(maxFree));
  if (dir > 0) {
    const start = clamp(Math.ceil(boxRight) + 2, 0, natW);
    let free = Math.min(cap, Math.max(0, Math.floor(selR) - start));
    for (const r of occupied) {
      if (r.y + r.height <= y0 || r.y >= y1) continue;
      if (r.x >= boxRight) free = Math.min(free, Math.max(0, Math.floor(r.x - start)));
    }
    if (allInk) {
      for (const o of allInk) {
        const ow = o.w != null ? o.w : o.width;
        const oh = o.h != null ? o.h : o.height;
        if (o.y + oh <= y0 || o.y >= y1) continue;
        if (o.x >= boxRight) free = Math.min(free, Math.max(0, Math.floor(o.x - start)));
      }
    }
    return Math.max(0, free);
  }
  const start = clamp(Math.floor(boxLeft) - 2, 0, natW);
  let free = Math.min(cap, Math.max(0, start - Math.ceil(selL)));
  for (const r of occupied) {
    if (r.y + r.height <= y0 || r.y >= y1) continue;
    if (r.x + r.width <= boxLeft) free = Math.min(free, Math.max(0, start - Math.ceil(r.x + r.width)));
  }
  if (allInk) {
    for (const o of allInk) {
      const ow = o.w != null ? o.w : o.width;
      const oh = o.h != null ? o.h : o.height;
      if (o.y + oh <= y0 || o.y >= y1) continue;
      if (o.x + ow <= boxLeft) free = Math.min(free, Math.max(0, start - Math.ceil(o.x + ow)));
    }
  }
  return Math.max(0, free);
}

/* 从 box 向下扫描连续空白行（返回像素数），用左右两侧局部背景逐行插值判断。 */
function scanFreeRowsBelow(box, bg, selB, occupied, allInk) {
  if (backgroundIsTextured(box, allInk)) return 0;
  const x0 = clamp(Math.floor(box.x), 0, natW - 1);
  const x1 = clamp(Math.ceil(box.x + box.width), x0 + 1, natW);
  const y0 = clamp(Math.ceil(box.y + box.height), 0, natH);
  const y1 = clamp(Math.floor(selB), y0, natH);
  if (y1 <= y0) return 0;
  const w = x1 - x0;
  const h = y1 - y0;
  const model = rowBgModel(x0, x1, y0, y1, null, bg);
  const strip = readStrip(x0, y0, w, h);
  if (!strip) return 0;
  let free = 0;
  for (let y = y0; y < y1; y++) {
    let ok = true;
    for (let x = x0; x < x1; x++) {
      const exp = (model && model(x, y)) || bg;
      if (maxChanDiff(stripPx(strip, x, y), exp) > SCAN_TOL) {
        ok = false;
        break;
      }
    }
    if (!ok) {
      // Ignore the glyph antialiasing fringe directly under the tight ink box.
      if (y - y0 < 2) continue;
      break;
    }
    free = y - y0 + 1;
  }
  for (const r of occupied) {
    if (r.x + r.width <= x0 || r.x >= x1) continue;
    if (r.y >= y0) free = Math.min(free, Math.max(0, Math.floor(r.y - y0)));
  }
  if (allInk) {
    for (const o of allInk) {
      const ow = o.w != null ? o.w : o.width;
      const oh = o.h != null ? o.h : o.height;
      if (o.x + ow <= x0 || o.x >= x1) continue;
      if (o.y >= y0) free = Math.min(free, Math.max(0, Math.floor(o.y - y0)));
    }
  }
  return free;
}

function colHasContent(strip, x, y0, y1, model, bg) {
  for (let y = y0; y < y1; y++) {
    const exp = (model && model(x, y)) || bg;
    if (maxChanDiff(stripPx(strip, x, y), exp) > SCAN_TOL) return true;
  }
  return false;
}

/* 块对齐推断：只在左右两侧都找到真实内容/容器边界（或两侧都没有任何内容，
 * 选区边缘才代表容器）时才判居中/右对齐；单侧有内容时不能把选区边缘
 * 当作容器边界，否则贴左的按钮文字会被误判成右对齐。 */
function inferBlockAlignment(para, bg) {
  if (!para.box || !selection) return "left";
  const box = para.box;
  const y0 = clamp(Math.floor(box.y), 0, natH - 1);
  const y1 = clamp(Math.ceil(box.y + box.height), y0 + 1, natH);
  const sb = selectionBounds();
  const selL = sb.x0;
  const selR = sb.x1;
  const inkL = clamp(Math.floor(box.x), selL, selR);
  const inkR = clamp(Math.ceil(box.x + box.width), inkL, selR);
  // Skip a couple of pixels next to the tight ink box: faint glyph
  // antialiasing sits just outside it and must not count as a container edge.
  const scanL1 = Math.max(selL, inkL - 2);
  const scanR0 = Math.min(selR, inkR + 2);
  let leftStop = null;
  let rightStop = null;
  try {
    if (scanL1 > selL) {
      const model = columnBgModel(selL, scanL1, y0, y1, null, bg);
      const strip = readStrip(selL, y0, scanL1 - selL, y1 - y0);
      if (strip) {
        for (let x = scanL1 - 1; x >= selL; x--) {
          if (colHasContent(strip, x, y0, y1, model, bg)) {
            leftStop = x + 1;
            break;
          }
        }
      }
    }
    if (scanR0 < selR) {
      const model = columnBgModel(scanR0, selR, y0, y1, null, bg);
      const strip = readStrip(scanR0, y0, selR - scanR0, y1 - y0);
      if (strip) {
        for (let x = scanR0; x < selR; x++) {
          if (colHasContent(strip, x, y0, y1, model, bg)) {
            rightStop = x;
            break;
          }
        }
      }
    }
  } catch {
    return "left";
  }
  const px = para.fontPx || 14;
  let leftMargin;
  let rightMargin;
  if (leftStop == null && rightStop == null) {
    // 两侧都没有内容：选区边缘就是容器边界。
    leftMargin = inkL - selL;
    rightMargin = selR - inkR;
  } else if (leftStop != null && rightStop != null) {
    leftMargin = inkL - leftStop;
    rightMargin = rightStop - inkR;
  } else if (leftStop != null) {
    // 左侧有真实内容、右侧空白到选区边缘：右侧边缘可视为容器边界。
    leftMargin = inkL - leftStop;
    rightMargin = selR - inkR;
  } else {
    // 左侧空白到选区边缘、右侧有内容：不能把选区左边缘当作容器左边界。
    return "left";
  }
  const maxMargin = Math.max(leftMargin, rightMargin);
  if (maxMargin < px * 1.5) return "left";
  if (
    leftMargin >= px * 0.5 &&
    rightMargin >= px * 0.5 &&
    Math.abs(leftMargin - rightMargin) <= Math.max(4, maxMargin * 0.3)
  ) {
    return "center";
  }
  if (leftMargin > rightMargin * 2.5 && leftMargin >= px * 2) return "right";
  return "left";
}

/* 局部背景是否高纹理（横/竖条纹、棋盘格、噪点）：在 box 外 6px 环带里统计
 * 相邻像素差，排除其他文字墨迹框。照片噪声（±7）相邻差约 4.7/通道，低于阈值；
 * 条纹/棋盘/噪点背景明显高于阈值。 */
function backgroundIsTextured(box, allInk) {
  const sb = selectionBounds();
  const bx0 = clamp(Math.floor(box.x), sb.x0, sb.x1);
  const bx1 = clamp(Math.ceil(box.x + box.width), bx0, sb.x1);
  const by0 = clamp(Math.floor(box.y), sb.y0, sb.y1);
  const by1 = clamp(Math.ceil(box.y + box.height), by0, sb.y1);
  const R = 6;
  const x0 = clamp(bx0 - R, sb.x0, sb.x1);
  const x1 = clamp(bx1 + R, x0, sb.x1);
  const y0 = clamp(by0 - R, sb.y0, sb.y1);
  const y1 = clamp(by1 + R, y0, sb.y1);
  const w = x1 - x0;
  const h = y1 - y0;
  if (w < 4 || h < 4) return false;
  const strip = readStrip(x0, y0, w, h);
  if (!strip) return false;
  const valid = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const ax = x0 + x;
      const ay = y0 + y;
      // skip the box interior and any text ink box (expanded by 1px)
      if (ax >= bx0 - 1 && ax < bx1 + 1 && ay >= by0 - 1 && ay < by1 + 1) continue;
      let ink = false;
      if (allInk) {
        for (const o of allInk) {
          const ow = o.w != null ? o.w : o.width;
          const oh = o.h != null ? o.h : o.height;
          if (ax >= o.x - 1 && ax < o.x + ow + 1 && ay >= o.y - 1 && ay < o.y + oh + 1) {
            ink = true;
            break;
          }
        }
      }
      if (!ink) valid[y * w + x] = 1;
    }
  }
  let sumH = 0;
  let cntH = 0;
  let sumV = 0;
  let cntV = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (!valid[i]) continue;
      const a = stripPx(strip, x0 + x, y0 + y);
      if (x + 1 < w && valid[i + 1]) {
        const b = stripPx(strip, x0 + x + 1, y0 + y);
        sumH += Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2]);
        cntH++;
      }
      if (y + 1 < h && valid[i + w]) {
        const b = stripPx(strip, x0 + x, y0 + y + 1);
        sumV += Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2]);
        cntV++;
      }
    }
  }
  const meanH = cntH >= 12 ? sumH / cntH : 0;
  const meanV = cntV >= 12 ? sumV / cntV : 0;
  return meanH > 27 || meanV > 27;
}

/* OCR 框外 6px 环带采样：判断是否高纹理背景，并收集背景色板（排除框内和
 * 其他 OCR 框）。色板供 analyzeRegion 在高纹理背景上区分墨迹与背景花纹。 */
function ringTextureAndPalette(box, otherBoxes) {
  const bx0 = clamp(Math.floor(box.x), 0, natW);
  const by0 = clamp(Math.floor(box.y), 0, natH);
  const bx1 = clamp(Math.ceil(box.x + box.width), bx0, natW);
  const by1 = clamp(Math.ceil(box.y + box.height), by0, natH);
  const R = 6;
  const x0 = clamp(bx0 - R, 0, natW);
  const y0 = clamp(by0 - R, 0, natH);
  const x1 = clamp(bx1 + R, x0, natW);
  const y1 = clamp(by1 + R, y0, natH);
  const w = x1 - x0;
  const h = y1 - y0;
  if (w < 4 || h < 4) return { textured: false, palette: null };
  let data;
  try {
    data = sctx.getImageData(x0, y0, w, h).data;
  } catch {
    return { textured: false, palette: null };
  }
  const valid = new Uint8Array(w * h);
  valid.fill(1);
  // 排除框内与邻框（±1）像素：按矩形标记，避免对每个环带像素遍历全部邻框。
  const excludeRect = (ax0, ay0, ax1, ay1) => {
    const ex0 = clamp(ax0 - x0, 0, w);
    const ey0 = clamp(ay0 - y0, 0, h);
    const ex1 = clamp(ax1 - x0, ex0, w);
    const ey1 = clamp(ay1 - y0, ey0, h);
    for (let y = ey0; y < ey1; y++) {
      const row = y * w;
      for (let x = ex0; x < ex1; x++) valid[row + x] = 0;
    }
  };
  excludeRect(bx0 - 1, by0 - 1, bx1 + 1, by1 + 1);
  if (otherBoxes) {
    for (const o of otherBoxes) {
      if (!o) continue;
      excludeRect(o.x - 1, o.y - 1, o.x + o.width + 1, o.y + o.height + 1);
    }
  }
  let sumH = 0;
  let cntH = 0;
  let sumV = 0;
  let cntV = 0;
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      const i = row + x;
      if (!valid[i]) continue;
      const p = i * 4;
      if (x + 1 < w && valid[i + 1]) {
        const q = (i + 1) * 4;
        sumH += Math.abs(data[p] - data[q]) + Math.abs(data[p + 1] - data[q + 1]) + Math.abs(data[p + 2] - data[q + 2]);
        cntH++;
      }
      if (y + 1 < h && valid[i + w]) {
        const q = (i + w) * 4;
        sumV += Math.abs(data[p] - data[q]) + Math.abs(data[p + 1] - data[q + 1]) + Math.abs(data[p + 2] - data[q + 2]);
        cntV++;
      }
    }
  }
  const meanH = cntH >= 12 ? sumH / cntH : 0;
  const meanV = cntV >= 12 ? sumV / cntV : 0;
  const textured = meanH > 27 || meanV > 27;
  if (!textured) return { textured, palette: null };
  // 只有确认是高纹理背景才收集色板，纯色/渐变背景省去逐像素数组分配。
  const colors = [];
  for (let i = 0; i < w * h; i++) {
    if (!valid[i]) continue;
    const p = i * 4;
    colors.push([data[p], data[p + 1], data[p + 2]]);
  }
  if (colors.length === 0) return { textured, palette: null };
  const MAXP = 2048;
  let palette = colors;
  if (colors.length > MAXP) {
    palette = [];
    for (let i = 0; i < MAXP; i++) palette.push(colors[Math.floor((i * colors.length) / MAXP)]);
  }
  return { textured: true, palette };
}

function boxOverlapsInk(x0, y0, x1, y1, allInk) {
  if (!allInk) return false;
  for (const o of allInk) {
    const ow = o.w != null ? o.w : o.width;
    const oh = o.h != null ? o.h : o.height;
    if (x0 < o.x + ow + 1 && x1 > o.x - 1 && y0 < o.y + oh + 1 && y1 > o.y - 1) return true;
  }
  return false;
}

/* 在 allInk 之外寻找一个偏移 (dx, dy)，使平移后的源区域与目标区域周围 6px
 * 环带最吻合（周期纹理/条纹可精确吻合；照片噪声取最接近的邻域纹理）。
 * 返回 { dx, dy, score } 或 null。 */
function findCopyOffset(x0, y0, x1, y1, allInk) {
  const w = x1 - x0;
  const h = y1 - y0;
  if (w <= 0 || h <= 0) return null;
  const R = 6;
  const ux0 = clamp(x0 - R, 0, natW);
  const uy0 = clamp(y0 - R, 0, natH);
  const ux1 = clamp(x1 + R, ux0 + 1, natW);
  const uy1 = clamp(y1 + R, uy0 + 1, natH);
  const ringX = [];
  const ringY = [];
  for (let y = uy0; y < uy1; y++) {
    for (let x = ux0; x < ux1; x++) {
      if (x >= x0 - 1 && x < x1 + 1 && y >= y0 - 1 && y < y1 + 1) continue;
      if (boxOverlapsInk(x, y, x + 1, y + 1, allInk)) continue;
      ringX.push(x);
      ringY.push(y);
    }
  }
  const ringN = ringX.length;
  if (ringN < 16) return null;
  const M = 40 + Math.max(w, h) + R;
  const gx0 = clamp(x0 - M, 0, natW);
  const gy0 = clamp(y0 - M, 0, natH);
  const gx1 = clamp(x1 + M, gx0 + 1, natW);
  const gy1 = clamp(y1 + M, gy0 + 1, natH);
  const gw = gx1 - gx0;
  const gh = gy1 - gy0;
  const strip = readStrip(gx0, gy0, gw, gh);
  if (!strip) return null;
  const data = strip.data;
  const px = (x, y) => ((y - gy0) * gw + (x - gx0)) * 4;
  let best = null;
  const tryOffset = (dx, dy) => {
    const sx0 = x0 + dx;
    const sy0 = y0 + dy;
    if (sx0 < gx0 || sy0 < gy0 || sx0 + w > gx1 || sy0 + h > gy1) return;
    if (ringX[0] + dx < gx0 || ringX[0] + dx >= gx1) return;
    if (ringY[0] + dy < gy0 || ringY[0] + dy >= gy1) return;
    if (boxOverlapsInk(sx0, sy0, sx0 + w, sy0 + h, allInk)) return;
    let sum = 0;
    let sr = 0;
    let sg = 0;
    let sb = 0;
    for (let i = 0; i < ringN; i++) {
      const rx = ringX[i];
      const ry = ringY[i];
      const sx = rx + dx;
      const sy = ry + dy;
      if (sx < gx0 || sx >= gx1 || sy < gy0 || sy >= gy1) return;
      const bi = px(rx, ry);
      const si = px(sx, sy);
      const dr = data[bi] - data[si];
      const dg = data[bi + 1] - data[si + 1];
      const db = data[bi + 2] - data[si + 2];
      sum += Math.abs(dr) + Math.abs(dg) + Math.abs(db);
      sr += dr;
      sg += dg;
      sb += db;
    }
    const score = sum / ringN;
    if (!best || score < best.score - 1e-6) {
      best = { dx, dy, score, dr: sr / ringN, dg: sg / ringN, db: sb / ringN };
    }
  };
  for (let p = 2; p <= 40; p++) {
    tryOffset(0, h + p);
    tryOffset(0, -(h + p));
    tryOffset(w + p, 0);
    tryOffset(-(w + p), 0);
    if (best && best.score < 3) break;
  }
  return best;
}

/* 纹理感知擦除补丁：用邻近同纹理像素填充。
 * - 高纹理背景（analysis.textured）：整块墨迹框 ±1 复制，避免平滑重建抹掉花纹/噪点；
 * - 照片等低对比噪声背景：只重绘 eraseMask 附近 1px，并用环带平均色差校正渐变。 */
function buildCopyPatch(analysis, regionX, regionY, allInk) {
  if (!analysis) return null;
  const eb = analysis.eraseInk || analysis.ink;
  const em = analysis.eraseMask || analysis.mask;
  if (!eb || !em) return null;
  const W = analysis.width;
  const H = analysis.height;
  const full = !!analysis.textured;
  let x0;
  let y0;
  let x1;
  let y1;
  if (full) {
    x0 = clamp(Math.floor(regionX + eb.x - 1), regionX, regionX + W);
    y0 = clamp(Math.floor(regionY + eb.y - 1), regionY, regionY + H);
    x1 = clamp(Math.ceil(regionX + eb.x + eb.width + 1), x0, regionX + W);
    y1 = clamp(Math.ceil(regionY + eb.y + eb.height + 1), y0, regionY + H);
  } else {
    x0 = clamp(Math.floor(regionX + eb.x - 1), 0, natW);
    y0 = clamp(Math.floor(regionY + eb.y - 1), 0, natH);
    x1 = clamp(Math.ceil(regionX + eb.x + eb.width + 1), x0, natW);
    y1 = clamp(Math.ceil(regionY + eb.y + eb.height + 1), y0, natH);
  }
  if (x1 <= x0 || y1 <= y0) return null;
  const off = findCopyOffset(x0, y0, x1, y1, allInk);
  if (!off) return null;
  const w = x1 - x0;
  const h = y1 - y0;
  const src = readStrip(x0 + off.dx, y0 + off.dy, w, h);
  if (!src) return null;
  const out = new Uint8ClampedArray(w * h * 4);
  const useDelta = !analysis.textured && analysis.bgRms > 1.5 && analysis.bgRms <= 12;
  const dR = useDelta ? clamp(off.dr || 0, -48, 48) : 0;
  const dG = useDelta ? clamp(off.dg || 0, -48, 48) : 0;
  const dB = useDelta ? clamp(off.db || 0, -48, 48) : 0;
  const rad = 1;
  const maskAt = (rx, ry) => rx >= 0 && rx < W && ry >= 0 && ry < H && em[ry * W + rx];
  let covered = 0;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      if (!full) {
        let hit = false;
        for (let dy = -rad; dy <= rad && !hit; dy++) {
          for (let dx = -rad; dx <= rad; dx++) {
            if (maskAt(x + dx - regionX, y + dy - regionY)) {
              hit = true;
              break;
            }
          }
        }
        if (!hit) continue;
      }
      const si = ((y + off.dy - src.y) * src.w + (x + off.dx - src.x)) * 4;
      const oi = ((y - y0) * w + (x - x0)) * 4;
      out[oi] = src.data[si] + dR;
      out[oi + 1] = src.data[si + 1] + dG;
      out[oi + 2] = src.data[si + 2] + dB;
      out[oi + 3] = 255;
      covered++;
    }
  }
  if (!covered) return null;
  return { x: x0, y: y0, width: w, height: h, data: out };
}

/* 没有分析结果时的兜底擦除：整块矩形从邻近同纹理区域拷贝填充。 */
function buildRectCopyPatch(x0, y0, x1, y1, allInk) {
  const rx0 = clamp(Math.floor(x0), 0, natW);
  const ry0 = clamp(Math.floor(y0), 0, natH);
  const rx1 = clamp(Math.ceil(x1), rx0, natW);
  const ry1 = clamp(Math.ceil(y1), ry0, natH);
  if (rx1 <= rx0 || ry1 <= ry0) return null;
  const off = findCopyOffset(rx0, ry0, rx1, ry1, allInk);
  if (!off) return null;
  const src = readStrip(rx0 + off.dx, ry0 + off.dy, rx1 - rx0, ry1 - ry0);
  if (!src) return null;
  const out = new Uint8ClampedArray((rx1 - rx0) * (ry1 - ry0) * 4);
  for (let i = 0; i < out.length; i += 4) {
    out[i] = src.data[i];
    out[i + 1] = src.data[i + 1];
    out[i + 2] = src.data[i + 2];
    out[i + 3] = 255;
  }
  return { x: rx0, y: ry0, width: rx1 - rx0, height: ry1 - ry0, data: out };
}

/* 紧行距（pad=0）相邻行的墨迹框可能重叠 1px：本行字形的下伸部会落进邻行框，
 * 邻行字形顶部也会落进本行框。按邻行整行裁剪会在译文下方/上方留下残影，直接
 * 擦除又会破坏邻行原文。这里只保护重叠带里确实属于邻行的像素：以邻行
 * eraseMask 定位墨迹，再按竖直连通性判断——能连到邻行重叠带之外的墨迹，或
 * 无法证明属于本行重叠带之外墨迹的像素归邻行（保护）；明确只与本行墨迹相连
 * 的像素（如本行落进邻行框的下伸部）不保护，照常由本行擦除。 */
function neighborProtectMask(row, allRows) {
  const a = row.analysis;
  if (!a) return null;
  const rInk = row.inkBox;
  const rx0 = row.regionX;
  const ry0 = row.regionY;
  const rInkX1 = rInk.x + rInk.w;
  const rInkY1 = rInk.y + rInk.h;
  const rMask = a.mask || a.eraseMask;
  if (!rMask) return null;
  const connectsThrough = (mask, ox, oy, w, h, x, y, dir, boundary) => {
    const at = (yy) => {
      const mx = x - ox;
      const my = yy - oy;
      if (mx < 0 || my < 0 || mx >= w || my >= h) return false;
      return !!mask[my * w + mx];
    };
    let yy = y;
    if (!at(yy)) {
      const yy2 = yy + dir;
      if (at(yy2)) yy = yy2;
      else return false;
    }
    if (dir < 0) {
      while (yy >= boundary) {
        if (!at(yy)) return false;
        yy--;
      }
    } else {
      while (yy < boundary) {
        if (!at(yy)) return false;
        yy++;
      }
    }
    return at(yy);
  };
  let protect = null;
  for (const o of allRows) {
    if (o === row || !o.analysis || !o.inkBox) continue;
    const oInk = o.inkBox;
    const oInkX1 = oInk.x + oInk.w;
    const oInkY1 = oInk.y + oInk.h;
    const oy0 = Math.max(rInk.y, oInk.y);
    const oy1 = Math.min(rInkY1, oInkY1);
    if (oy1 <= oy0) continue;
    if (oInkX1 + 2 <= rInk.x || oInk.x - 2 >= rInkX1) continue;
    const oa = o.analysis;
    const oem = oa.eraseMask || oa.mask;
    const om = oa.mask || oa.eraseMask;
    if (!oem || !om) continue;
    const upper = oInkY1 <= rInkY1;
    const x0 = Math.max(rx0, oInk.x - 2, rInk.x - 2);
    const x1 = Math.min(rx0 + a.width, oInkX1 + 2, rInkX1 + 2);
    const y0 = Math.max(ry0, oy0);
    const y1 = Math.min(ry0 + a.height, oy1);
        const ownsAt = (x, y) => {
          const n = connectsThrough(
            om,
            o.regionX,
            o.regionY,
            oa.width,
            oa.height,
            x,
            y,
            upper ? -1 : 1,
            upper ? rInk.y : rInkY1,
          );
          const c = connectsThrough(
            rMask,
            rx0,
            ry0,
            a.width,
            a.height,
            x,
            y,
            upper ? 1 : -1,
            upper ? oy1 : oy0,
          );
          return { n, c };
        };
        const inMask = (mask, ox, oy, mw, mh, x, y) => {
          const mx = x - ox;
          const my = y - oy;
          if (mx < 0 || my < 0 || mx >= mw || my >= mh) return false;
          return !!mask[my * mw + mx];
        };
        for (let y = y0; y < y1; y++) {
          for (let x = x0; x < x1; x++) {
            const omx = x - o.regionX;
            const omy = y - o.regionY;
            if (omx < 0 || omy < 0 || omx >= oa.width || omy >= oa.height) continue;
            if (!oem[omy * oa.width + omx]) continue;
            const own = ownsAt(x, y);
            let nOwned = own.n;
            let cOwned = own.c;
            if (!nOwned && !cOwned) {
              // 抗锯齿淡边像素自身不满足连通条件：跟随相邻墨迹像素的归属。
              for (const [nx, ny] of [
                [x - 1, y],
                [x + 1, y],
                [x, y - 1],
                [x, y + 1],
              ]) {
                if (ny < oy0 || ny >= oy1) continue;
                const inkN = inMask(om, o.regionX, o.regionY, oa.width, oa.height, nx, ny);
                const inkC = inMask(rMask, rx0, ry0, a.width, a.height, nx, ny);
                if (!inkN && !inkC) continue;
                const o2 = ownsAt(nx, ny);
                if (o2.n && !o2.c) {
                  nOwned = true;
                  break;
                }
                if (o2.c && !o2.n) {
                  cOwned = true;
                  break;
                }
              }
            }
            // 明确属于本行（不连邻行、只连本行重叠带外墨迹）→ 不保护；其余归邻行保护。
            if (!nOwned && cOwned) continue;
            if (!protect) protect = new Uint8Array(a.width * a.height);
            const cx = x - rx0;
            const cy = y - ry0;
            if (cx >= 0 && cy >= 0 && cx < a.width && cy < a.height) protect[cy * a.width + cx] = 1;
          }
        }
  }
  return protect;
}

/* 把译文绘制到 trans 画布（原图像素坐标）。
 * skipped[i] 为真的段落（已经是目标语言、没有文字、或翻译失败）不覆盖，原图保持不动。 */
function buildTransLayer(paragraphs, translations, skipped = []) {
  transLayer = { paragraphs: [] };
  tctx.clearRect(0, 0, natW, natH);
  if (!selection) return;
  const selL = selection.x;
  const selR = selection.x + selection.w;
  const selB = selection.y + selection.h;
  const occupied = [];
  const patches = [];
  const fills = [];
  const texts = [];

  // 混排行的每个片段都在自己的切片内局部翻译；跳过的片段保持原像素和原字体，
  // 不再整行擦除重排（否则会把 skipped 的目标语言片段一起抹掉）。
  const jobs = [];
  for (let i = 0; i < paragraphs.length; i++) {
    if (skipped[i]) continue;
    const para = paragraphs[i];
    const text = translations[i] != null ? String(translations[i]) : "";
    if (text.trim() === "" || text.trim() === para.text.trim()) continue;
    jobs.push({ para, text, sortY: para.sortY != null ? para.sortY : para.box.y });
  }
  jobs.sort((a, b) => a.sortY - b.sortY || a.para.box.x - b.para.box.x);

  // Every original ink box (including skipped paragraphs) acts as an obstacle:
  // background patches may not grow into a neighbouring line's glyphs.
  const allInk = [];
  const allRows = [];
  for (const p of paragraphs) {
    for (const r of p.rows || []) {
      allInk.push(r.inkBox);
      allRows.push(r);
    }
  }

  // 额外行的行距用所选字号（约 1.35 倍行高），与原文行距无关。
  const extraStepOf = (font) => Math.max(1, Math.round(font * 1.35));

  for (const job of jobs) {
    const para = job.para;
    let text = job.text;
    // Keep the original list marker if the translator dropped it.
    const marker = /^\s*((?:[•·▪◦‣⁃●○■□◆◇※→]|(?:[-–—*+]|\d{1,3}[.)、]|[A-Za-z][.)])\s+))/.exec(para.text);
    if (marker && !looksLikeListItem(text)) {
      text = marker[1].trim() + " " + text.trim();
    }
    const rows = para.rows || [];
    if (rows.length === 0) continue;
    const paraBox = para.box;
    const fontPx = para.fontPx || 14;
    const weight = para.weight || 400;
    const targetFamily = transFontFamily(text);
    const firstAnalysis = rows[0].analysis;
    const fg = firstAnalysis ? firstAnalysis.fg : [20, 20, 20];
    const bg = firstAnalysis ? firstAnalysis.bgGlobal : [255, 255, 255];
    const S = rows.length;
    // Inline pieces of a mixed CJK/Latin line stay inside their own slice:
    // never re-align them or grow into the neighbouring (kept) text.
    const partial = !!para.partial;
    const alignment = partial ? "left" : para.alignment || inferBlockAlignment(para, bg);

    // 译文不得压到其他段落的原文墨迹或已绘制的译文。
    const otherInk = allInk.filter((o) => !rows.some((r) => r.inkBox === o));

    const texturedBg =
      partial
        ? false
        : backgroundIsTextured(paraBox, allInk) || rows.some((r) => r.analysis && r.analysis.textured);
    const selW = selR - selL;
    // 扩展宽度上限：单行最多半屏，多行最多 62% 屏宽，避免把整段拉成整屏单行。
    const capMax = Math.max(paraBox.width, selW * (S === 1 ? 0.5 : 0.62));
    const capW =
      S === 1
        ? Math.min(capMax, Math.max(paraBox.width * 4, paraBox.width + fontPx * 16))
        : Math.min(capMax, Math.max(paraBox.width * 2.2, paraBox.width + fontPx * 4));
    const capExtra = Math.max(0, Math.floor(capW - paraBox.width));
    const minFontPx = Math.max(6, fontPx * 0.8);
    // 混排片段可读下限：低于此字号肉眼不可读，宁可保留原文也不硬缩。
    const partialMinPx = Math.max(10, fontPx * 0.7);
    const measure = (str, px) => measureTextWidth(str, px, weight, targetFamily);
    let fitOrig = partial ? TL.fitSingleLine(text, paraBox.width, fontPx, partialMinPx, measure) : null;
    let extraLeft = 0;
    let extraRight = 0;
    if (!partial || S === 1) {
      const scanSide = (dir) => {
        if (texturedBg) {
          if (S !== 1) return 0;
          return scanFreeColsGeometry(paraBox, dir, selL, selR, occupied, allInk, capExtra);
        }
        const free = scanFreeCols(paraBox, bg, dir, selL, selR, occupied, allInk);
        return Math.min(free, capExtra);
      };
      if (partial) {
        // 混排片段放不下原字号/可读下限时，左右两侧空隙都尝试扩展
        // （scanFreeCols 不越过 otherInk/skipped 片段；碰撞由 collides 兜底）。
        // 优先向右（不移动起点），只向左补足达到原字号所需的宽度，避免译文
        // 无谓地漂到远处空白。
        if (fitOrig.overflow || fitOrig.fontPx < fontPx - 0.01) {
          // 预留 1px 间隙（与 collides 的 M=1 一致），避免贴到邻行墨迹被碰撞回退。
          const l = Math.max(0, scanSide(-1) - 1);
          const r = Math.max(0, scanSide(1) - 1);
          const need = Math.max(0, Math.ceil(measure(text, fontPx) - paraBox.width));
          const availR = Math.min(r, capExtra);
          const availL = Math.min(l, Math.max(0, capExtra - availR));
          if (availR + availL <= need) {
            extraRight = availR;
            extraLeft = availL;
          } else {
            extraRight = Math.min(availR, need);
            extraLeft = need - extraRight;
          }
        }
      } else if (S === 1) {
        // 单行块（如按钮文字）：两侧可用空间都纳入，一侧被容器边界限制时用另一侧
        // 内边距补齐，避免译文被挤到远小于原字号或越出容器。
        const l = scanSide(-1);
        const r = scanSide(1);
        if (alignment === "left") {
          extraRight = r;
          extraLeft = Math.min(l, Math.max(0, capExtra - extraRight));
        } else if (alignment === "right") {
          extraLeft = l;
          extraRight = Math.min(r, Math.max(0, capExtra - extraLeft));
        } else {
          const sym = Math.min(l, r, Math.floor(capExtra / 2));
          extraLeft = sym;
          extraRight = sym;
        }
      } else if (alignment === "left") {
        extraRight = scanSide(1);
      } else if (alignment === "right") {
        extraLeft = scanSide(-1);
      } else {
        const l = scanSide(-1);
        const r = scanSide(1);
        const sym = Math.min(l, r, Math.floor(capExtra / 2));
        extraLeft = sym;
        extraRight = sym;
      }
    }
    const expandedBox = {
      x: paraBox.x - extraLeft,
      y: paraBox.y,
      width: paraBox.width + extraLeft + extraRight,
      height: paraBox.height,
    };
    const stepEst = extraStepOf(fontPx);
    const freeBelowOrig = partial ? 0 : scanFreeRowsBelow(paraBox, bg, selB, occupied, allInk);
    const maxExtraOrig = partial ? 0 : Math.floor(freeBelowOrig / stepEst);
    // 单行源文永远保持单行：放不下就保留原文，绝不折成窄列多行。
    // 多行段落优先原列宽；只有能在扩展后保持更大字号或减少行数时才横向扩展。
    if (!partial) {
      if (S === 1) {
        fitOrig = TL.fitText(text, paraBox.width, 1, fontPx, minFontPx, measure);
      } else {
        fitOrig = TL.fitText(text, paraBox.width, S + maxExtraOrig, fontPx, minFontPx, measure);
      }
    }
    let fit = fitOrig;
    let freeBelow = freeBelowOrig;
    let useExpanded = false;
    const origFits = !fitOrig.overflow && fitOrig.fontPx === fontPx && fitOrig.lines.length <= S;
    // 多行段落即使原列宽能放下，只要译文仍会折行，也尝试同字号减行扩展
    // （消除窄列/孤字），上限由 capW 限制。
    const canReduceLines = S > 1 && !fitOrig.overflow && fitOrig.lines.length > 1;
    if ((!partial || S === 1) && expandedBox.width > paraBox.width + 0.5 && (!origFits || canReduceLines)) {
      const freeBelowExp = scanFreeRowsBelow(expandedBox, bg, selB, occupied, allInk);
      const maxExtraExp = Math.floor(freeBelowExp / stepEst);
      const fitExp = partial
        ? TL.fitSingleLine(text, expandedBox.width, fontPx, partialMinPx, measure)
        : TL.fitText(
            text,
            expandedBox.width,
            S === 1 ? 1 : S + maxExtraExp,
            fontPx,
            minFontPx,
            measure,
          );
      let expBetter = false;
      if (!fitExp.overflow) {
        if (S === 1) {
          // 单行块横向扩展：保持单行且字号更大/由溢出变可放下。
          expBetter =
            fitExp.lines.length === 1 &&
            (fitOrig.overflow ||
              fitExp.fontPx > fitOrig.fontPx ||
              (fitExp.fontPx === fitOrig.fontPx && fitOrig.lines.length > 1));
        } else if (fitOrig.overflow) {
          expBetter = true;
        } else {
          // 同字号可换行时也允许扩展，只要行数确实减少（消除窄列/孤字）。
          expBetter =
            fitExp.fontPx > fitOrig.fontPx ||
            (fitExp.fontPx === fitOrig.fontPx && fitExp.lines.length < fitOrig.lines.length);
        }
      }
      if (expBetter) {
        fit = fitExp;
        freeBelow = freeBelowExp;
        useExpanded = true;
      }
    }


    const anchorXFor = (expanded) => {
      const el = expanded ? extraLeft : 0;
      const er = expanded ? extraRight : 0;
      if (alignment === "center") return paraBox.x + paraBox.width / 2;
      if (alignment === "right") return paraBox.x + paraBox.width + er;
      return paraBox.x - el;
    };
    const layoutFor = (f, expanded) => {
      const anchorX = anchorXFor(expanded);
      const chosenFont = f.fontPx;
      const lines = f.lines;
      const lineMetrics = lines.map((ln) => measureInk(ln, chosenFont, weight, targetFamily));
      const lineWidths = lineMetrics.map((m) => m.width);
      // 左对齐时保留原文的悬挂缩进（列表续行/多行段落第 j 行的缩进）。
      const indentTol = Math.max(2, fontPx * 0.35);
      const lastRowX = rows.length > 1 ? rows[rows.length - 1].inkBox.x : paraBox.x;
      const baseLeft = alignment === "left" && expanded ? paraBox.x - extraLeft : paraBox.x;
      const leftX = (j) => {
        const rx = j < rows.length ? rows[j].inkBox.x : lastRowX;
        return rx > paraBox.x + indentTol ? rx : baseLeft;
      };
      const lineX = (j) => {
        if (alignment === "center") return anchorX - lineWidths[j] / 2;
        if (alignment === "right") return anchorX - lineWidths[j];
        return leftX(j);
      };
      const extraStep = extraStepOf(chosenFont);
      const baselineFor = (j) => {
        if (j < rows.length) return rows[j].baselineY;
        return rows[rows.length - 1].baselineY + (j - rows.length + 1) * extraStep;
      };
      let textLeft = Infinity;
      let textRight = -Infinity;
      let textTop = Infinity;
      let textBottom = -Infinity;
      for (let j = 0; j < lines.length; j++) {
        const lx = lineX(j);
        const by = baselineFor(j);
        const lm = lineMetrics[j];
        textLeft = Math.min(textLeft, lx);
        textRight = Math.max(textRight, lx + lm.width);
        textTop = Math.min(textTop, by - lm.ascent);
        textBottom = Math.max(textBottom, by + lm.descent);
      }
      return {
        chosenFont,
        lines,
        lineMetrics,
        lineX,
        baselineFor,
        textLeft,
        textRight,
        textTop,
        textBottom,
        expanded,
        bbox: { x: textLeft, y: textTop, width: textRight - textLeft, height: textBottom - textTop },
      };
    };
    const collides = (bb) => {
      const hit = (r) => {
        const rw = r.w != null ? r.w : r.width;
        const rh = r.h != null ? r.h : r.height;
        // 1px 余量：译文与邻行/已绘制译文之间至少留出 1px 间隙。
        const M = 1;
        return (
          bb.x < r.x + rw + M &&
          bb.x + bb.width > r.x - M &&
          bb.y < r.y + rh + M &&
          bb.y + bb.height > r.y - M
        );
      };
      for (const o of otherInk) if (hit(o)) return true;
      for (const r of occupied) if (hit(r)) return true;
      return false;
    };
    // 候选排版：先用最优方案；若压到邻行原文或已绘译文，回退到原列宽/原行数；
    // 都放不下（或仍碰撞）就放弃覆盖、保留原文。
    const candidates = [{ f: fit, exp: useExpanded, free: freeBelow }];
    if (useExpanded) {
      candidates.push({
        f: partial ? fitOrig : TL.fitText(text, paraBox.width, S, fontPx, minFontPx, measure),
        exp: false,
        free: freeBelowOrig,
      });
    }
    if (fit.lines.length > S) {
      candidates.push({
        f: TL.fitText(text, paraBox.width, S, fontPx, minFontPx, measure),
        exp: false,
        free: freeBelowOrig,
      });
    }
    let chosen = null;
    for (const c of candidates) {
      if (!c.f || c.f.overflow) continue;
      const lay = layoutFor(c.f, c.exp);
      if (!collides(lay.bbox)) {
        chosen = Object.assign(lay, { free: c.free });
        break;
      }
    }
    if (!chosen) continue;
    if (!chosen.expanded) {
      extraLeft = 0;
      extraRight = 0;
      expandedBox.x = paraBox.x;
      expandedBox.width = paraBox.width;
    }
    freeBelow = chosen.free;
    const chosenFont = chosen.chosenFont;
    const lines = chosen.lines;
    const lineMetrics = chosen.lineMetrics;
    const lineX = chosen.lineX;
    const baselineFor = chosen.baselineFor;
    const textLeft = chosen.textLeft;
    const textRight = chosen.textRight;
    const textTop = chosen.textTop;
    const textBottom = chosen.textBottom;

    // 原文墨迹区擦除：光滑背景（纯色/渐变/深色）用局部多项式重建补丁；
    // 纹理/噪点背景用同纹理邻近拷贝补丁（周期纹理可精确复原，照片噪声保留
    // 颗粒）；纹理背景无法安全拷贝时放弃覆盖、保留原文。
    let eraseFailed = false;
    for (const row of rows) {
      if (!row.analysis) {
        const rectPatch = buildRectCopyPatch(
          row.inkBox.x - 1,
          row.inkBox.y - 1,
          row.inkBox.x + row.inkBox.w + 1,
          row.inkBox.y + row.inkBox.h + 1,
          allInk,
        );
        if (rectPatch) patches.push(rectPatch);
        else eraseFailed = true;
        if (eraseFailed) break;
        continue;
      }
      const a = row.analysis;
      let patch = null;
      if (a.textured || (a.bgRms || 0) > 2) {
        patch = buildCopyPatch(a, row.regionX, row.regionY, allInk);
        if (!patch && a.textured) {
          eraseFailed = true;
          break;
        }
      }
      if (!patch) {
        const rowInk = row.inkBox;
        let clipY0 = rowInk.y - 1;
        let clipY1 = rowInk.y + rowInk.h + 1;
        for (const o of allInk) {
          if (o === rowInk) continue;
          const ow = o.w != null ? o.w : o.width;
          const oh = o.h != null ? o.h : o.height;
          if (o.x + ow <= rowInk.x || o.x >= rowInk.x + rowInk.w) continue;
          // 邻行在上/下方：只裁到本行墨迹框边缘，重叠的像素行交给逐像素邻行
          // 墨迹保护（neighborProtectMask），避免把本行字形整行裁掉留下残影。
          if (o.y + oh <= rowInk.y + 1) clipY0 = Math.max(clipY0, Math.min(o.y + oh, rowInk.y));
          else if (o.y >= rowInk.y + rowInk.h - 1) {
            clipY1 = Math.min(clipY1, Math.max(o.y, rowInk.y + rowInk.h));
          }
        }
        const p = TL.buildPatch(a, {
          expandX: 1,
          expandY: 1,
          clipY0: clipY0 - row.regionY,
          clipY1: clipY1 - row.regionY,
          protect: neighborProtectMask(row, allRows),
        });
        if (p) {
          patch = {
            x: row.regionX + p.x,
            y: row.regionY + p.y,
            width: p.width,
            height: p.height,
            data: p.data,
          };
        }
      }
      if (patch) patches.push(patch);
    }
    if (eraseFailed) continue;

    // 译文超出原文块的区域不补背景：trans 画布保持透明，原图背景（包括
    // 渐变、照片、条纹、棋盘格）直接透出，避免重建误差和纹理被抹平。

    // 3) 译文绘制命令。
    for (let j = 0; j < lines.length; j++) {
      texts.push({
        text: lines[j],
        x: lineX(j),
        y: baselineFor(j),
        font: fontSpec(weight, chosenFont, targetFamily),
        color: TL.rgbString(fg),
      });
    }
    occupied.push({
      x: Math.min(paraBox.x, textLeft),
      y: Math.min(paraBox.y, textTop),
      width: Math.max(paraBox.x + paraBox.width, textRight) - Math.min(paraBox.x, textLeft),
      height: Math.max(paraBox.y + paraBox.height, textBottom) - Math.min(paraBox.y, textTop),
    });
    transLayer.paragraphs.push({ box: paraBox, text });
  }

  tctx.save();
  for (const f of fills) {
    if (f.width <= 0 || f.height <= 0) continue;
    tctx.fillStyle = f.color;
    tctx.fillRect(f.x, f.y, f.width, f.height);
  }
  for (const p of patches) {
    try {
      tctx.putImageData(new ImageData(p.data, p.width, p.height), p.x, p.y);
    } catch {
      /* ignore */
    }
  }
  tctx.textBaseline = "alphabetic";
  tctx.textAlign = "left";
  for (const t of texts) {
    tctx.font = t.font;
    tctx.fillStyle = t.color;
    tctx.fillText(t.text, t.x, t.y);
  }
  tctx.restore();
}

function positionTransUi() {
  if (transToggle.hidden) return;
  if (!selection) return;
  if (transLayer && transLayer.info) {
    // 目标语言已在下拉里显示，这里只标出自动识别的原文语言和翻译服务。
    const info = transLayer.info;
    const src = LANG_LABELS[info.src] || info.src;
    transLabel.textContent = info.provider ? `原文 ${src} · ${info.provider}` : `原文 ${src}`;
  }
  // 胶囊放在选区上方居中；空间不足放选区内顶部。
  const tW = transToggle.offsetWidth;
  const tH = transToggle.offsetHeight;
  const cx = vx(selection.x + selection.w / 2);
  const selTop = vy(selection.y);
  let left = clamp(cx - tW / 2, 8, viewW - tW - 8);
  let top = selTop - tH - 8;
  if (top < 6) top = vy(selection.y) + 8;
  transToggle.style.left = `${left}px`;
  transToggle.style.top = `${top}px`;
}
async function toggleOcr() {
  if (busy) return;
  // 已显示高亮 → 关闭。
  if (ocrLayout) {
    exitOcrMode();
    return;
  }
  if (!selection) return;
  if (typeof api.ocrLayout !== "function") {
    // 退回旧版纯文本 OCR。
    return runOcrTextOnly();
  }
  const version = selectionVersion;
  const url = await exportSelectionPng({ annotations: false, translation: false });
  if (!url) return;

  busy = true;
  setBtnBusy("ocr", true);
  showPanelLoading("提取文字", "识别中…");
  try {
    const layout = await api.ocrLayout(url);
    if (version !== selectionVersion) return;
    const lines = (layout && layout.lines) || [];
    if (lines.length === 0) {
      showToast("未识别到文字");
      hidePanel();
      return;
    }
    ocrLayout = { lines };
    buildOcrModel();
    ocrText = ocrModel.fullText;
    ocrSel = null;
    root.dataset.ocr = "true";
    // 与原位翻译互斥：隐藏译文层。
    if (transVisible) {
      transVisible = false;
      trans.hidden = true;
    }
    renderOcrBoxes();
    showOcrPanel(ocrText);
  } catch (err) {
    if (version !== selectionVersion) return;
    showPanelError("识别失败：" + messageOf(err));
  } finally {
    busy = false;
    setBtnBusy("ocr", false);
    syncToolbar();
  }
}

// 退出提取文字模式：清高亮、选择、面板、data-ocr。
function exitOcrMode() {
  ocrLayout = null;
  ocrModel = null;
  ocrSel = null;
  ocrSelecting = false;
  ocrBoxes.innerHTML = "";
  root.dataset.ocr = "false";
  if (typeof CSS !== "undefined" && CSS.highlights) CSS.highlights.delete("ocr-sel");
  hidePanel();
  syncToolbar();
}

/* 构建阅读顺序的行模型 + 每行字符矩形 + 全文字符偏移映射。 */
function buildOcrModel() {
  const sx = selection.x;
  const sy = selection.y;
  const lines = (ocrLayout.lines || [])
    .filter((l) => l && l.box && String(l.text || "") !== "")
    .map((l) => ({
      text: String(l.text),
      box: { x: l.box.x + sx, y: l.box.y + sy, width: l.box.width, height: l.box.height },
    }))
    // 阅读顺序：先 y 后 x。
    .sort((a, b) => a.box.y - b.box.y || a.box.x - b.box.x);

  octx.save();
  let offset = 0;
  const modelLines = [];
  let fullText = "";
  for (let li = 0; li < lines.length; li++) {
    const ln = lines[li];
    const text = ln.text;
    // 用一个与行高匹配的字号度量字宽比例。
    const fontPx = Math.max(8, ln.box.height * 0.8);
    octx.font = `${fontPx}px "Segoe UI","Microsoft YaHei",sans-serif`;
    const widths = [];
    let total = 0;
    for (const ch of text) {
      const w = octx.measureText(ch).width || 1;
      widths.push(w);
      total += w;
    }
    if (total <= 0) total = 1;
    // 字符矩形：按累计宽度比例分布在行 box 宽度内。
    const chars = [];
    let acc = 0;
    const charArr = Array.from(text);
    for (let i = 0; i < charArr.length; i++) {
      const x0 = ln.box.x + (acc / total) * ln.box.width;
      acc += widths[i];
      const x1 = ln.box.x + (acc / total) * ln.box.width;
      chars.push({ x: x0, w: Math.max(0.5, x1 - x0) });
    }
    const startOffset = offset;
    fullText += text;
    offset += charArr.length;
    modelLines.push({
      text,
      box: ln.box,
      chars,
      startOffset,
      len: charArr.length,
      y0: ln.box.y,
      y1: ln.box.y + ln.box.height,
    });
    if (li < lines.length - 1) {
      fullText += "\n";
      offset += 1; // 行间 \n 占一个偏移
    }
  }
  octx.restore();
  ocrModel = { lines: modelLines, fullText };
}

async function runOcrTextOnly() {
  const version = selectionVersion;
  const url = await exportSelectionPng({ annotations: false, translation: false });
  if (!url) return;
  busy = true;
  setBtnBusy("ocr", true);
  showPanelLoading("提取文字", "识别中…");
  try {
    const text = await api.ocr(url);
    if (version !== selectionVersion) return;
    ocrText = text || "";
    showOcrPanel(ocrText);
  } catch (err) {
    if (version !== selectionVersion) return;
    showPanelError("识别失败：" + messageOf(err));
  } finally {
    busy = false;
    setBtnBusy("ocr", false);
    syncToolbar();
  }
}

/* 画 overlay：每行一个很淡的行框提示 + 选中部分的高亮矩形。 */
function renderOcrBoxes() {
  ocrBoxes.innerHTML = "";
  if (!ocrModel) return;
  // 行框提示。
  for (const ln of ocrModel.lines) {
    const el = document.createElement("div");
    el.className = "ocr-box";
    el.style.left = `${vx(ln.box.x)}px`;
    el.style.top = `${vy(ln.box.y)}px`;
    el.style.width = `${ln.box.width * view.sx}px`;
    el.style.height = `${ln.box.height * view.sy}px`;
    ocrBoxes.appendChild(el);
  }
  renderOcrSelection();
}

/* 选中高亮：把全局偏移范围映射回每行，画蓝色矩形。 */
function renderOcrSelection() {
  // 移除旧的高亮矩形。
  for (const el of ocrBoxes.querySelectorAll(".ocr-sel")) el.remove();
  if (!ocrModel || !ocrSel) return;
  const lo = Math.min(ocrSel.anchor, ocrSel.focus);
  const hi = Math.max(ocrSel.anchor, ocrSel.focus);
  if (hi <= lo) return;
  for (const ln of ocrModel.lines) {
    const ls = ln.startOffset;
    const le = ln.startOffset + ln.len;
    const from = Math.max(lo, ls);
    const to = Math.min(hi, le);
    if (to <= from) continue;
    const ci0 = from - ls;
    const ci1 = to - ls;
    const x0 = ln.chars[ci0] ? ln.chars[ci0].x : ln.box.x;
    const last = ln.chars[ci1 - 1];
    const x1 = last ? last.x + last.w : ln.box.x + ln.box.width;
    const el = document.createElement("div");
    el.className = "ocr-sel";
    el.style.left = `${vx(x0)}px`;
    el.style.top = `${vy(ln.box.y)}px`;
    el.style.width = `${(x1 - x0) * view.sx}px`;
    el.style.height = `${ln.box.height * view.sy}px`;
    ocrBoxes.appendChild(el);
  }
}

/* 图片坐标 → 最近的全局字符偏移（用于拖动选字）。 */
function pointToOffset(p) {
  if (!ocrModel || ocrModel.lines.length === 0) return 0;
  // 1) 找纵向包含该点的行，否则取最近的行。
  let line = null;
  let bestDy = Infinity;
  for (const ln of ocrModel.lines) {
    if (p.y >= ln.y0 && p.y <= ln.y1) { line = ln; break; }
    const dy = p.y < ln.y0 ? ln.y0 - p.y : p.y - ln.y1;
    if (dy < bestDy) { bestDy = dy; line = ln; }
  }
  if (!line) return 0;
  // 2) 行内找最近的字符边界。
  if (p.x <= line.box.x) return line.startOffset;
  if (p.x >= line.box.x + line.box.width) return line.startOffset + line.len;
  for (let i = 0; i < line.chars.length; i++) {
    const c = line.chars[i];
    const mid = c.x + c.w / 2;
    if (p.x < mid) return line.startOffset + i;
  }
  return line.startOffset + line.len;
}

/* 单击选中整行。 */
function offsetLineRange(p) {
  if (!ocrModel) return null;
  for (const ln of ocrModel.lines) {
    if (p.y >= ln.y0 && p.y <= ln.y1) {
      return { anchor: ln.startOffset, focus: ln.startOffset + ln.len };
    }
  }
  return null;
}

/* 取当前选中的全文子串（跨行含 \n）。 */
function ocrSelectedText() {
  if (!ocrModel || !ocrSel) return "";
  const lo = Math.min(ocrSel.anchor, ocrSel.focus);
  const hi = Math.max(ocrSel.anchor, ocrSel.focus);
  if (hi <= lo) return "";
  return Array.from(ocrModel.fullText).slice(lo, hi).join("");
}

/* 图上的选择 → 同步到面板：原生选区 + CSS Highlight + 滚动可见。 */
function syncSelectionToPanel() {
  if (!ocrModel || panel.hidden) return;
  const node = panelText.firstChild;
  if (!node || node.nodeType !== Node.TEXT_NODE) return;
  const maxLen = node.textContent.length;
  suppressPanelSelSync = true;
  try {
    if (!ocrSel) {
      if (typeof CSS !== "undefined" && CSS.highlights) CSS.highlights.delete("ocr-sel");
      const s = window.getSelection();
      if (s && panelText.contains(s.anchorNode)) s.removeAllRanges();
      return;
    }
    const lo = clamp(Math.min(ocrSel.anchor, ocrSel.focus), 0, maxLen);
    const hi = clamp(Math.max(ocrSel.anchor, ocrSel.focus), 0, maxLen);
    const range = document.createRange();
    range.setStart(node, lo);
    range.setEnd(node, hi);
    // CSS Custom Highlight（不抢焦点）。
    if (typeof Highlight !== "undefined" && CSS.highlights) {
      CSS.highlights.set("ocr-sel", new Highlight(range));
    }
    // 滚动到可见。
    const rects = range.getClientRects();
    if (rects.length) {
      const r = rects[0];
      const pr = panelText.getBoundingClientRect();
      if (r.top < pr.top || r.bottom > pr.bottom) {
        panelText.scrollTop += r.top - pr.top - pr.height / 2;
      }
    }
  } finally {
    suppressPanelSelSync = false;
  }
}

/* 面板原生选择 → 同步到图上高亮。 */
function onPanelSelectionChange() {
  if (suppressPanelSelSync) return;
  if (!ocrModel || panel.hidden) return;
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0) return;
  const node = panelText.firstChild;
  if (!node) return;
  if (!panelText.contains(sel.anchorNode) || !panelText.contains(sel.focusNode)) return;
  if (sel.isCollapsed) {
    ocrSel = null;
    renderOcrSelection();
    if (typeof CSS !== "undefined" && CSS.highlights) CSS.highlights.delete("ocr-sel");
    return;
  }
  const range = sel.getRangeAt(0);
  // 计算相对 panelText 文本节点的偏移。
  let a = range.startOffset;
  let b = range.endOffset;
  if (range.startContainer !== node) a = 0;
  if (range.endContainer !== node) b = node.textContent.length;
  ocrSel = { anchor: a, focus: b };
  renderOcrSelection();
  // 同步 CSS highlight（让 ::highlight 也标出来，和原生选区重合无妨）。
  if (typeof Highlight !== "undefined" && CSS.highlights) {
    CSS.highlights.set("ocr-sel", new Highlight(range.cloneRange()));
  }
}
function startLong() {
  if (longMode || !selection) return;
  if (typeof api.longStart !== "function") {
    showToast("当前版本不支持长截图");
    return;
  }
  // 先清掉工具、面板、译文、选中。
  commitTextEditor();
  activeTool = null;
  selectedIndex = -1;
  root.dataset.toolActive = "false";
  hidePanel();
  if (ocrLayout || ocrModel) exitOcrMode();
  clearTranslation();
  buildSubbar();
  render();

  const rect = {
    x: Math.round(selection.x),
    y: Math.round(selection.y),
    width: Math.round(selection.w),
    height: Math.round(selection.h),
  };
  api.longStart(rect);
}

if (typeof api.onLongResult === "function") {
  api.onLongResult((result) => {
    if (!result || !result.pixels) return;
    enterLongMode(result);
  });
}
if (typeof api.onLongCancel === "function") {
  api.onLongCancel(() => {
    // 恢复原样：什么都不变（覆盖层已由主进程恢复显示）。
  });
}

/* --------------------------- 录屏 --------------------------- */

const RECORD_AUDIO_KEY = "dockwisp.screenshot.recordAudio";
const RECORD_AUDIO_MODES = ["none", "system", "system+mic"];
const recordOptions = Array.from(recordPop.querySelectorAll(".rec-option"));

function loadRecordAudio() {
  try {
    const saved = localStorage.getItem(RECORD_AUDIO_KEY);
    if (RECORD_AUDIO_MODES.includes(saved)) return saved;
  } catch {
    /* localStorage 不可用时用默认值 */
  }
  return "none";
}

let recordAudio = loadRecordAudio();

function setRecordAudio(mode) {
  if (!RECORD_AUDIO_MODES.includes(mode)) return;
  recordAudio = mode;
  for (const btn of recordOptions) {
    const on = btn.dataset.audio === mode;
    btn.setAttribute("aria-checked", on ? "true" : "false");
    btn.tabIndex = on ? 0 : -1;
  }
  try {
    localStorage.setItem(RECORD_AUDIO_KEY, mode);
  } catch {
    /* 忽略 */
  }
}

function openRecordPop() {
  if (longMode || !selection || recordBtn.disabled) return;
  if (typeof api.recordStart !== "function") {
    showToast("当前版本不支持录屏");
    return;
  }
  // 弹层与画图二级栏共用工具栏下方的位置，先收起工具。
  commitTextEditor();
  if (activeTool) setTool(activeTool);
  setRecordAudio(recordAudio);
  recordPop.hidden = false;
  recordBtn.setAttribute("aria-expanded", "true");
  positionRecordPop();
  const current = recordOptions.find((b) => b.dataset.audio === recordAudio);
  (current || recordOptions[0]).focus({ preventScroll: true });
}

function closeRecordPop() {
  if (recordPop.hidden) return;
  recordPop.hidden = true;
  recordBtn.setAttribute("aria-expanded", "false");
}

function positionRecordPop() {
  if (recordPop.hidden) return;
  const tbTop = parseFloat(toolbar.dataset.top || "0");
  const tbH = parseFloat(toolbar.dataset.h || "40");
  const pw = recordPop.offsetWidth;
  const ph = recordPop.offsetHeight;
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const r = recordBtn.getBoundingClientRect();
  const cx = r.left + r.width / 2;

  // 水平居中于录屏按钮，放不下贴边；垂直优先工具栏下方。
  const left = clamp(cx - pw / 2, 8, vw - pw - 8);
  let top = tbTop + tbH + 8;
  let side = "below";
  if (top + ph > vh - 4) {
    top = tbTop - 8 - ph;
    side = "above";
  }
  recordPop.style.left = `${left}px`;
  recordPop.style.top = `${Math.max(4, top)}px`;
  recordPop.dataset.side = side;
  const arrowX = clamp(cx - left - 6, 10, pw - 22);
  recordArrow.style.left = `${arrowX}px`;
  recordPop.style.setProperty("--pop-origin", `${arrowX + 6}px ${side === "below" ? "0" : "100%"}`);
  recordPop.style.setProperty("--pop-shift", side === "below" ? "-4px" : "4px");
}

function startRecord() {
  if (longMode || !selection || typeof api.recordStart !== "function") return;
  closeRecordPop();
  api.recordStart({
    x: Math.round(selection.x),
    y: Math.round(selection.y),
    width: Math.round(selection.w),
    height: Math.round(selection.h),
    audio: recordAudio,
  });
}

recordBtn.addEventListener("pointerdown", (e) => e.stopPropagation());
recordBtn.addEventListener("click", () => {
  if (recState.recording) {
    stopRecordFromOverlay();
    return;
  }
  if (recordPop.hidden) openRecordPop();
  else closeRecordPop();
});
for (const btn of recordOptions) {
  btn.addEventListener("click", () => setRecordAudio(btn.dataset.audio));
  btn.addEventListener("dblclick", startRecord);
}
recordPop.addEventListener("keydown", (e) => {
  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    e.preventDefault();
    e.stopPropagation();
    const i = RECORD_AUDIO_MODES.indexOf(recordAudio);
    const step = e.key === "ArrowDown" ? 1 : -1;
    const next = RECORD_AUDIO_MODES[(i + step + RECORD_AUDIO_MODES.length) % RECORD_AUDIO_MODES.length];
    setRecordAudio(next);
    const btn = recordOptions.find((b) => b.dataset.audio === next);
    if (btn) btn.focus({ preventScroll: true });
  } else if (e.key === "Enter") {
    // 弹层内回车 = 开始录制，不触发“复制并关闭”。
    e.preventDefault();
    e.stopPropagation();
    startRecord();
  }
});
document.getElementById("recordStart").addEventListener("click", startRecord);
// 捕获阶段监听：工具栏等会拦截冒泡的 pointerdown。
document.addEventListener(
  "pointerdown",
  (e) => {
    if (recordPop.hidden) return;
    const t = e.target;
    if (t instanceof Node && (recordPop.contains(t) || recordBtn.contains(t))) return;
    closeRecordPop();
  },
  true,
);
/* 录屏进行中：顶部“结束录制”胶囊 + 工具栏按钮变为“结束录制”。 */
const recLive = document.getElementById("recLive");
const recLiveTime = document.getElementById("recLiveTime");
const recLiveStop = document.getElementById("recLiveStop");
const recordLabel = document.getElementById("recordLabel");
let recStateAt = 0;
let recTimer = null;

function formatRecTime(ms) {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const mm = String(Math.floor((total % 3600) / 60)).padStart(2, "0");
  const ss = String(total % 60).padStart(2, "0");
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

function renderRecTime() {
  const running = recState.active && !recState.paused;
  const ms = recState.elapsedMs + (running ? performance.now() - recStateAt : 0);
  recLiveTime.textContent = formatRecTime(ms);
}

function setRecState(state) {
  recState = {
    recording: !!(state && state.recording),
    active: !!(state && state.active),
    paused: !!(state && state.paused),
    elapsedMs: state && Number.isFinite(state.elapsedMs) ? state.elapsedMs : 0,
  };
  recStateAt = performance.now();
  root.dataset.recording = recState.recording ? "true" : "false";
  recLive.hidden = !recState.recording;
  recLive.classList.toggle("paused", recState.paused);
  recLive.querySelector(".rec-live-label").textContent = !recState.active
    ? "录屏处理中"
    : recState.paused
      ? "录屏已暂停"
      : "正在录屏";
  recLiveStop.disabled = !recState.active;
  recordLabel.textContent = recState.recording ? "结束录制" : "录屏";
  recordBtn.title = recState.recording ? "结束当前录制" : "录制选区";
  recordBtn.setAttribute("aria-haspopup", recState.recording ? "false" : "dialog");
  if (recState.recording) closeRecordPop();
  renderRecTime();
  if (recState.recording && !recTimer) {
    recTimer = setInterval(renderRecTime, 250);
  } else if (!recState.recording && recTimer) {
    clearInterval(recTimer);
    recTimer = null;
  }
  syncToolbar();
}

function stopRecordFromOverlay() {
  if (!recState.recording || typeof api.recordStop !== "function") return;
  recLiveStop.disabled = true;
  api.recordStop();
}

recLive.addEventListener("pointerdown", (e) => e.stopPropagation());
recLiveStop.addEventListener("click", stopRecordFromOverlay);
if (typeof api.onRecordState === "function") {
  api.onRecordState((state) => setRecState(state));
}

/* 进入长图编辑模式：长图作为新底图，contain 居中显示。 */
function enterLongMode(result) {
  const { pixels, width, height } = result;
  // 清空现有标注/译文/选区，用长图替换底图。
  annotations = [];
  history = [];
  selectedIndex = -1;
  activeTool = null;
  clearTranslation();
  if (ocrLayout || ocrModel) exitOcrMode();
  hidePanel();

  longMode = true;
  root.dataset.long = "true";
  root.dataset.toolActive = "false";

  natW = width;
  natH = height;
  for (const canvas of [shot, anno, trans]) {
    canvas.width = natW;
    canvas.height = natH;
  }
  try {
    const data = new Uint8ClampedArray(pixels.buffer, pixels.byteOffset, pixels.byteLength);
    sctx.putImageData(new ImageData(data, width, height), 0, 0);
  } catch (err) {
    showToast("长图加载失败：" + messageOf(err));
    return;
  }
  octx.clearRect(0, 0, natW, natH);
  tctx.clearRect(0, 0, natW, natH);
  baseImage = shot;
  mosaicCache = null;
  imageReady = true;

  // 选区固定为整张长图。
  selection = { x: 0, y: 0, w: natW, h: natH };
  selectionVersion += 1;
  annoDirty = true;
  updateView();
  // 长图模式选区框隐藏遮罩，但要显示工具栏。
  root.dataset.hasSelection = "true";
  buildSubbar();
  render();
}

/* --------------------------- 结果面板 --------------------------- */

let currentPanel = null;
let busy = false;

function dockPanel() {
  const narrow = window.innerWidth < 760;
  let overlapsRight = false;
  if (selection) {
    const selRightCss = vx(selection.x + selection.w);
    overlapsRight = selRightCss > window.innerWidth - 380;
  }
  panel.dataset.dock = narrow || overlapsRight ? "bottom" : "right";
}

function showPanelLoading(title, text) {
  dockPanel();
  panel.hidden = false;
  panelTitle.textContent = title;
  panelLoadingText.textContent = text;
  panelLoading.hidden = false;
  panelSourceWrap.hidden = true;
  panelText.hidden = true;
  panelTransWrap.hidden = true;
  panelFoot.hidden = true;
}

function showPanelError(msg) {
  panelLoading.hidden = true;
  panelSourceWrap.hidden = true;
  panelText.hidden = false;
  panelFoot.hidden = true;
  panelTransWrap.hidden = true;
  panelText.textContent = msg;
}

function showOcrPanel(text) {
  currentPanel = "ocr";
  dockPanel();
  panel.hidden = false;
  panelTitle.textContent = "提取文字";
  panelLoading.hidden = true;
  panelSourceWrap.hidden = true;
  panelTextLabel.textContent = "识别结果";
  panelText.hidden = false;
  panelText.textContent = text || "";
  panelTransWrap.hidden = true;
  panelTrans.textContent = "";
  panelTransText = null;
  panelFoot.hidden = false;
  // 只有有布局模型时才显示「翻译」按钮。
  document.getElementById("panelTranslate").hidden = !ocrModel;
}

function hidePanel() {
  panel.hidden = true;
  currentPanel = null;
}

// 获取面板原文里当前选中的纯文本（无选中返回空串）。
function panelSelectedText() {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return "";
  if (!panelText.contains(sel.anchorNode) || !panelText.contains(sel.focusNode)) return "";
  return sel.toString();
}

async function copyToClipboard(text) {
  if (api && typeof api.copyText === "function") {
    await api.copyText(text);
  } else if (navigator.clipboard && navigator.clipboard.writeText) {
    await navigator.clipboard.writeText(text);
  } else {
    throw new Error("clipboard unavailable");
  }
}

async function copyPanel() {
  // 有选中则只复制选中，否则复制全部。
  const sel = panelSelectedText();
  const text = sel || panelText.textContent || "";
  try {
    await copyToClipboard(text);
    showToast("已复制");
  } catch (err) {
    showToast("复制失败：" + messageOf(err));
  }
}

async function copyPanelTrans() {
  const text = panelTrans.textContent || "";
  if (!text) return;
  try {
    await copyToClipboard(text);
    showToast("已复制译文");
  } catch (err) {
    showToast("复制失败：" + messageOf(err));
  }
}

// 面板底部「翻译」：按段落合并规则翻译识别结果，显示在原文下方。
async function translatePanel() {
  if (busy || !ocrModel) return;
  if (typeof api.translateBatch !== "function") {
    showToast("当前版本不支持翻译");
    return;
  }
  const btn = document.getElementById("panelTranslate");
  const version = selectionVersion;
  // 用与原位翻译相同的段落合并（需要 ocrLayout.lines）。
  const paras = ocrLayout && ocrLayout.lines ? mergeLines(ocrLayout.lines) : [];
  if (paras.length === 0) return;
  busy = true;
  btn.disabled = true;
  panelTargetSelect.disabled = true;
  btn.textContent = "翻译中…";
  try {
    let res = null;
    let status = "ok";
    let attempts = 0;
    do {
      if (version !== selectionVersion) return;
      const reqTarget = transTargetLang;
      res = await api.translateBatch(paras.map((p) => p.text), reqTarget);
      if (version !== selectionVersion) return;
      if (reqTarget !== transTargetLang) {
        status = "retry";
        attempts++;
        continue;
      }
      status = "ok";
    } while (status === "retry" && attempts < 8);
    if (status === "retry") return;
    const translations = (res && res.translations) || [];
    const skipped = (res && res.skipped) || [];
    // 面板译文：已经是目标语言的段落原样列出，保持和原文一一对应。
    panelTransText = paras
      .map((p, i) => (skipped[i] ? p.text : translations[i] || p.text))
      .join("\n\n");
    panelTrans.textContent = panelTransText;
    panelTransWrap.hidden = false;
  } catch (err) {
    if (version !== selectionVersion) return;
    showToast("翻译失败：" + messageOf(err));
  } finally {
    busy = false;
    btn.disabled = false;
    panelTargetSelect.disabled = false;
    btn.textContent = "翻译";
  }
}

function messageOf(err) {
  if (!err) return "未知错误";
  return typeof err === "string" ? err : err.message || String(err);
}

/* --------------------------- 取色 / 二维码选区 --------------------------- */

function pixelAt(p) {
  const x = clamp(Math.floor(p.x), 0, natW - 1);
  const y = clamp(Math.floor(p.y), 0, natH - 1);
  try {
    return sctx.getImageData(x, y, 1, 1).data;
  } catch {
    return null;
  }
}

function hex2(v) {
  return v.toString(16).padStart(2, "0").toUpperCase();
}

function renderLoupe(ev) {
  const p = toImageCoords(ev);
  const cx = clamp(Math.floor(p.x), 0, natW - 1);
  const cy = clamp(Math.floor(p.y), 0, natH - 1);
  const half = (LOUPE_CELLS - 1) / 2;
  lctx.imageSmoothingEnabled = false;
  lctx.fillStyle = "#000";
  lctx.fillRect(0, 0, loupeCanvas.width, loupeCanvas.height);
  lctx.drawImage(
    shot,
    cx - half, cy - half, LOUPE_CELLS, LOUPE_CELLS,
    0, 0, loupeCanvas.width, loupeCanvas.height,
  );
  lctx.strokeStyle = "rgba(255,255,255,0.9)";
  lctx.lineWidth = 1.5;
  lctx.strokeRect(half * LOUPE_CELL + 0.5, half * LOUPE_CELL + 0.5, LOUPE_CELL - 1, LOUPE_CELL - 1);
  const c = pixelAt(p);
  if (c) loupeLabel.textContent = `#${hex2(c[0])}${hex2(c[1])}${hex2(c[2])}  ${c[0]},${c[1]},${c[2]}`;
  const size = loupeCanvas.width;
  let left = ev.clientX + 18;
  let top = ev.clientY + 18;
  if (left + size + 8 > viewW) left = ev.clientX - size - 18;
  if (top + size + 34 > viewH) top = ev.clientY - size - 44;
  loupe.style.transform = `translate(${left}px, ${top}px)`;
  loupe.hidden = false;
}

function sendQrRegion() {
  const s = selection;
  const x = Math.round(s.x);
  const y = Math.round(s.y);
  const w = Math.max(1, Math.round(s.w));
  const h = Math.max(1, Math.round(s.h));
  let data;
  try {
    data = sctx.getImageData(x, y, w, h).data;
  } catch {
    api.close();
    return;
  }
  api.pickResult({
    kind: "qr",
    pixels: new Uint8Array(data.buffer, data.byteOffset, data.byteLength),
    width: w,
    height: h,
  });
}

/* --------------------------- Toast --------------------------- */

let toastTimer = null;
function showToast(msg) {
  toast.hidden = false;
  toast.textContent = msg;
  requestAnimationFrame(() => toast.classList.add("show"));
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toast.classList.remove("show");
    setTimeout(() => {
      toast.hidden = true;
    }, 200);
  }, 1600);
}

/* --------------------------- 键盘 --------------------------- */

window.addEventListener("keydown", async (e) => {
  const inField =
    e.target === textEditor || (e.target instanceof Element && e.target.matches(".lang-select"));

  if (e.key === "Escape") {
    if (!recordPop.hidden) {
      e.preventDefault();
      closeRecordPop();
      recordBtn.focus({ preventScroll: true });
      return;
    }
    if (!textEditor.hidden) {
      e.preventDefault();
      cancelTextEditor();
      return;
    }
    if (selectedIndex >= 0) {
      e.preventDefault();
      selectedIndex = -1;
      annoDirty = true;
      render();
      return;
    }
    // 提取文字：先清文字选择，再退出提取模式，再关闭。
    if (ocrModel && ocrSel) {
      e.preventDefault();
      ocrSel = null;
      renderOcrSelection();
      if (typeof CSS !== "undefined" && CSS.highlights) CSS.highlights.delete("ocr-sel");
      const s = window.getSelection();
      if (s && panelText.contains(s.anchorNode)) s.removeAllRanges();
      return;
    }
    if (ocrModel) {
      e.preventDefault();
      exitOcrMode();
      return;
    }
    e.preventDefault();
    if (!panel.hidden) {
      hidePanel();
      return;
    }
    api.close();
    return;
  }

  if (inField) return;
  if (pickMode) return;

  if ((e.key === "Delete" || e.key === "Backspace") && selectedIndex >= 0) {
    e.preventDefault();
    deleteSelectedAnno();
    return;
  }

  if (e.key === "Enter") {
    e.preventDefault();
    if (!imageReady) return;
    if (!selection && !longMode) {
      selection = { x: 0, y: 0, w: natW, h: natH };
      render();
    }
    const copied = await doCopy();
    if (copied) api.close();
    return;
  }

  if ((e.ctrlKey || e.metaKey) && (e.key === "z" || e.key === "Z")) {
    e.preventDefault();
    undo();
    return;
  }
  if ((e.ctrlKey || e.metaKey) && (e.key === "c" || e.key === "C")) {
    e.preventDefault();
    // 提取文字模式：有选中文字就复制文字。
    if (ocrModel) {
      const t = panelSelectedText() || ocrSelectedText();
      if (t) {
        try {
          await copyToClipboard(t);
          showToast("已复制");
        } catch (err) {
          showToast("复制失败：" + messageOf(err));
        }
        return;
      }
    }
    if (selection) doCopy();
    return;
  }
  if ((e.ctrlKey || e.metaKey) && (e.key === "s" || e.key === "S")) {
    e.preventDefault();
    if (selection) doSave();
    return;
  }

  if ((!selection && !longMode) || e.ctrlKey || e.metaKey || e.altKey) return;
  const map = { r: "rect", e: "ellipse", a: "arrow", p: "pen", m: "mosaic", t: "text" };
  const t = map[e.key.toLowerCase()];
  if (t) {
    e.preventDefault();
    setTool(t);
  }
});

function deleteSelectedAnno() {
  if (selectedIndex < 0 || selectedIndex >= annotations.length) return;
  pushHistory();
  annotations.splice(selectedIndex, 1);
  selectedIndex = -1;
  annoDirty = true;
  render();
}

function cancelTextEditor() {
  textEditor.hidden = true;
  textEditor.value = "";
  textEditor.dataset.editing = "";
}

/* --------------------------- 窗口尺寸变化 --------------------------- */

window.addEventListener("resize", () => {
  updateView();
  if (imageReady) {
    annoDirty = true;
    render();
  }
});

syncToolbar();
