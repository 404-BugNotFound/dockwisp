const THEME_VALUES = ["system", "light", "dark"];
const THEME_CACHE_KEY = "dockwisp.theme";
const TRANSPARENCY_CACHE_KEY = "dockwisp.panelTransparency";
const DEFAULT_PANEL_TRANSPARENCY = 12;

function normalizePanelTransparency(value) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return DEFAULT_PANEL_TRANSPARENCY;
  return Math.min(40, Math.max(0, Math.round(numeric)));
}

function readCachedPanelTransparency() {
  try {
    return normalizePanelTransparency(window.localStorage.getItem(TRANSPARENCY_CACHE_KEY));
  } catch {
    return DEFAULT_PANEL_TRANSPARENCY;
  }
}

function applyPanelTransparency(value) {
  const percent = normalizePanelTransparency(value);
  document.documentElement.style.setProperty("--panel-alpha", String((100 - percent) / 100));
  const slider = document.querySelector("#panel-transparency");
  if (slider && Number(slider.value) !== percent) slider.value = String(percent);
  const label = document.querySelector("#panel-transparency-value");
  if (label) label.textContent = `${percent}%`;
  try {
    window.localStorage.setItem(TRANSPARENCY_CACHE_KEY, String(percent));
  } catch {
    // Ignore storage failures.
  }
}

function normalizeTheme(value) {
  return THEME_VALUES.includes(value) ? value : "system";
}

function readCachedTheme() {
  try {
    return normalizeTheme(window.localStorage.getItem(THEME_CACHE_KEY));
  } catch {
    return "system";
  }
}

function applyTheme(theme) {
  const next = normalizeTheme(theme);
  // Explicitly set data-theme even for "system" so the CSS system branch applies.
  document.documentElement.dataset.theme = next;
  const choices = document.querySelector("#theme-choices");
  if (choices) {
    const buttons = choices.querySelectorAll("[data-theme-choice]");
    buttons.forEach((button) => {
      const active = button.dataset.themeChoice === next;
      button.setAttribute("aria-pressed", active ? "true" : "false");
      button.classList.toggle("is-active", active);
    });
  }
  try {
    window.localStorage.setItem(THEME_CACHE_KEY, next);
  } catch {
    // Ignore storage failures (private mode / disabled storage).
  }
}

// Apply the cached theme/transparency before any DOM query to minimize flicker.
// The main process loads the page with ?opaque=1 for Remote Desktop sessions,
// where the window is opaque and transparent rounded corners cannot show.
try {
  if (new URLSearchParams(window.location.search).get("opaque") === "1") {
    document.documentElement.classList.add("opaque-window");
  }
} catch {
  // Ignore malformed URLs; the transparent styling stays.
}
applyTheme(readCachedTheme());
applyPanelTransparency(readCachedPanelTransparency());

const api = window.dockwisp;
const launcher = document.querySelector("#launcher");
const settingsPanel = document.querySelector("#settings");
const searchBar = document.querySelector("#search-bar");
const query = document.querySelector("#query");
const results = document.querySelector("#results");
const home = document.querySelector("#home");
const toast = document.querySelector("#toast");
const contextMenu = document.querySelector("#context-menu");
const contentDropZone = document.querySelector("#content-drop-zone");
const fileTags = document.querySelector("#file-tags");
const customItemsList = document.querySelector("#custom-items-list");
const customItemsEmpty = document.querySelector("#custom-items-empty");
const customItemCount = document.querySelector("#custom-item-count");

const FILE_PREFIXES = ["文件 ", "file "];
const FILE_MODE_RE = /^(?:文件|file)\s+/i;
const MAX_VISIBLE_ROWS = 8;
const RENDER_CHUNK_ROWS = 8;
const ROW_HEIGHT = 64; // one result row incl. margin
const BAR_HEIGHT = 64;
const LIST_PADDING = 20; // results top+bottom padding (8px top + 12px bottom)
const SETTINGS_WIDTH = 1000;
const SETTINGS_HEIGHT = 660;

let matches = [];
let homeMatches = [];
let selected = 0;
let searchToken = 0;
let lastResizeHeight = 0;
let menuExpanded = false;
const MAX_WINDOW_HEIGHT = 700; // matches the clamp in the launcher:resize handler
let contextTarget = null;
let toastTimer = null;
let hasSearched = false;
let filePollTimer = null;
let fileNextOffset = 0;
let fileHasMore = false;
let fileTotal = 0;
let fileLoadingMore = false;
let fileQuery = "";
let pointerX = -1;
let pointerY = -1;
let hoverOriginX = -1;
let hoverOriginY = -1;
let hoverArmed = false;
let windowDragEnabled = true;
let windowDrag = null;
let suppressNextClick = false;
// File-tag mode: paths shown as chips in the search bar (pasted/dropped files).
// While non-empty, searches run in files mode and the typed query filters the
// result list locally.
let fileTagPaths = [];
// Tracks in-flight "转换为 X" rows by match id so their row shows a spinner.
const convertingIds = new Set();
let plainTextPasteContext = null;
let pendingPasteInput = false;
let resultRenderToken = 0;
let latestInputTiming = null;

function reportSearchDiagnostic(stage, values) {
  if (!api || typeof api.searchDiagnostic !== "function") return;
  api.searchDiagnostic({ stage, ...values });
}

// Chromium reports renderer long tasks directly. The event-loop probe covers
// older builds and gaps where PerformanceObserver is unavailable. Neither path
// records the query or clipboard contents.
try {
  const observer = new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) {
      reportSearchDiagnostic("longtask", { durationMs: entry.duration });
    }
  });
  observer.observe({ entryTypes: ["longtask"] });
} catch {
  // Long-task observation is best-effort.
}
// A hidden launcher has its timers throttled (about 1 s, then once a minute)
// and requestAnimationFrame paused, which looks like a stall but is not one.
// Every visibility change bumps this counter, so no measurement may span a
// hidden period. Keep the two helpers below in sync with core/search-performance.ts.
const RENDERER_PROBE_INTERVAL_MS = 250;
const RENDERER_STALL_MIN_MS = 200;
let launcherVisibility = 0;

function sampleRendererProbe(probe, now, visibility, hidden) {
  const next = { at: now, visibility, hidden };
  if (hidden || probe.hidden || probe.visibility !== visibility) return { probe: next, stallMs: null };
  const delay = now - probe.at - RENDERER_PROBE_INTERVAL_MS;
  return { probe: next, stallMs: delay > RENDERER_STALL_MIN_MS ? delay : null };
}

function shouldReportSearchTiming(timing, startVisibility, endVisibility, hidden) {
  if (hidden || startVisibility !== endVisibility) return false;
  return timing.ipcMs > 50 || timing.renderMs > 16 || timing.paintMs > 32 || timing.inputToPaintMs > 50;
}

const launcherHidden = () => document.visibilityState === "hidden";
let rendererProbe = { at: performance.now(), visibility: launcherVisibility, hidden: launcherHidden() };
document.addEventListener("visibilitychange", () => {
  launcherVisibility += 1;
  rendererProbe = { at: performance.now(), visibility: launcherVisibility, hidden: launcherHidden() };
});
setInterval(() => {
  const sample = sampleRendererProbe(
    rendererProbe,
    performance.now(),
    launcherVisibility,
    launcherHidden(),
  );
  rendererProbe = sample.probe;
  if (sample.stallMs !== null) reportSearchDiagnostic("renderer-stall", { durationMs: sample.stallMs });
}, RENDERER_PROBE_INTERVAL_MS);

function contextualPlainTextRow() {
  if (!plainTextPasteContext) return null;
  return {
    id: "context:plain-text-copy",
    kind: "builtin",
    action: "plain-text-copy",
    title: "复制为纯文本到剪贴板",
    subtitle: "来自刚才粘贴的富文本",
    score: 10_000,
  };
}

function clearPlainTextPasteContext() {
  plainTextPasteContext = null;
  pendingPasteInput = false;
}

function withPlainTextPasteCandidate(list) {
  const row = contextualPlainTextRow();
  return row ? [row, ...list.filter((match) => match.id !== row.id)] : list;
}

const WINDOW_DRAG_THRESHOLD = 4;
const WINDOW_DRAG_EDGE = 10;
const WINDOW_DRAG_SIDE = 48;

function isEdgeDragZone(event) {
  const rect = searchBar.getBoundingClientRect();
  const x = event.clientX - rect.left;
  const y = event.clientY - rect.top;
  return (
    y < WINDOW_DRAG_EDGE ||
    y > rect.height - WINDOW_DRAG_EDGE ||
    x < WINDOW_DRAG_SIDE ||
    x > rect.width - WINDOW_DRAG_SIDE
  );
}

function isWindowDragZone(event) {
  // The trailing settings icon supports both click and drag.
  if (event.target.closest("#open-settings")) return true;
  return isEdgeDragZone(event);
}

function clearDragCursor() {
  searchBar.classList.remove("drag-zone");
  query.classList.remove("drag-zone");
}

function updateDragCursor(event) {
  if (!windowDragEnabled) {
    clearDragCursor();
    return;
  }
  const overBrand = event.target.closest("#open-settings");
  const edge = !overBrand && isEdgeDragZone(event);
  searchBar.classList.toggle("drag-zone", edge);
  query.classList.toggle("drag-zone", edge);
}

// Suppress the click that follows a drag (important for the settings icon).
searchBar.addEventListener(
  "click",
  (event) => {
    if (!suppressNextClick) return;
    suppressNextClick = false;
    event.preventDefault();
    event.stopPropagation();
  },
  true,
);
searchBar.addEventListener("pointermove", updateDragCursor);
searchBar.addEventListener("pointerleave", clearDragCursor);

function applyWindowDragSetting(enabled) {
  windowDragEnabled = enabled !== false;
  document.body.classList.toggle("window-drag-disabled", !windowDragEnabled);
  if (!windowDragEnabled) clearDragCursor();
  const choices = document.querySelector("#window-drag-choices");
  if (!choices) return;
  for (const button of choices.querySelectorAll("[data-drag-choice]")) {
    const active =
      (button.dataset.dragChoice === "enabled") === windowDragEnabled;
    button.setAttribute("aria-pressed", active ? "true" : "false");
    button.classList.toggle("is-active", active);
  }
}

function finishWindowDrag(event) {
  if (!windowDrag) return;
  const { pointerId, active } = windowDrag;
  windowDrag = null;
  document.body.classList.remove("window-dragging");
  try {
    searchBar.releasePointerCapture(pointerId);
  } catch {
    // The pointer may already be released.
  }
  if (active && api && typeof api.dragEnd === "function") api.dragEnd();
  if (active) {
    suppressNextClick = true;
    setTimeout(() => {
      suppressNextClick = false;
    }, 250);
  }
}

// Hold anywhere on the search bar (except the settings icon) to move the
// window. A small threshold keeps normal clicks/caret placement working.
searchBar.addEventListener("pointerdown", (event) => {
  if (!windowDragEnabled || event.button !== 0 || windowDrag) return;
  if (!isWindowDragZone(event)) return;
  windowDrag = {
    pointerId: event.pointerId,
    startX: event.screenX,
    startY: event.screenY,
    active: false,
  };
});

searchBar.addEventListener("pointermove", (event) => {
  if (!windowDrag || event.pointerId !== windowDrag.pointerId) return;
  const dx = event.screenX - windowDrag.startX;
  const dy = event.screenY - windowDrag.startY;
  if (!windowDrag.active) {
    if (Math.hypot(dx, dy) < WINDOW_DRAG_THRESHOLD) return;
    windowDrag.active = true;
    document.body.classList.add("window-dragging");
    try {
      searchBar.setPointerCapture(windowDrag.pointerId);
    } catch {
      // Capture is best-effort; the window follows the cursor either way.
    }
    if (api && typeof api.dragStart === "function") {
      api.dragStart(windowDrag.startX, windowDrag.startY);
    }
  }
  event.preventDefault();
  if (api && typeof api.dragMove === "function") {
    api.dragMove(event.screenX, event.screenY);
  }
});

searchBar.addEventListener("pointerup", finishWindowDrag);
searchBar.addEventListener("pointercancel", finishWindowDrag);
searchBar.addEventListener("lostpointercapture", finishWindowDrag);
window.addEventListener("blur", () => finishWindowDrag(null));

function clearFilePoll() {
  if (filePollTimer) {
    clearTimeout(filePollTimer);
    filePollTimer = null;
  }
}

function resetFilePagination() {
  fileNextOffset = 0;
  fileHasMore = false;
  fileTotal = 0;
  fileLoadingMore = false;
  fileQuery = "";
  results.setAttribute("aria-label", "搜索结果");
}

function unpackSearchResponse(response) {
  if (Array.isArray(response)) return { list: response, page: null };
  if (!response || typeof response !== "object") return { list: [], page: null };
  return {
    list: Array.isArray(response.matches) ? response.matches : [],
    page:
      response.filePage && typeof response.filePage === "object"
        ? response.filePage
        : null,
  };
}

function applyFilePage(page, pendingQuery, requestedOffset = 0) {
  if (!page) {
    resetFilePagination();
    return;
  }
  const nextOffset = Number.isSafeInteger(page.nextOffset)
    ? Math.max(0, page.nextOffset)
    : requestedOffset;
  fileNextOffset = nextOffset;
  fileHasMore = page.hasMore === true && nextOffset > requestedOffset;
  fileTotal = Number.isSafeInteger(page.total) ? Math.max(0, page.total) : 0;
  fileQuery = pendingQuery;
  results.setAttribute(
    "aria-label",
    fileTotal > 0 ? `搜索结果，已加载 ${Math.min(nextOffset, fileTotal)} / ${fileTotal}` : "搜索结果",
  );
}

function isFileModeInput(resolved) {
  return (
    !!resolved &&
    resolved.type === "text" &&
    typeof resolved.data === "string" &&
    FILE_MODE_RE.test(resolved.data)
  );
}

// A status row (loading spinner / indexing / info message) is non-interactive:
// Enter and click must not execute anything.
function isStatusRow(match) {
  return (
    !!match &&
    (match.loading === true ||
      match.action === "file-indexing" ||
      match.action === "info")
  );
}

function isSpinnerRow(match) {
  return !!match && (match.loading === true || match.action === "file-indexing");
}

document.addEventListener("mousemove", (event) => {
  // Use screen coordinates: moving the window (offscreen reveal, resize) changes
  // clientX/clientY under a stationary pointer, but not screenX/screenY.
  pointerX = event.screenX;
  pointerY = event.screenY;
});

function iconFor(match) {
  if (isSpinnerRow(match)) {
    const spinner = document.createElement("span");
    spinner.className = "fallback-icon spinner";
    return spinner;
  }
  if (match.iconUrl) {
    const image = document.createElement("img");
    image.src = match.iconUrl;
    image.alt = "";
    image.draggable = false;
    return image;
  }
  const fallback = document.createElement("span");
  fallback.className = "fallback-icon";
  if (match.kind === "file") {
    fallback.classList.add("file-fallback");
    return fallback;
  }
  fallback.textContent = match.kind === "app" ? "A" : match.kind === "plugin" ? "P" : "•";
  return fallback;
}

const iconUrlUpdates = new Map();
const MAX_PENDING_ICON_UPDATES = 2000;

function mergeIconUpdatesInto(list) {
  let changed = false;
  if (iconUrlUpdates.size === 0) return false;
  for (const match of list) {
    if (match.iconUrl) continue;
    const url = iconUrlUpdates.get(match.id);
    if (url) {
      match.iconUrl = url;
      changed = true;
    }
  }
  return changed;
}

function refreshRenderedResultIcons() {
  for (const row of results.children) {
    const index = Number(row.dataset.index);
    const match = matches[index];
    if (!match || !match.iconUrl) continue;
    const current = row.firstElementChild;
    if (current && current.tagName === "IMG" && current.getAttribute("src") === match.iconUrl) {
      continue;
    }
    const icon = iconFor(match);
    if (current) current.replaceWith(icon);
    else row.prepend(icon);
  }
}

function refreshRenderedHomeIcons() {
  for (const item of home.children) {
    const match = homeMatches.find((entry) => entry.id === item.dataset.matchId);
    if (!match || !match.iconUrl) continue;
    const current = item.firstElementChild;
    if (current && current.tagName === "IMG" && current.getAttribute("src") === match.iconUrl) {
      continue;
    }
    const icon = iconFor(match);
    if (current) current.replaceWith(icon);
    else item.prepend(icon);
  }
}

function applyIconUpdates(updates) {
  if (updates && typeof updates === "object") {
    for (const [id, url] of Object.entries(updates)) {
      if (typeof url !== "string" || !url.startsWith("data:image/")) continue;
      iconUrlUpdates.delete(id);
      iconUrlUpdates.set(id, url);
      if (iconUrlUpdates.size > MAX_PENDING_ICON_UPDATES) {
        const oldest = iconUrlUpdates.keys().next().value;
        if (oldest !== undefined) iconUrlUpdates.delete(oldest);
      }
    }
  }
  const matchesChanged = mergeIconUpdatesInto(matches);
  const homeChanged = mergeIconUpdatesInto(homeMatches);
  if (matchesChanged && results.children.length > 0) refreshRenderedResultIcons();
  if (homeChanged && !home.hidden && home.children.length > 0) refreshRenderedHomeIcons();
}

function desiredHeight() {
  if (!settingsPanel.hidden) return SETTINGS_HEIGHT;
  // Home grid visible
  if (!home.hidden) {
    const rect = home.getBoundingClientRect();
    const contentHeight = home.scrollHeight;
    const maxHome = ROW_HEIGHT * MAX_VISIBLE_ROWS;
    return Math.round(BAR_HEIGHT + Math.min(contentHeight, maxHome) + 2);
  }
  // Results visible
  if (!results.hidden && matches.length > 0) {
    const rows = Math.min(matches.length, MAX_VISIBLE_ROWS);
    return Math.round(BAR_HEIGHT + rows * ROW_HEIGHT + LIST_PADDING);
  }
  // Compact: just the search bar
  return BAR_HEIGHT;
}

function applyResize() {
  // While the context menu holds the window taller, defer; closing it resizes.
  if (menuExpanded) return;
  const height = desiredHeight();
  if (height === lastResizeHeight) return;
  lastResizeHeight = height;
  api.resize(height, settingsPanel.hidden ? undefined : SETTINGS_WIDTH);
}

function prepareResultRender() {
  // A fresh result set must start with the first (most relevant) row selected.
  // Layout changes under a stationary pointer can emit a mousemove with the
  // same coordinates; only arm hover selection after the pointer really moves.
  hoverOriginX = pointerX;
  hoverOriginY = pointerY;
  hoverArmed = false;
}

function appendRenderedResults(startIndex, endIndex = matches.length) {
  for (let index = startIndex; index < Math.min(endIndex, matches.length); index += 1) {
    const match = matches[index];
    const item = document.createElement("li");
    const statusRow = isStatusRow(match);
    item.className = `result${index === selected ? " selected" : ""}${statusRow ? " status" : ""}`;
    item.dataset.index = String(index);
    item.append(iconFor(match));
    const text = document.createElement("div");
    const title = document.createElement("div");
    title.className = "title";
    title.textContent = match.title;
    const subtitle = document.createElement("div");
    subtitle.className = "subtitle";
    subtitle.textContent = match.subtitle || "";
    text.append(title, subtitle);
    item.append(text);
    if (statusRow) {
      // Non-interactive: no hover-select, no click, no context menu.
      results.append(item);
      continue;
    }
    item.addEventListener("mousemove", (event) => {
      if (pointerX < 0) {
        // First pointer event after the window is shown: treat it as the
        // baseline so a window appearing under a stationary cursor cannot
        // steal the default selection.
        pointerX = event.screenX;
        pointerY = event.screenY;
        hoverOriginX = pointerX;
        hoverOriginY = pointerY;
        return;
      }
      if (!hoverArmed) {
        if (
          Math.abs(event.screenX - hoverOriginX) < 2 &&
          Math.abs(event.screenY - hoverOriginY) < 2
        ) {
          return;
        }
        hoverArmed = true;
      }
      if (selected !== index) {
        selected = index;
        syncSelection();
      }
    });
    item.addEventListener("click", () => activate(index));
    item.addEventListener("contextmenu", (event) => {
      event.preventDefault();
      openContextMenu(match, event.clientX, event.clientY);
    });
    results.append(item);
  }
}

function renderResults() {
  const token = ++resultRenderToken;
  prepareResultRender();
  results.replaceChildren();
  results.scrollTop = 0;
  // Only create the visible rows before the first paint. Off-screen rows are
  // appended in small frame-sized chunks, and a newer search cancels the work.
  appendRenderedResults(0, MAX_VISIBLE_ROWS);
  const appendChunk = () => {
    if (token !== resultRenderToken || results.children.length >= matches.length) return;
    const rendered = results.children.length;
    const end = Math.min(rendered + RENDER_CHUNK_ROWS, matches.length);
    appendRenderedResults(rendered, end);
    requestAnimationFrame(appendChunk);
  };
  if (results.children.length < matches.length) requestAnimationFrame(appendChunk);
}

function syncSelection() {
  // Keyboard navigation can reach a row before its deferred render frame.
  if (selected >= results.children.length) {
    appendRenderedResults(results.children.length, selected + 1);
  }
  const children = results.children;
  for (let i = 0; i < children.length; i += 1) {
    children[i].classList.toggle("selected", i === selected);
  }
}

function renderHome() {
  home.replaceChildren();
  homeMatches.forEach((match) => {
    const item = document.createElement("div");
    item.className = "home-item";
    item.dataset.matchId = match.id;
    item.append(iconFor(match));
    const label = document.createElement("span");
    label.className = "home-label";
    label.textContent = match.title;
    item.append(label);
    item.addEventListener("click", () => void executeMatch(match));
    item.addEventListener("contextmenu", (event) => {
      event.preventDefault();
      openContextMenu(match, event.clientX, event.clientY);
    });
    home.append(item);
  });
}

function showEmptyHome() {
  results.hidden = true;
  if (homeMatches.length > 0) {
    renderHome();
    home.hidden = false;
  } else {
    home.hidden = true;
  }
  applyResize();
}

function showResults() {
  home.hidden = true;
  results.hidden = matches.length === 0;
  renderResults();
  applyResize();
}

// In file-tag mode the typed text narrows the returned rows locally (e.g.
// "pdf" keeps only 转换为 PDF). Status rows and the "更多选项" entry are kept.
function applyFileTagFilter(list) {
  if (fileTagPaths.length === 0) return list;
  const needle = query.value.trim().toLowerCase();
  if (!needle) return list;
  return list.filter((match) => {
    if (isStatusRow(match)) return true;
    if (match.action === "convert") return true; // keep the "更多选项" entry
    if (match.action === "lan-transfer") return true;
    if (match.action === "video-editor") return true;
    const haystack = `${match.title || ""} ${match.subtitle || ""}`.toLowerCase();
    return haystack.includes(needle);
  });
}

async function runSearch(input, quiet = false) {
  // File-tag mode: always search the tagged files; the typed text filters the
  // returned rows locally (e.g. "pdf" keeps only 转换为 PDF).
  // returned rows locally (e.g. "pdf" keeps only 转换为 PDF).
  const tagMode = !input && fileTagPaths.length > 0;
  const resolved = input || (tagMode
    ? { type: "files", data: fileTagPaths.slice() }
    : { type: "text", data: query.value });
  const token = ++searchToken;
  const searchVisibility = launcherVisibility;
  if (latestInputTiming) latestInputTiming.token = token;
  // A fresh result set replaces the rows; any armed "end process" state is gone.
  resetArmedPortRow();
  const fileMode = isFileModeInput(resolved);
  // Any new search invalidates a pending indexing re-poll.
  clearFilePoll();
  resetFilePagination();

  if (fileMode && !quiet) {
    // Show an immediate loading row so pressing Enter visibly expands the panel
    // before the (possibly slow) Everything query resolves.
    matches = [
      {
        kind: "builtin",
        action: "file-indexing",
        title: "正在搜索文件…",
        subtitle: "Everything 全盘索引",
        loading: true,
        score: 9999,
      },
    ];
    selected = 0;
    showResults();
  }

  const ipcStarted = performance.now();
  try {
    const next = await api.search(resolved);
    const ipcMs = performance.now() - ipcStarted;
    if (token !== searchToken) return;
    hasSearched = true;
    const { list, page } = unpackSearchResponse(next);
    const isEmptyText =
      resolved.type === "text" && (!resolved.data || resolved.data.length === 0);

    if (isEmptyText) {
      // Actions for something just copied come first as normal rows, with the
      // pinned items listed under them; otherwise the pinned grid is shown.
      const candidates = list.filter((match) => match.action === "clipboard-candidate");
      homeMatches = list.filter((match) => match.action !== "clipboard-candidate");
      mergeIconUpdatesInto(homeMatches);
      if (candidates.length > 0) {
        matches = [...candidates, ...homeMatches];
        mergeIconUpdatesInto(matches);
        selected = 0;
        showResults();
        return;
      }
      matches = [];
      selected = 0;
      showEmptyHome();
      return;
    }

    if (fileMode) {
      applyFilePage(page, resolved.data, 0);
      const indexing = list.find((match) => match.action === "file-indexing");
      if (indexing) {
        matches = [{ ...indexing, loading: true }];
        selected = 0;
        showResults();
        // Poll again shortly, but only while the same query is still showing.
        const pending = resolved.data;
        filePollTimer = setTimeout(() => {
          filePollTimer = null;
          if (
            launcher.hidden ||
            !settingsPanel.hidden ||
            query.value !== pending
          ) {
            return;
          }
          runSearch({ type: "text", data: query.value }, true);
        }, 1000);
        return;
      }
      if (list.length === 0) {
        matches = [
          {
            kind: "builtin",
            action: "info",
            title: "没有找到文件",
            subtitle: "Everything 全盘搜索 · 换个关键词试试",
          },
        ];
        selected = 0;
        showResults();
        return;
      }
    }

    matches = applyFileTagFilter(withPlainTextPasteCandidate(list));
    mergeIconUpdatesInto(matches);
    selected = 0;
    const renderStarted = performance.now();
    showResults();
    const renderMs = performance.now() - renderStarted;
    requestAnimationFrame(() => {
      const paintMs = performance.now() - renderStarted;
      const inputToPaintMs = latestInputTiming && latestInputTiming.token === token
        ? performance.now() - latestInputTiming.at
        : 0;
      const timing = { inputToPaintMs, ipcMs, renderMs, paintMs };
      if (shouldReportSearchTiming(
        timing,
        searchVisibility,
        launcherVisibility,
        document.visibilityState === "hidden",
      )) reportSearchDiagnostic("search", {
        ...timing,
        results: matches.length,
      });
      if (latestInputTiming && latestInputTiming.token === token) latestInputTiming = null;
    });
  } catch (error) {
    if (token !== searchToken) return;
    const message = error.message || String(error);
    if (fileMode) {
      matches = [
        {
          kind: "builtin",
          action: "info",
          title: "文件搜索失败",
          subtitle: message,
        },
      ];
      selected = 0;
      showResults();
    } else {
      showToast(message);
    }
  }
}

function isNearFileListEnd() {
  return results.scrollHeight - results.scrollTop - results.clientHeight <= ROW_HEIGHT * 2;
}

async function loadMoreFiles() {
  if (
    fileLoadingMore ||
    !fileHasMore ||
    !fileQuery ||
    query.value !== fileQuery ||
    launcher.hidden ||
    !settingsPanel.hidden
  ) {
    return;
  }

  const pendingQuery = fileQuery;
  const requestedOffset = fileNextOffset;
  const token = searchToken;
  fileLoadingMore = true;
  try {
    const response = await api.search({
      type: "text",
      data: pendingQuery,
      fileOffset: requestedOffset,
    });
    if (
      token !== searchToken ||
      query.value !== pendingQuery ||
      launcher.hidden ||
      !settingsPanel.hidden
    ) {
      return;
    }

    const { list, page } = unpackSearchResponse(response);
    const existing = new Set(matches.map((match) => match.id));
    const additions = list.filter(
      (match) => !isStatusRow(match) && match.id && !existing.has(match.id),
    );
    const startIndex = matches.length;
    for (const match of additions) {
      existing.add(match.id);
      matches.push(match);
    }
    applyFilePage(page, pendingQuery, requestedOffset);
    if (additions.length > 0) {
      // If the first page is still being appended frame by frame, inserting
      // page two now would put it ahead of the unfinished rows. The active
      // render loop reads the expanded matches array and will reach page two.
      // When page one is already complete, no loop may remain, so append now.
      if (results.children.length >= startIndex) appendRenderedResults(startIndex);
      applyResize();
    }
  } catch (error) {
    if (token === searchToken) showToast(error.message || String(error));
  } finally {
    if (token === searchToken) fileLoadingMore = false;
  }
}

results.addEventListener("scroll", () => {
  if (isNearFileListEnd()) void loadMoreFiles();
});

function activate(index) {
  selected = index;
  const match = matches[selected];
  if (!match) return;
  // Status rows (loading / indexing / info) are not actionable.
  if (isStatusRow(match)) return;
  // Builtin file-search switch
  if (match.kind === "builtin" && match.action === "file-search") {
    clearPlainTextPasteContext();
    query.value = FILE_PREFIXES[0] + (match.payload ?? "");
    closeContextMenu();
    runSearch();
    query.focus();
    return;
  }
  // Builtin window-search switch
  if (match.kind === "builtin" && match.action === "window-search") {
    clearPlainTextPasteContext();
    query.value = "窗口 " + (match.payload ?? "");
    closeContextMenu();
    runSearch();
    query.focus();
    return;
  }
  // Builtin topmost-search switch
  if (match.kind === "builtin" && match.action === "topmost-search") {
    clearPlainTextPasteContext();
    query.value = "置顶 " + (match.payload ?? "");
    closeContextMenu();
    runSearch();
    query.focus();
    return;
  }
  // Builtin clipboard-history switch
  if (match.kind === "builtin" && match.action === "clipboard-history") {
    clearPlainTextPasteContext();
    query.value = "剪贴板 ";
    closeContextMenu();
    runSearch();
    query.focus();
    return;
  }
  // Builtin port-search switch
  if (match.kind === "builtin" && match.action === "port-search") {
    clearPlainTextPasteContext();
    query.value = "端口 ";
    closeContextMenu();
    runSearch();
    query.focus();
    return;
  }
  // Builtin ip-search switch
  if (match.kind === "builtin" && match.action === "ip-search") {
    clearPlainTextPasteContext();
    query.value = "ip";
    closeContextMenu();
    runSearch();
    query.focus();
    return;
  }
  // Ending a process takes two Enters on the same row; main keeps the armed
  // state so typing or a refresh cannot leave a kill half-confirmed.
  if (match.kind === "builtin" && match.action === "port-kill") {
    void runPortKill(match);
    return;
  }
  // Toggle always-on-top for a window row; the launcher stays open.
  if (match.kind === "builtin" && match.action === "toggle-topmost") {
    void runToggleTopmost(match);
    return;
  }
  // Public IP lookup: network request on request only, result copied + toast.
  if (match.kind === "builtin" && match.action === "ip-public") {
    void runPublicIp(match);
    return;
  }
  if (match.kind === "builtin" && match.action === "plain-text-copy") {
    void runPlainTextCopy(match);
    return;
  }  // Convert-to: run in-process, showing a spinner on this row, then a toast
  // with open / reveal actions. The launcher stays open during conversion.
  if (match.kind === "builtin" && match.action === "convert-to") {
    void runConvertTo(match);
    return;
  }
  executeMatch(match);
}

async function runConvertTo(match) {
  if (convertingIds.has(match.id)) return;
  convertingIds.add(match.id);
  const originalTitle = match.title;
  const originalSubtitle = match.subtitle;
  match.loading = true;
  match.subtitle = "转换中…";
  renderResults();
  try {
    const result = await api.execute(match.id);
    match.loading = false;
    if (result && result.needsDownload) {
      // The convert window took over (download confirmation + progress).
      return;
    }
    if (result && result.ok) {
      const outputs = (result.outputs || []).filter(Boolean);
      match.subtitle = outputs.length
        ? `已转换 · ${baseNameOf(outputs[0])}${outputs.length > 1 ? ` 等 ${outputs.length} 个文件` : ""}`
        : "已完成";
      renderResults();
      showToast(outputs.length ? `转换完成：${baseNameOf(outputs[0])}` : "转换完成");
      showConvertActions(outputs);
    } else {
      match.title = originalTitle;
      match.subtitle = originalSubtitle;
      renderResults();
      showToast((result && result.message) || "转换失败");
    }
  } catch (error) {
    match.loading = false;
    match.title = originalTitle;
    match.subtitle = originalSubtitle;
    renderResults();
    showToast(error.message || String(error));
  } finally {
    convertingIds.delete(match.id);
  }
}

// Show the main process's topmost message and refresh the list so the row's
// subtitle, state and ordering reflect the new state.
function handleTopmostResult(result) {
  showToast((result && result.message) || (result && result.ok ? "已完成" : "置顶失败"));
  if (result && result.ok && query.value) runSearch(undefined, true);
}

async function runToggleTopmost(match) {
  try {
    handleTopmostResult(await api.execute(match.id));
  } catch (error) {
    showToast(error.message || String(error));
  }
}

/* ---------- port rows: two-step kill (state lives in main) ---------- */
// The row armed by the first Enter; a second Enter on it ends the process.
let armedPortMatchId = null;

function resetArmedPortRow() {
  if (!armedPortMatchId) return;
  const row = matches.find((item) => item.id === armedPortMatchId);
  armedPortMatchId = null;
  if (row && row.baseSubtitle) row.subtitle = row.baseSubtitle;
}

async function runPortKill(match) {
  if (match.killing) return;
  match.killing = true;
  // Remember the row's original text once; the armed state rewrites it.
  if (!match.baseSubtitle) match.baseSubtitle = match.subtitle;
  // Arming a different row cancels the previous one.
  if (armedPortMatchId && armedPortMatchId !== match.id) resetArmedPortRow();
  match.subtitle = "正在处理…";
  renderResults();
  try {
    const result = await api.execute(match.id);
    match.killing = false;
    if (result && result.armed) {
      // First Enter: armed; the next Enter on this row ends the process.
      armedPortMatchId = match.id;
      match.subtitle = `${result.message || "再按一次 Enter 确认结束"}（8 秒内有效）`;
      renderResults();
      showToast(result.message || "再按一次 Enter 确认");
      return;
    }
    armedPortMatchId = null;
    showToast((result && result.message) || "已结束");
    if (result && result.ok && result.port) {
      // Re-run the search so the killed process disappears from the list.
      if (query.value) runSearch(undefined, true);
    } else if (!result || !result.ok) {
      match.subtitle = match.baseSubtitle;
      renderResults();
    }
  } catch (error) {
    match.killing = false;
    armedPortMatchId = null;
    match.subtitle = match.baseSubtitle;
    renderResults();
    showToast(error.message || String(error));
  }
}

/* ---------- public IP ---------- */
// The launcher stays open while the request runs; the row shows the outcome and
// the address is copied to the clipboard.
async function runPublicIp(match) {
  if (match.loading) return;
  match.loading = true;
  const originalSubtitle = match.subtitle;
  match.subtitle = "查询中…联网请求 api.ipify.org";
  renderResults();
  try {
    const result = await api.execute(match.id);
    match.loading = false;
    match.subtitle =
      result && result.ok
        ? (result.message || "外网 IP 已复制") + "（不再联网）"
        : (result && result.message) || "查询失败";
    renderResults();
    showToast((result && (result.message || result.error)) || "查询失败");
  } catch (error) {
    match.loading = false;
    match.subtitle = originalSubtitle;
    renderResults();
    showToast(error.message || String(error));
  }
}

/* ---------- contextual plain-text copy ---------- */
async function runPlainTextCopy(match) {
  if (match.loading) return;
  const context = plainTextPasteContext;
  if (!context) return;
  const originalSubtitle = match.subtitle;
  match.loading = true;
  renderResults();
  try {
    const result = await api.copyPlainText(context.text);
    if (result && result.ok) {
      // The action belongs to one paste event. Consume it after a successful
      // copy, but never clear a newer paste that arrived during clipboard
      // retries for this one.
      if (plainTextPasteContext === context) clearPlainTextPasteContext();
      match.subtitle = "已复制";
      showToast("已复制");
    } else {
      match.subtitle = originalSubtitle;
      showToast((result && result.message) || "复制失败");
    }
  } catch (error) {
    match.subtitle = originalSubtitle;
    showToast(error.message || String(error));
  } finally {
    match.loading = false;
    renderResults();
  }
}

async function executeMatch(match) {  if (!match) return;
  try {
    const result = await api.execute(match.id);
    if (handleRemovedResult(result)) return;
    // A refused action (e.g. the clipboard stayed busy) explains itself in the
    // launcher; clipboard history rows already raise their own notification.
    if (
      result &&
      result.ok === false &&
      result.message &&
      match.action !== "clipboard-paste"
    ) {
      showToast(result.message);
    }
  } catch (error) {
    showToast(error.message || String(error));
  }
}

// The main process reports a result whose target vanished (uninstalled or
// deleted); drop it from the visible list and the home grid right away.
function handleRemovedResult(result) {
  if (!result || !result.removed) return false;
  const id = result.removed;
  const index = matches.findIndex((match) => match.id === id);
  if (index >= 0) {
    matches.splice(index, 1);
    if (selected >= matches.length) selected = Math.max(0, matches.length - 1);
    if (!results.hidden) showResults();
  }
  const homeIndex = homeMatches.findIndex((match) => match.id === id);
  if (homeIndex >= 0) {
    homeMatches.splice(homeIndex, 1);
    if (!home.hidden) showEmptyHome();
  }
  showToast(result.message);
  return true;
}

// Scroll only the result list, never the window: near the bottom of the screen
// the window is cut to the room left and the list may be shorter than a row.
// scrollIntoView would also scroll the overflow:hidden shell and push the
// search bar out of view.
function revealSelectedRow() {
  const row = results.children[selected];
  if (!row) return;
  const list = results.getBoundingClientRect();
  const rect = row.getBoundingClientRect();
  if (rect.top < list.top) {
    results.scrollTop -= list.top - rect.top;
  } else if (rect.bottom > list.bottom) {
    results.scrollTop += rect.bottom - list.bottom;
  }
}

function selectBy(offset) {
  if (!matches.length) return;
  if (
    offset > 0 &&
    selected === matches.length - 1 &&
    (fileHasMore || fileLoadingMore)
  ) {
    void loadMoreFiles();
    return;
  }
  selected = (selected + offset + matches.length) % matches.length;
  syncSelection();
  revealSelectedRow();
  if (offset > 0 && selected >= matches.length - MAX_VISIBLE_ROWS) {
    void loadMoreFiles();
  }
}

/* ---------- context menu ---------- */
function canRunAsAdmin(match) {
  if (match.kind !== "app" || !match.path) return false;
  const lower = match.path.toLowerCase();
  return lower.endsWith(".exe") || lower.endsWith(".lnk") || lower.endsWith(".appref-ms");
}

function isWindowRow(match) {
  return (
    !!match &&
    match.kind === "builtin" &&
    (match.action === "focus-window" || match.action === "toggle-topmost")
  );
}

function isClipboardRow(match) {
  return !!match && match.kind === "builtin" && match.action === "clipboard-paste";
}

// Results tied to the current query, a transient window or file list cannot be
// replayed later, so they get no alias / hotkey.
const UNBINDABLE_ACTIONS = new Set([
  "info",
  "file-indexing",
  "copy",
  "translate",
  "focus-window",
  "toggle-topmost",
  "convert-to",
  "lan-transfer",
  "video-editor",
  "clipboard-paste",
  "clipboard-candidate",
  "plain-text-copy",
  "port-kill",
  "ip-public",
]);

function canBindMatch(match) {
  if (!match || isStatusRow(match)) return false;
  if (match.kind !== "builtin") return true;
  return !UNBINDABLE_ACTIONS.has(match.action);
}

let bindingsById = new Map();
function setBindings(list) {
  bindingsById = new Map((list || []).map((binding) => [binding.id, binding]));
}

const MODIFIER_KEYS = new Set(["Control", "Alt", "Shift", "Meta"]);
// Electron accelerator from a keydown, or "" while only modifiers are held.
function acceleratorFromEvent(event) {
  if (MODIFIER_KEYS.has(event.key)) return "";
  const parts = [];
  if (event.ctrlKey) parts.push("Ctrl");
  if (event.altKey) parts.push("Alt");
  if (event.shiftKey) parts.push("Shift");
  if (event.metaKey) parts.push("Super");
  const code = event.code || "";
  let key = "";
  if (/^Key[A-Z]$/.test(code)) key = code.slice(3);
  else if (/^Digit\d$/.test(code)) key = code.slice(5);
  else if (/^Numpad\d$/.test(code)) key = `num${code.slice(6)}`;
  else if (/^F\d{1,2}$/.test(code)) key = code;
  else {
    const named = {
      Space: "Space", Enter: "Enter", Tab: "Tab", Backspace: "Backspace", Delete: "Delete",
      Insert: "Insert", Home: "Home", End: "End", PageUp: "PageUp", PageDown: "PageDown",
      ArrowUp: "Up", ArrowDown: "Down", ArrowLeft: "Left", ArrowRight: "Right",
      Minus: "-", Equal: "=", BracketLeft: "[", BracketRight: "]", Backslash: "\\",
      Semicolon: ";", Quote: "'", Comma: ",", Period: ".", Slash: "/", Backquote: "`",
    };
    key = named[code] || "";
  }
  if (!key) return "";
  parts.push(key);
  return parts.join("+");
}

// Turn a text input into a hotkey recorder: press the combination, Backspace
// or Delete alone clears it.
function makeHotkeyRecorder(input) {
  input.readOnly = true;
  input.addEventListener("keydown", (event) => {
    if (event.key === "Tab" && !event.ctrlKey && !event.altKey) return;
    if (event.key === "Escape" || (event.key === "Enter" && !event.ctrlKey && !event.altKey && !event.shiftKey)) return;
    event.preventDefault();
    event.stopPropagation();
    if ((event.key === "Backspace" || event.key === "Delete") && !event.ctrlKey && !event.altKey && !event.shiftKey) {
      input.value = "";
      return;
    }
    const accelerator = acceleratorFromEvent(event);
    if (accelerator) input.value = accelerator;
  });
}

function openBindingEditor(match, x, y) {
  const existing = bindingsById.get(match.id);
  contextTarget = match;
  contextMenu.replaceChildren();
  const form = document.createElement("form");
  form.className = "binding-form";
  const heading = document.createElement("strong");
  heading.textContent = `「${match.title}」`;
  const alias = document.createElement("input");
  alias.type = "text";
  alias.placeholder = "别名，如 vs";
  alias.spellcheck = false;
  alias.value = existing?.alias || "";
  const hotkey = document.createElement("input");
  hotkey.type = "text";
  hotkey.placeholder = "点此后按下快捷键（可留空）";
  hotkey.value = existing?.hotkey || "";
  makeHotkeyRecorder(hotkey);
  const note = document.createElement("span");
  note.className = "binding-note";
  note.textContent = "别名在搜索框输入即命中；快捷键全局生效。两项都留空即移除。";
  const actions = document.createElement("div");
  actions.className = "binding-actions";
  const cancel = document.createElement("button");
  cancel.type = "button";
  cancel.className = "soft-button";
  cancel.textContent = "取消";
  cancel.addEventListener("click", () => {
    closeContextMenu();
    query.focus();
  });
  const save = document.createElement("button");
  save.type = "submit";
  save.className = "soft-button";
  save.textContent = "保存";
  actions.append(cancel, save);
  form.append(heading, alias, hotkey, note, actions);
  form.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      closeContextMenu();
      query.focus();
    }
  });
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    try {
      const result = await api.setBinding(match.id, alias.value.trim(), hotkey.value.trim());
      if (!result || !result.ok) {
        note.textContent = (result && result.message) || "保存失败";
        note.classList.add("is-error");
        return;
      }
      setBindings(result.bindings);
      closeContextMenu();
      showToast(result.message);
      query.focus();
      if (query.value) runSearch();
    } catch (error) {
      note.textContent = error.message || String(error);
      note.classList.add("is-error");
    }
  });
  contextMenu.append(form);
  placeContextMenu(x, y);
  alias.focus();
}

function buildContextItems(match) {
  const items = [];
  if (isClipboardRow(match)) {
    items.push({ action: "open", label: "粘贴" });
    items.push({ action: "clipboard-copy", label: "仅复制" });
    items.push({ action: "clipboard-delete", label: "删除此条" });
    items.push({ separator: true });
    items.push({ action: "clipboard-clear", label: "清空全部历史…" });
    return items;
  }
  // Window rows: a transient hwnd cannot be pinned to the home page.
  if (isWindowRow(match)) {
    if (match.action === "focus-window") {
      items.push({ action: "open", label: "切换到此窗口" });
    }
    items.push({ action: "toggle-topmost", label: match.topmost ? "取消置顶" : "置顶" });
    return items;
  }
  if (match.kind === "app" || match.kind === "file") {
    if (match.kind === "file") {
      items.push({ action: "preview", label: "预览" });
    }
    items.push({ action: "open", label: "打开" });
    items.push({ action: "reveal", label: "打开所在目录" });
    items.push({ action: "copy-path", label: "复制路径" });
    items.push({ action: "copy-name", label: "复制文件名" });
    if (canRunAsAdmin(match)) {
      items.push({ action: "run-as-admin", label: "以管理员身份运行" });
    }
    items.push({ separator: true });
  }
  items.push({ action: "pin", label: match.pinned ? "取消固定" : "固定到主页" });
  if (canBindMatch(match)) {
    const bound = bindingsById.get(match.id);
    items.push({ action: "bind", label: bound ? "修改别名/快捷键…" : "设置别名/快捷键…" });
  }
  return items;
}

async function handleContextAction(match, action, position) {
  if (action === "bind") {
    openBindingEditor(match, position?.x ?? 40, position?.y ?? 40);
    return;
  }
  if (action === "pin") {
    try {
      const nextHome = await api.pinMatch(match.id, !match.pinned);
      homeMatches = nextHome || [];
      mergeIconUpdatesInto(homeMatches);
      // Refresh current view so pinned state updates.
      if (query.value) {
        runSearch();
      } else {
        showEmptyHome();
      }
    } catch (error) {
      showToast(error.message || String(error));
    }
    return;
  }
  if (isClipboardRow(match)) {
    if (action === "open") {
      await executeMatch(match);
      return;
    }
    try {
      const result = await api.itemAction(match.id, action);
      if (handleRemovedResult(result)) return;
      if (result && result.message) showToast(result.message);
      if (result && result.refresh) runSearch();
    } catch (error) {
      showToast(error.message || String(error));
    }
    return;
  }
  if (isWindowRow(match)) {
    if (action === "open") {
      await executeMatch(match);
      return;
    }
    if (action === "toggle-topmost") {
      try {
        handleTopmostResult(await api.itemAction(match.id, "toggle-topmost"));
      } catch (error) {
        showToast(error.message || String(error));
      }
    }
    return;
  }
  // File/app actions: open, reveal, copy-path, copy-name, run-as-admin.
  try {
    const result = await api.itemAction(match.id, action);
    if (handleRemovedResult(result)) return;
    if (result && result.message) {
      showToast(result.message);
    } else if (result && result.ok === false) {
      showToast("操作失败");
    }
    // When result.hide is true the main process already hides the launcher.
  } catch (error) {
    showToast(error.message || String(error));
  }
}

function openContextMenu(match, x, y) {
  // Status rows have no menu; other builtins only offer pin and alias.
  if (!match) return;
  if (isStatusRow(match)) return;
  if (match.kind === "builtin" && !canBindMatch(match) && !isWindowRow(match) && !isClipboardRow(match)) return;
  contextTarget = match;
  contextMenu.replaceChildren();
  buildContextItems(match).forEach((entry) => {
    if (entry.separator) {
      const sep = document.createElement("div");
      sep.className = "context-separator";
      contextMenu.append(sep);
      return;
    }
    const button = document.createElement("button");
    button.type = "button";
    button.className = "context-item";
    button.setAttribute("role", "menuitem");
    button.dataset.action = entry.action;
    button.textContent = entry.label;
    button.addEventListener("click", async () => {
      const target = contextTarget;
      const rect = contextMenu.getBoundingClientRect();
      closeContextMenu();
      if (!target) return;
      await handleContextAction(target, entry.action, { x: rect.left, y: rect.top });
    });
    contextMenu.append(button);
  });
  placeContextMenu(x, y);
}

function placeContextMenu(x, y) {
  contextMenu.hidden = false;
  const margin = 6;
  const menuRect = contextMenu.getBoundingClientRect();
  const maxX = window.innerWidth - menuRect.width - margin;
  let top = y;
  const needed = Math.ceil(y + menuRect.height + margin);
  if (needed > window.innerHeight) {
    // The window is only as tall as the result list, so a short list clips the
    // menu. Grow the transparent window below the panel, without moving it:
    // limit the growth to the space left above the bottom of the work area.
    const room = Math.floor(screen.availTop + screen.availHeight - window.screenY);
    const limit = Math.min(room, MAX_WINDOW_HEIGHT);
    if (needed <= limit) {
      expandForMenu(needed);
    } else if (y - menuRect.height >= margin) {
      top = y - menuRect.height; // Near the screen bottom: open upward.
    } else {
      const height = Math.max(window.innerHeight, limit);
      expandForMenu(height);
      top = Math.max(margin, height - menuRect.height - margin);
    }
  } else {
    top = Math.max(margin, Math.min(y, window.innerHeight - menuRect.height - margin));
  }
  contextMenu.style.left = `${Math.max(margin, Math.min(x, maxX))}px`;
  contextMenu.style.top = `${top}px`;
}

function expandForMenu(height) {
  if (height <= window.innerHeight) return;
  // Pin the panel to its current height so only the transparent area grows.
  if (!menuExpanded) launcher.style.height = `${window.innerHeight}px`;
  menuExpanded = true;
  api.resize(height);
}

function closeContextMenu() {
  contextMenu.hidden = true;
  contextTarget = null;
  if (menuExpanded) {
    menuExpanded = false;
    launcher.style.height = "";
    lastResizeHeight = 0;
    applyResize();
  }
}

document.addEventListener("mousedown", (event) => {
  if (!contextMenu.hidden && !contextMenu.contains(event.target)) {
    closeContextMenu();
  }
});

window.addEventListener("blur", () => {
  // Stop polling when the window loses focus (it will be hidden shortly).
  clearFilePoll();
  caretAtEndOnFocus = false;
});

/* ---------- toast ---------- */
function showToast(message) {
  if (!message) return;
  toast.classList.remove("toast-actions");
  toast.textContent = message;
  toast.hidden = false;
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toast.hidden = true;
  }, 2500);
}

// After a successful convert, offer 打开 / 打开所在目录 on the first output.
function showConvertActions(outputs) {
  const target = (outputs || []).filter(Boolean)[0];
  if (!target) return;
  if (toastTimer) clearTimeout(toastTimer);
  toast.classList.add("toast-actions");
  toast.replaceChildren();
  const label = document.createElement("span");
  label.className = "toast-label";
  label.textContent = `已转换：${baseNameOf(target)}`;
  const open = document.createElement("button");
  open.type = "button";
  open.className = "toast-button";
  open.textContent = "打开";
  open.addEventListener("click", () => {
    void api.openPath(target);
    toast.hidden = true;
  });
  const reveal = document.createElement("button");
  reveal.type = "button";
  reveal.className = "toast-button";
  reveal.textContent = "打开所在目录";
  reveal.addEventListener("click", () => {
    void api.revealPath(target);
    toast.hidden = true;
  });
  toast.append(label, open, reveal);
  toast.hidden = false;
  toastTimer = setTimeout(() => {
    toast.hidden = true;
  }, 6000);
}

/* ---------- file tags (pasted / dropped files) ---------- */
function baseNameOf(filePath) {
  const normalized = String(filePath || "").replace(/[\\/]+$/, "");
  const slash = Math.max(normalized.lastIndexOf("/"), normalized.lastIndexOf("\\"));
  return normalized.slice(slash + 1) || normalized;
}

function renderFileTags() {
  if (!fileTags) return;
  fileTags.replaceChildren();
  if (fileTagPaths.length === 0) {
    fileTags.hidden = true;
    query.placeholder = "Dockwisp · 搜索应用、文件或命令";
    return;
  }
  fileTags.hidden = false;
  query.placeholder = "输入可过滤转换目标…";
  for (const filePath of fileTagPaths) {
    const tag = document.createElement("span");
    tag.className = "file-tag";
    tag.title = filePath;
    const icon = document.createElement("span");
    icon.className = "file-tag-icon";
    const name = document.createElement("span");
    name.className = "file-tag-name";
    name.textContent = baseNameOf(filePath);
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "file-tag-remove";
    remove.setAttribute("aria-label", `移除 ${baseNameOf(filePath)}`);
    remove.textContent = "×";
    remove.addEventListener("click", (event) => {
      event.stopPropagation();
      removeFileTag(filePath);
    });
    tag.append(icon, name, remove);
    fileTags.append(tag);
  }
}

function enterFileTagMode(paths) {
  clearPlainTextPasteContext();
  const unique = [];
  const seen = new Set();
  for (const filePath of [...fileTagPaths, ...paths]) {
    const key = String(filePath).toLowerCase();
    if (!filePath || seen.has(key)) continue;
    seen.add(key);
    unique.push(filePath);
  }
  fileTagPaths = unique;
  renderFileTags();
  closeContextMenu();
  runSearch();
  query.focus();
}

function removeFileTag(filePath) {
  const key = String(filePath).toLowerCase();
  fileTagPaths = fileTagPaths.filter((item) => String(item).toLowerCase() !== key);
  renderFileTags();
  runSearch();
  query.focus();
}

function clearFileTags() {
  if (fileTagPaths.length === 0) return;
  fileTagPaths = [];
  renderFileTags();
}

/* ---------- input & keyboard ---------- */
// Typing faster than a search completes would queue one main-process search
// per keystroke. Keep one in flight and run only the latest text after it.
let typedSearchRunning = false;
let typedSearchPending = false;
async function runTypedSearch() {
  if (typedSearchRunning) {
    typedSearchPending = true;
    // Invalidate the in-flight result: it is for older text.
    searchToken += 1;
    return;
  }
  typedSearchRunning = true;
  try {
    await runSearch();
  } finally {
    typedSearchRunning = false;
  }
  if (typedSearchPending) {
    typedSearchPending = false;
    void runTypedSearch();
  }
}
query.addEventListener("input", (event) => {
  const now = performance.now();
  const eventDelayMs = Math.max(0, now - event.timeStamp);
  latestInputTiming = { at: now, token: searchToken + 1 };
  if (eventDelayMs > 16) reportSearchDiagnostic("input", { eventDelayMs });
  if (pendingPasteInput) pendingPasteInput = false;
  else plainTextPasteContext = null;
  closeContextMenu();
  void runTypedSearch();
});

// Pasting files copied in Explorer shows them as file tags in the search bar
// (the results list then offers "转换为 X"). Plain-text pastes keep the default
// behaviour. We no longer early-return on the presence of text/plain: Explorer
// copies can expose both a text representation and the file list, and the
// clipboard fallback resolves the real paths.
query.addEventListener("paste", async (event) => {
  const clip = event.clipboardData;
  const types = [...(clip?.types || [])];
  const normalizedTypes = types.map((type) => type.toLowerCase());
  const rich = normalizedTypes.includes("text/html") ||
    normalizedTypes.includes("text/uri-list") ||
    normalizedTypes.some((type) => type === "text/rtf" || type.includes("richtext"));
  const pastedText = clip?.getData("text/plain") || clip?.getData("text/uri-list") || "";
  plainTextPasteContext = rich && pastedText.trim() ? { text: pastedText } : null;
  pendingPasteInput = true;
  const hasFiles = types.includes("Files") || (clip?.files && clip.files.length > 0);
  // A pure-text paste (no file payload) keeps the native behaviour.
  if (!hasFiles && types.includes("text/plain")) return;
  const fromEvent = api.pathsForFiles([...(clip?.files || [])]).filter(Boolean);
  const paths = fromEvent.length ? fromEvent : await api.clipboardFiles();
  if (!paths || !paths.length) return;
  // Resolved real file paths: take over the paste and show file tags.
  event.preventDefault();
  pendingPasteInput = false;
  clearPlainTextPasteContext();
  enterFileTagMode(paths);
});

query.addEventListener("keydown", (event) => {
  if (event.key === "Backspace" && query.value === "" && fileTagPaths.length > 0) {
    event.preventDefault();
    removeFileTag(fileTagPaths[fileTagPaths.length - 1]);
    return;
  }
  if (event.key === "ArrowDown") {
    event.preventDefault();
    selectBy(1);
  } else if (event.key === "ArrowUp") {
    event.preventDefault();
    selectBy(-1);
  } else if (event.key === "Delete" && event.shiftKey && isClipboardRow(matches[selected])) {
    // Shift+Delete removes the selected clipboard record.
    event.preventDefault();
    void handleContextAction(matches[selected], "clipboard-delete");
  } else if (event.key === "Enter") {
    event.preventDefault();
    activate(selected);
  } else if (event.key === "Escape") {
    event.preventDefault();
    if (!contextMenu.hidden) {
      closeContextMenu();
    } else if (fileTagPaths.length > 0) {
      // First Escape exits file-tag mode; a second one hides the launcher.
      clearFileTags();
      runSearch();
    } else {
      clearFilePoll();
      api.hide();
    }
  }
});

/* ---------- drag & drop ---------- */
document.addEventListener("dragover", (event) => {
  if (!settingsPanel.hidden) {
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
    if (!contentDropZone?.contains(event.target)) settingsPanel.classList.add("is-drop-target");
    return;
  }
  event.preventDefault();
  searchBar.classList.add("drag-active");
});
document.addEventListener("dragleave", (event) => {
  if (!settingsPanel.hidden) {
    if (!settingsPanel.contains(event.relatedTarget)) settingsPanel.classList.remove("is-drop-target");
    return;
  }
  if (event.relatedTarget === null) {
    searchBar.classList.remove("drag-active");
  }
});
document.addEventListener("drop", async (event) => {
  if (!settingsPanel.hidden) {
    event.preventDefault();
    settingsPanel.classList.remove("is-drop-target");
    const files = [...event.dataTransfer.files];
    if (!files.length) return;
    const paths = api.pathsForFiles(files).filter(Boolean);
    if (!paths.length) return;
    try {
      const result = await api.addPaths(paths);
      await loadCustomItems();
      showHubPage("content");
      reportCustomItemResult(result, "应用");
    } catch (error) {
      document.querySelector("#settings-status").textContent = error.message || String(error);
    }
    return;
  }
  event.preventDefault();
  searchBar.classList.remove("drag-active");
  const files = [...event.dataTransfer.files];
  if (!files.length) return;
  const paths = api.pathsForFiles(files).filter(Boolean);
  if (!paths.length) return;
  try {
    // Launchable files (.exe/.lnk/…) are added as custom apps as before; any
    // other dropped files become file tags so the convert targets show up.
    const result = await api.addPaths(paths);
    const added = (result && result.added) || [];
    const addedPaths = new Set(added.map((entry) => String(entry.path || "").toLowerCase()));
    const remaining = paths.filter((item) => !addedPaths.has(String(item).toLowerCase()));
    if (added.length > 0) {
      const names = added.map((entry) => entry.name).join("、");
      showToast(`已添加：${names}`);
    }
    if (remaining.length > 0) {
      enterFileTagMode(remaining);
    } else if (added.length > 0) {
      clearPlainTextPasteContext();
      query.value = added[0].name;
      runSearch();
      query.focus();
    }
  } catch (error) {
    showToast(error.message || String(error));
  }
});

if (contentDropZone) {
  contentDropZone.addEventListener("dragenter", (event) => {
    event.preventDefault();
    contentDropZone.classList.add("is-dragging");
  });
  contentDropZone.addEventListener("dragover", (event) => {
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
    contentDropZone.classList.add("is-dragging");
  });
  contentDropZone.addEventListener("dragleave", (event) => {
    if (!contentDropZone.contains(event.relatedTarget)) {
      contentDropZone.classList.remove("is-dragging");
    }
  });
  contentDropZone.addEventListener("drop", async (event) => {
    event.preventDefault();
    event.stopPropagation();
    contentDropZone.classList.remove("is-dragging");
    const files = [...event.dataTransfer.files];
    const paths = api.pathsForFiles(files);
    if (!paths.length) return;
    try {
      const result = await api.addPaths(paths);
      await loadCustomItems();
      reportCustomItemResult(result, "应用");
    } catch (error) {
      document.querySelector("#settings-status").textContent =
        error.message || String(error);
    }
  });
}

/* ---------- settings ---------- */
const SETTINGS_PAGE_ALIASES = {
  settings: "general",
  general: "general",
  hotkeys: "hotkeys",
  translation: "translation",
  clipboard: "clipboard",
  record: "record",
  content: "content",
  phrases: "phrases",
  web: "web",
  bindings: "bindings",
  plugins: "plugins",
  toggles: "toggles",
  about: "about",
};
let hubPage = "general";
let pluginList = [];
let customItems = [];

function showHubPage(page = "settings") {
  const next = SETTINGS_PAGE_ALIASES[page] || "general";
  api.setSettingsKeepOpen?.(next === "content");
  hubPage = next;
  for (const button of document.querySelectorAll(".nav-item[data-page]")) {
    const active = button.dataset.page === next;
    button.classList.toggle("is-active", active);
    if (active) button.setAttribute("aria-current", "page");
    else button.removeAttribute("aria-current");
  }
  for (const section of document.querySelectorAll("[data-settings-page]")) {
    section.hidden = section.dataset.settingsPage !== next;
  }
  if (next === "plugins") void loadPlugins();
  if (next === "toggles") void loadQuickToggles();
}

/* ---------- quick toggles ---------- */
// 按分区定义；effect 为生效方式（缺省即立即生效），admin 表示切换需要管理员授权。
const QUICK_TOGGLE_SECTIONS = [
  {
    title: "桌面与资源管理器",
    items: [
      { id: "hide-spotlight-icon", title: "隐藏“了解此图片”图标", description: "隐藏 Windows 聚焦（动态桌面）在桌面上的图标，壁纸照常轮换" },
      { id: "classic-context-menu", title: "恢复经典右键菜单", description: "Win11 右键直接显示完整菜单，不用再点“显示更多选项”", effect: "重启资源管理器" },
      { id: "show-file-extensions", title: "显示文件扩展名", description: "始终显示 .txt、.exe 等文件扩展名" },
      { id: "show-hidden-files", title: "显示隐藏文件", description: "显示带隐藏属性的文件和文件夹" },
      { id: "explorer-open-this-pc", title: "默认打开“此电脑”", description: "打开资源管理器时进入“此电脑”，而不是主文件夹", effect: "新窗口生效" },
      { id: "quick-access-no-recent", title: "不记录最近使用的文件", description: "快速访问和主文件夹不再显示最近使用的文件和常用文件夹", effect: "新窗口生效" },
    ],
  },
  {
    title: "开始菜单与任务栏",
    items: [
      { id: "disable-web-search", title: "关闭开始菜单网页搜索", description: "开始菜单只搜索本机内容，不再混入 Bing 结果", effect: "重启资源管理器", admin: true },
      { id: "clock-seconds", title: "任务栏时钟显示秒", description: "任务栏右下角的时钟精确到秒", effect: "重启资源管理器" },
      { id: "start-no-recommendations", title: "关闭开始菜单推荐和广告", description: "去掉“推荐”区的应用推广、提示和账户通知", effect: "重启资源管理器" },
      { id: "disable-tips", title: "关闭提示与建议", description: "关闭锁屏趣闻、设置页推荐内容和“充分利用 Windows”等弹窗" },
    ],
  },
  {
    title: "输入与游戏",
    items: [
      { id: "disable-sticky-keys-shortcut", title: "关闭粘滞键快捷方式", description: "连按 5 次 Shift 不再弹出粘滞键对话框" },
      { id: "disable-mouse-acceleration", title: "关闭鼠标加速", description: "即关闭“提高指针精确度”，指针移动距离与手的移动一致" },
      { id: "disable-game-bar", title: "关闭 Xbox Game Bar", description: "按 Win+G 或在游戏中录制时不再弹出 Game Bar" },
    ],
  },
  {
    title: "系统",
    admin: true,
    items: [
      { id: "block-auto-update", title: "关闭系统自动更新", description: "通过组策略停止自动下载安装更新，仍可手动检查更新" },
      { id: "exclude-driver-updates", title: "更新时不安装驱动", description: "Windows 更新不再自动替换显卡等设备驱动", effect: "下次检查更新生效" },
      { id: "disable-fast-startup", title: "关闭快速启动", description: "关机即完全关机，解决双系统读不到盘、关机后外设仍供电等问题", effect: "下次关机生效" },
      { id: "disable-hibernation", title: "关闭休眠", description: "删除 hiberfil.sys，腾出与内存大小相当的 C 盘空间；同时会关闭快速启动" },
      { id: "enable-long-paths", title: "启用长路径", description: "允许超过 260 个字符的文件路径，开发工具常用", effect: "新启动的程序生效" },
      { id: "unlock-rdp-framerate", title: "远程桌面 60 帧", description: "解除 RDP 默认 30 帧上限（DWMFRAMEINTERVAL=15），作用于本机作为被连接端；注销后重新登录通常也可以", effect: "重启电脑后生效" },
    ],
  },
];
let quickToggleLoad = 0;
let quickToggleBusy = false;

function quickToggleBadge(text, extraClass = "") {
  const badge = document.createElement("span");
  badge.className = `quick-toggle-badge ${extraClass}`.trim();
  badge.textContent = text;
  return badge;
}

// 同一时间只允许一个开关在切换：处理中时锁住其余可用开关。
function setQuickTogglesLocked(locked) {
  for (const input of document.querySelectorAll("#quick-toggle-list input.toggle")) {
    if (input.dataset.available === "true") input.disabled = locked;
  }
  document.querySelector("#quick-toggle-list").classList.toggle("is-locked", locked);
}

function createQuickToggleRow(def, state, admin) {
  const row = document.createElement("label");
  row.className = "quick-toggle-tile";
  row.setAttribute("role", "listitem");

  const head = document.createElement("div");
  head.className = "quick-toggle-head";
  const title = document.createElement("strong");
  title.className = "quick-toggle-title";
  title.textContent = def.title;
  const input = document.createElement("input");
  input.type = "checkbox";
  input.className = "toggle";
  input.dataset.toggleId = def.id;
  input.dataset.available = state ? "true" : "false";
  input.setAttribute("aria-label", def.title);
  head.append(title, input);

  const desc = document.createElement("p");
  desc.className = "quick-toggle-desc";
  desc.textContent = def.description;
  bindQuickToggleTip(desc);

  const foot = document.createElement("div");
  foot.className = "quick-toggle-foot";
  const badges = document.createElement("span");
  badges.className = "quick-toggle-badges";
  if (!state) {
    badges.append(quickToggleBadge("当前系统不可用"));
  } else {
    if (admin) badges.append(quickToggleBadge("需管理员", "is-admin"));
    if (def.effect) badges.append(quickToggleBadge(def.effect));
  }
  const busy = document.createElement("span");
  busy.className = "quick-toggle-busy";
  busy.textContent = admin ? "等待授权…" : "处理中…";
  foot.append(badges, busy);

  row.append(head, desc, foot);

  if (!state) {
    input.disabled = true;
    row.classList.add("is-unavailable");
    return row;
  }
  input.checked = Boolean(state.enabled);
  input.disabled = quickToggleBusy;
  input.addEventListener("change", async () => {
    if (quickToggleBusy) {
      input.checked = !input.checked;
      return;
    }
    const wanted = input.checked;
    const status = document.querySelector("#settings-status");
    quickToggleBusy = true;
    setQuickTogglesLocked(true);
    row.classList.add("is-busy");
    row.setAttribute("aria-busy", "true");
    try {
      const result = await api.setQuickToggle(def.id, wanted);
      if (result && result.ok) {
        const enabled = Boolean(result.state && result.state.enabled);
        input.checked = enabled;
        status.textContent = `${enabled ? "已开启" : "已关闭"}：${def.title}`;
      } else {
        input.checked = !wanted;
        status.textContent = (result && result.error) || "切换失败";
      }
    } catch (error) {
      input.checked = !wanted;
      status.textContent = error.message || String(error);
    } finally {
      quickToggleBusy = false;
      setQuickTogglesLocked(false);
      row.classList.remove("is-busy");
      row.removeAttribute("aria-busy");
    }
  });
  return row;
}

function renderQuickToggles(byId) {
  hideQuickToggleTip();
  const list = document.querySelector("#quick-toggle-list");
  const note = document.querySelector("#quick-toggle-note");
  const sections = QUICK_TOGGLE_SECTIONS.map((section) => {
    const block = document.createElement("section");
    block.className = "quick-toggle-section";
    const heading = document.createElement("div");
    heading.className = "quick-toggle-section-head";
    const name = document.createElement("h2");
    name.textContent = section.title;
    const meta = document.createElement("span");
    meta.textContent = section.admin ? `${section.items.length} 项 · 切换需管理员授权` : `${section.items.length} 项`;
    heading.append(name, meta);
    const grid = document.createElement("div");
    grid.className = "quick-toggle-grid";
    grid.setAttribute("role", "list");
    grid.setAttribute("aria-label", section.title);
    grid.append(...section.items.map((def) => createQuickToggleRow(def, byId.get(def.id), Boolean(section.admin || def.admin))));
    block.append(heading, grid);
    return block;
  });
  list.replaceChildren(...sections);
  const unavailable = QUICK_TOGGLE_SECTIONS.some((section) => section.items.some((def) => !byId.has(def.id)));
  note.hidden = !unavailable;
  note.textContent = unavailable ? "标为“当前系统不可用”的开关不适用于此版本的 Windows" : "";
}

// 说明被截断时，悬停显示全文。提示层挂在 body 上，不会被卡片或页面的 overflow 裁掉。
let quickToggleTip = null;

function hideQuickToggleTip() {
  if (quickToggleTip) quickToggleTip.hidden = true;
}

function showQuickToggleTip(target) {
  if (target.scrollHeight <= target.clientHeight + 1) return;
  if (!quickToggleTip) {
    quickToggleTip = document.createElement("div");
    quickToggleTip.className = "quick-toggle-tip";
    quickToggleTip.setAttribute("role", "tooltip");
    document.body.append(quickToggleTip);
  }
  quickToggleTip.textContent = target.textContent;
  quickToggleTip.hidden = false;
  const margin = 10;
  const anchor = target.getBoundingClientRect();
  const tip = quickToggleTip.getBoundingClientRect();
  const left = Math.min(Math.max(margin, anchor.left - 8), window.innerWidth - tip.width - margin);
  let top = anchor.bottom + 6;
  if (top + tip.height > window.innerHeight - margin) top = anchor.top - tip.height - 6;
  quickToggleTip.style.left = `${Math.round(left)}px`;
  quickToggleTip.style.top = `${Math.round(Math.max(margin, top))}px`;
}

function bindQuickToggleTip(target) {
  target.addEventListener("mouseenter", () => showQuickToggleTip(target));
  target.addEventListener("mouseleave", hideQuickToggleTip);
}

document.querySelector("#page-toggles")?.addEventListener("scroll", hideQuickToggleTip, { passive: true });

async function loadQuickToggles() {
  const token = ++quickToggleLoad;
  let states = [];
  try {
    states = (await api.listQuickToggles()) || [];
  } catch (error) {
    document.querySelector("#settings-status").textContent = error.message || String(error);
  }
  if (token !== quickToggleLoad) return;
  const byId = new Map(states.map((state) => [state.id, state]));
  renderQuickToggles(byId);
}

function createPluginCard(plugin) {
  const card = document.createElement("div");
  card.className = "plugin-card";
  card.setAttribute("role", "listitem");
  card.tabIndex = 0;
  card.title = plugin.builtin ? `打开${plugin.name}` : `搜索 ${plugin.name} 的功能`;

  const head = document.createElement("div");
  head.className = "plugin-card-head";
  if (plugin.iconUrl) {
    const icon = document.createElement("img");
    icon.className = "plugin-icon";
    icon.src = plugin.iconUrl;
    icon.alt = "";
    head.append(icon);
  } else {
    const fallback = document.createElement("span");
    fallback.className = "plugin-icon fallback";
    fallback.textContent = plugin.name ? plugin.name.slice(0, 1) : "✦";
    head.append(fallback);
  }
  const title = document.createElement("div");
  title.className = "plugin-title";
  const name = document.createElement("div");
  name.className = "plugin-name";
  name.textContent = plugin.name || plugin.id;
  const version = document.createElement("div");
  version.className = "plugin-version";
  version.textContent = plugin.builtin ? "内置工具" : `v${plugin.version || "0.0.0"}`;
  title.append(name, version);
  head.append(title);
  card.append(head);

  const description = document.createElement("div");
  description.className = "plugin-desc";
  description.textContent = plugin.description || "已安装插件";
  card.append(description);

  const foot = document.createElement("div");
  foot.className = "plugin-foot";
  const count = document.createElement("span");
  count.textContent = `${plugin.featureCount || 0} 个功能`;
  foot.append(count);
  if (plugin.builtin) {
    const badge = document.createElement("span");
    badge.className = "plugin-badge";
    badge.textContent = "内置";
    foot.append(badge);
  }
  card.append(foot);

  const activate = () => {
    if (plugin.builtin) {
      closeSettings();
      if (api && typeof api.openBuiltin === "function") api.openBuiltin(plugin.id);
      return;
    }
    closeSettings();
    clearPlainTextPasteContext();
    query.value = plugin.name;
    runSearch();
    query.focus();
  };
  card.addEventListener("click", activate);
  card.addEventListener("keydown", (event) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      activate();
    }
  });
  return card;
}

function fuzzyPluginMatch(text, query) {
  const haystack = String(text || "").toLowerCase();
  const needle = String(query || "").toLowerCase();
  if (!needle) return true;
  if (haystack.includes(needle)) return true;
  // Subsequence match: "j工" still finds "JSON 工具".
  let index = 0;
  for (const character of needle) {
    index = haystack.indexOf(character, index);
    if (index < 0) return false;
    index += 1;
  }
  return true;
}

function renderPluginGrid() {
  const grid = document.querySelector("#plugin-grid");
  const empty = document.querySelector("#plugin-empty");
  if (!grid || !empty) return;
  const filter = (document.querySelector("#plugin-search")?.value || "").trim();
  const items = pluginList.filter((plugin) =>
    fuzzyPluginMatch(`${plugin.name} ${plugin.description}`, filter),
  );
  grid.replaceChildren(...items.map(createPluginCard));
  empty.hidden = items.length > 0;
  const navBadge = document.querySelector("#nav-count-plugins");
  if (navBadge) navBadge.textContent = String(pluginList.length);
}

async function loadPlugins() {
  if (!api || typeof api.listPlugins !== "function") return;
  try {
    pluginList = (await api.listPlugins()) || [];
    renderPluginGrid();
  } catch (error) {
    document.querySelector("#settings-status").textContent =
      error.message || String(error);
  }
}

function customItemTypeLabel(item) {
  if (item.kind === "directory") return "索引目录";
  if (item.kind === "application") return "应用";
  return "文件";
}

function renderCustomItems() {
  if (!customItemsList || !customItemsEmpty || !customItemCount) return;
  customItemsList.replaceChildren();
  customItemCount.textContent = `${customItems.length} 项`;
  const navBadge = document.querySelector("#nav-count-content");
  if (navBadge) navBadge.textContent = String(customItems.length);
  customItemsEmpty.hidden = customItems.length > 0;
  for (const item of customItems) {
    const row = document.createElement("div");
    row.className = `custom-item${item.exists === false ? " is-missing" : ""}`;
    row.setAttribute("role", "listitem");

    const info = document.createElement("div");
    info.className = "custom-item-info";
    const title = document.createElement("div");
    title.className = "custom-item-title";
    const name = document.createElement("strong");
    name.textContent = item.name || item.path;
    const badge = document.createElement("span");
    badge.className = "custom-item-badge";
    badge.textContent = `${customItemTypeLabel(item)}${item.exists === false ? " · 文件缺失" : ""}`;
    title.append(name, badge);
    const filePath = document.createElement("div");
    filePath.className = "custom-item-path";
    filePath.textContent = item.path;
    filePath.title = item.path;
    info.append(title, filePath);

    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "custom-item-remove";
    remove.textContent = "移除";
    remove.setAttribute("aria-label", `移除 ${item.name || item.path}`);
    remove.addEventListener("click", async () => {
      remove.disabled = true;
      try {
        customItems = (await api.removeCustomItem(item.path)) || [];
        renderCustomItems();
        document.querySelector("#settings-status").textContent =
          `已移除：${item.name || item.path}`;
      } catch (error) {
        remove.disabled = false;
        document.querySelector("#settings-status").textContent =
          error.message || String(error);
      }
    });
    row.append(info, remove);
    customItemsList.append(row);
  }
}

/* ---------- editable settings lists (quick phrases, web shortcuts) ---------- */
// A small form + list editor saved through updateSettings. `fields` maps item
// keys to input elements; `describe` returns the row's title/badge/detail.
function createListEditor({ key, form, fields, saveButton, cancelButton, list, empty, count, navCount, unit, addLabel, describe, validate }) {
  if (!form || !list) return { render() {} };
  let items = [];
  let editingId = null;
  const status = () => document.querySelector("#settings-status");
  const resetForm = () => {
    editingId = null;
    for (const input of Object.values(fields)) input.value = "";
    saveButton.textContent = addLabel;
    cancelButton.hidden = true;
  };
  const persist = async (next, message) => {
    try {
      const saved = await api.updateSettings({ [key]: next });
      items = saved[key] || [];
      render(items);
      status().textContent = message;
      return true;
    } catch (error) {
      status().textContent = error.message || String(error);
      return false;
    }
  };
  function render(next) {
    items = next || [];
    list.replaceChildren();
    count.textContent = `${items.length} ${unit}`;
    const navBadge = navCount ? document.querySelector(navCount) : null;
    if (navBadge) navBadge.textContent = String(items.length);
    empty.hidden = items.length > 0;
    for (const item of items) {
      const { title, badge, detail } = describe(item);
      const row = document.createElement("div");
      row.className = "custom-item";
      row.setAttribute("role", "listitem");
      const info = document.createElement("div");
      info.className = "custom-item-info";
      const head = document.createElement("div");
      head.className = "custom-item-title";
      const name = document.createElement("strong");
      name.textContent = title;
      const tag = document.createElement("span");
      tag.className = "custom-item-badge";
      tag.textContent = badge || "—";
      head.append(name, tag);
      const line = document.createElement("div");
      line.className = "custom-item-path";
      line.textContent = detail;
      line.title = detail;
      info.append(head, line);
      const actions = document.createElement("div");
      actions.className = "custom-item-actions";
      const edit = document.createElement("button");
      edit.type = "button";
      edit.className = "custom-item-remove";
      edit.textContent = "编辑";
      edit.addEventListener("click", () => {
        editingId = item.id;
        for (const [field, input] of Object.entries(fields)) input.value = item[field] ?? "";
        saveButton.textContent = "保存修改";
        cancelButton.hidden = false;
        Object.values(fields)[0].focus();
      });
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "custom-item-remove";
      remove.textContent = "删除";
      remove.addEventListener("click", () => {
        if (editingId === item.id) resetForm();
        void persist(items.filter((other) => other.id !== item.id), `已删除：${title}`);
      });
      actions.append(edit, remove);
      row.append(info, actions);
      list.append(row);
    }
  }
  cancelButton.addEventListener("click", resetForm);
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const draft = {};
    for (const [field, input] of Object.entries(fields)) draft[field] = input.value;
    const problem = validate(draft, items, editingId);
    if (problem) {
      status().textContent = problem;
      return;
    }
    const next = editingId
      ? items.map((item) => (item.id === editingId ? { ...item, ...draft } : item))
      : [...items, { id: `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`, ...draft }];
    if (await persist(next, editingId ? "已保存修改" : "已添加")) resetForm();
  });
  return { render };
}

const phraseEditor = createListEditor({
  key: "quickPhrases",
  form: document.querySelector("#phrase-form"),
  fields: {
    abbr: document.querySelector("#phrase-abbr"),
    title: document.querySelector("#phrase-title"),
    content: document.querySelector("#phrase-content"),
  },
  saveButton: document.querySelector("#phrase-save"),
  cancelButton: document.querySelector("#phrase-cancel"),
  list: document.querySelector("#phrase-list"),
  empty: document.querySelector("#phrase-empty"),
  count: document.querySelector("#phrase-count"),
  navCount: "#nav-count-phrases",
  unit: "条",
  addLabel: "添加短语",
  describe: (item) => ({
    title: item.title || item.abbr,
    badge: item.abbr,
    detail: item.content.replace(/\s+/g, " "),
  }),
  validate: (draft, items, editingId) => {
    draft.abbr = draft.abbr.trim().replace(/\s+/g, "");
    draft.title = draft.title.trim();
    if (!draft.content.trim()) return "请填写短语内容";
    if (!draft.abbr && !draft.title) return "缩写和标题至少填一个";
    const clash = draft.abbr && items.find(
      (item) => item.id !== editingId && item.abbr.toLowerCase() === draft.abbr.toLowerCase(),
    );
    return clash ? `缩写「${draft.abbr}」已被「${clash.title || clash.abbr}」使用` : "";
  },
});

const webEditor = createListEditor({
  key: "webShortcuts",
  form: document.querySelector("#web-form"),
  fields: {
    keyword: document.querySelector("#web-keyword"),
    title: document.querySelector("#web-title"),
    url: document.querySelector("#web-url"),
  },
  saveButton: document.querySelector("#web-save"),
  cancelButton: document.querySelector("#web-cancel"),
  list: document.querySelector("#web-list"),
  empty: document.querySelector("#web-empty"),
  count: document.querySelector("#web-count"),
  navCount: "#nav-count-web",
  unit: "个",
  addLabel: "添加",
  describe: (item) => ({ title: item.title, badge: item.keyword, detail: item.url }),
  validate: (draft, items, editingId) => {
    draft.keyword = draft.keyword.trim().replace(/\s+/g, "");
    draft.title = draft.title.trim() || draft.keyword;
    draft.url = draft.url.trim();
    if (!draft.keyword) return "请填写关键字";
    if (!/^https?:\/\/\S+$/i.test(draft.url)) return "网址需以 http:// 或 https:// 开头，用 {query} 表示搜索词";
    const clash = items.find(
      (item) => item.id !== editingId && item.keyword.toLowerCase() === draft.keyword.toLowerCase(),
    );
    return clash ? `关键字「${draft.keyword}」已被「${clash.title}」使用` : "";
  },
});

document.querySelector("#web-reset")?.addEventListener("click", async () => {
  if (!window.confirm("恢复内置的网页快开列表？你添加或修改的条目会被替换。")) return;
  try {
    const saved = await api.updateSettings({ resetWebShortcuts: true });
    webEditor.render(saved.webShortcuts);
    document.querySelector("#settings-status").textContent = "已恢复默认网页快开";
  } catch (error) {
    document.querySelector("#settings-status").textContent = error.message || String(error);
  }
});

function renderBindingList(list, failed = []) {
  setBindings(list);
  const container = document.querySelector("#binding-list");
  if (!container) return;
  const items = list || [];
  container.replaceChildren();
  document.querySelector("#binding-count").textContent = `${items.length} 个`;
  const navBadge = document.querySelector("#nav-count-bindings");
  if (navBadge) navBadge.textContent = String(items.length);
  document.querySelector("#binding-empty").hidden = items.length > 0;
  for (const binding of items) {
    const row = document.createElement("div");
    row.className = "custom-item";
    row.setAttribute("role", "listitem");
    const info = document.createElement("div");
    info.className = "custom-item-info";
    const head = document.createElement("div");
    head.className = "custom-item-title";
    const name = document.createElement("strong");
    name.textContent = binding.target.title;
    head.append(name);
    for (const label of [binding.alias && `别名 ${binding.alias}`, binding.hotkey]) {
      if (!label) continue;
      const tag = document.createElement("span");
      tag.className = "custom-item-badge";
      tag.textContent = label;
      head.append(tag);
    }
    const line = document.createElement("div");
    line.className = "custom-item-path";
    line.textContent = failed.includes(binding.hotkey)
      ? `快捷键注册失败（可能被占用） · ${binding.target.subtitle}`
      : binding.target.subtitle;
    info.append(head, line);
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "custom-item-remove";
    remove.textContent = "删除";
    remove.addEventListener("click", async () => {
      const status = document.querySelector("#settings-status");
      try {
        const result = await api.setBinding(binding.id, "", "");
        if (!result.ok) throw new Error(result.message || "删除失败");
        renderBindingList(result.bindings, failed);
        status.textContent = `已删除：${binding.target.title}`;
      } catch (error) {
        status.textContent = error.message || String(error);
      }
    });
    row.append(info, remove);
    container.append(row);
  }
}

async function loadCustomItems() {
  if (!api || typeof api.listCustomItems !== "function") return;
  try {
    customItems = (await api.listCustomItems()) || [];
    renderCustomItems();
  } catch (error) {
    document.querySelector("#settings-status").textContent =
      error.message || String(error);
  }
}

function reportCustomItemResult(result, itemLabel) {
  const added = (result && result.added) || [];
  const skipped = (result && result.skipped) || [];
  if (added.length > 0) {
    const names = added.map((item) => item.name).join("、");
    document.querySelector("#settings-status").textContent =
      `已添加${itemLabel}：${names}${skipped.length ? ` · 跳过 ${skipped.length} 项` : ""}`;
  } else if (skipped.length > 0) {
    document.querySelector("#settings-status").textContent =
      `未添加：所选项目已存在或不是受支持的${itemLabel}`;
  }
}

async function openSettings(page = "settings") {
  api.setSettingsKeepOpen?.((SETTINGS_PAGE_ALIASES[page] || "general") === "content");
  closeContextMenu();
  clearFilePoll();
  clearFileTags();
  launcher.hidden = true;
  settingsPanel.hidden = false;
  lastResizeHeight = 0;
  api.resize(SETTINGS_HEIGHT, SETTINGS_WIDTH);
  const settings = await api.getSettings();
  applyTheme(settings.theme);
  applyWindowDragSetting(settings.windowDragEnabled);
  applyPanelTransparency(settings.panelTransparency);
  document.querySelector("#hotkey").value = settings.hotkey;
  document.querySelector("#screenshot-hotkey").value = settings.screenshotHotkey || "";
  document.querySelector("#topmost-hotkey").value = settings.topmostHotkey || "";
  document.querySelector("#long-press").value = settings.longPressMs;
  document.querySelector("#translation-enabled").checked = settings.translationEnabled;
  document.querySelector("#launch-at-login").checked = settings.launchAtLogin;
  document.querySelector("#translation-provider").value = settings.translation.provider;
  document.querySelector("#translation-endpoint").value = settings.translation.endpoint;
  document.querySelector("#translation-key").value = settings.translation.apiKey;
  document.querySelector("#process-blacklist").value = settings.processBlacklist.join("\n");
  document.querySelector("#record-quality").value = settings.recordQuality || "high";
  document.querySelector("#ffmpeg-path").value = settings.ffmpegPath || "";
  document.querySelector("#clipboard-enabled").checked = settings.clipboardEnabled !== false;
  document.querySelector("#clipboard-hotkey").value = settings.clipboardHotkey || "";
  document.querySelector("#super-panel-hotkey").value = settings.superPanelHotkey || "";
  document.querySelector("#right-long-press").checked = settings.rightLongPressSuperPanel === true;
  updateRightLongPressSlider(settings.rightLongPressMs);
  updateClipboardBadge(settings);
  updateSuperPanelBadge(settings);
  phraseEditor.render(settings.quickPhrases);
  webEditor.render(settings.webShortcuts);
  renderBindingList(settings.shortcutBindings, settings.failedBindingHotkeys);
  const hotkeyState = document.querySelector("#hotkey-state");
  hotkeyState.textContent = settings.registeredHotkey
    ? `快捷键已启用 · ${settings.registeredHotkey}`
    : "快捷键注册失败";
  hotkeyState.className = `health-badge ${settings.registeredHotkey ? "ok" : "warn"}`;
  const screenshotHotkeyState = document.querySelector("#screenshot-hotkey-state");
  screenshotHotkeyState.textContent = settings.registeredScreenshotHotkey
    ? `截图快捷键已启用 · ${settings.registeredScreenshotHotkey}`
    : "截图快捷键注册失败";
  screenshotHotkeyState.className = `health-badge ${settings.registeredScreenshotHotkey ? "ok" : "warn"}`;
  const topmostHotkeyState = document.querySelector("#topmost-hotkey-state");
  topmostHotkeyState.textContent = settings.registeredTopmostHotkey
    ? `置顶快捷键已启用 · ${settings.registeredTopmostHotkey}`
    : "置顶快捷键注册失败";
  topmostHotkeyState.className = `health-badge ${settings.registeredTopmostHotkey ? "ok" : "warn"}`;
  const helperState = document.querySelector("#helper-state");
  helperState.textContent = settings.inputHelperReady ? "原生输入服务正常" : "原生输入服务未就绪";
  helperState.className = `health-badge ${settings.inputHelperReady ? "ok" : "warn"}`;
  const translationDiagnostics = settings.translationDiagnostics || {};
  document.querySelector("#translation-diagnostics").textContent = [
    `状态：${translationDiagnostics.lastStage || "等待中键"}`,
    `中键按下：${translationDiagnostics.middleDowns || 0} 次 · 有效长按：${translationDiagnostics.longPresses || 0} 次`,
    `上次取词：${translationDiagnostics.lastSelectedLength || 0} 字符${translationDiagnostics.lastError ? ` · ${translationDiagnostics.lastError}` : ""}`,
  ].join("\n");
  const diagnostics = [
    ...(settings.pluginErrors || []).map((item) => `${item.directory}: ${item.message}`),
  ];
  document.querySelector("#settings-status").textContent = diagnostics.join("\n") || "所有配置均可用";
  const version = document.querySelector("#hub-version");
  if (version) version.textContent = settings.appVersion ? `v${settings.appVersion}` : "";
  const updateCurrent = document.querySelector("#update-current");
  if (updateCurrent) updateCurrent.textContent = settings.appVersion ? `v${settings.appVersion}` : "v—";
  await loadCustomItems();
  if (page !== "plugins") void loadPlugins();
  showHubPage(page);
}

function closeSettings() {
  api.setSettingsKeepOpen?.(false);
  settingsPanel.hidden = true;
  launcher.hidden = false;
  lastResizeHeight = 0;
  api.resize(BAR_HEIGHT);
  query.focus();
  runSearch();
}

document.querySelector("#open-settings").addEventListener("click", () => {
  openSettings();
});

document.querySelector("#settings-back").addEventListener("click", closeSettings);

document.querySelector("#clear-clipboard")?.addEventListener("click", async () => {
  try {
    const cleared = await api.clearClipboardHistory();
    if (cleared) document.querySelector("#settings-status").textContent = "剪贴板历史已清空";
  } catch (error) {
    document.querySelector("#settings-status").textContent = error.message || String(error);
  }
});

/* ---------- settings: every field applies as soon as it changes ---------- */
function updateHotkeyBadges(saved) {
  const hotkeyState = document.querySelector("#hotkey-state");
  hotkeyState.textContent = saved.registeredHotkey
    ? `快捷键已启用 · ${saved.registeredHotkey}`
    : "快捷键注册失败";
  hotkeyState.className = `health-badge ${saved.registeredHotkey ? "ok" : "warn"}`;
  const screenshotHotkeyState = document.querySelector("#screenshot-hotkey-state");
  screenshotHotkeyState.textContent = saved.registeredScreenshotHotkey
    ? `截图快捷键已启用 · ${saved.registeredScreenshotHotkey}`
    : "截图快捷键注册失败";
  screenshotHotkeyState.className = `health-badge ${saved.registeredScreenshotHotkey ? "ok" : "warn"}`;
  const topmostHotkeyState = document.querySelector("#topmost-hotkey-state");
  topmostHotkeyState.textContent = saved.registeredTopmostHotkey
    ? `置顶快捷键已启用 · ${saved.registeredTopmostHotkey}`
    : "置顶快捷键注册失败";
  topmostHotkeyState.className = `health-badge ${saved.registeredTopmostHotkey ? "ok" : "warn"}`;
  updateClipboardBadge(saved);
  updateSuperPanelBadge(saved);
}

function updateSuperPanelBadge(saved) {
  const badge = document.querySelector("#super-panel-hotkey-state");
  if (!badge) return;
  if (!saved.superPanelHotkey) {
    badge.textContent = "超级面板未绑定快捷键";
    badge.className = "health-badge";
    return;
  }
  badge.textContent = saved.registeredSuperPanelHotkey
    ? `超级面板快捷键已启用 · ${saved.registeredSuperPanelHotkey}`
    : "超级面板快捷键注册失败（可能被占用或输入服务未就绪）";
  badge.className = `health-badge ${saved.registeredSuperPanelHotkey ? "ok" : "warn"}`;
}

function updateRightLongPressSlider(milliseconds) {
  const value = Math.min(5000, Math.max(1000, Number(milliseconds) || 2000));
  const slider = document.querySelector("#right-long-press-ms");
  const label = document.querySelector("#right-long-press-value");
  if (slider) slider.value = String(value);
  if (label) label.textContent = `${value / 1000} 秒`;
}

function updateClipboardBadge(saved) {
  const badge = document.querySelector("#clipboard-hotkey-state");
  if (!badge) return;
  if (!saved.clipboardEnabled) {
    badge.textContent = "剪贴板历史已关闭";
    badge.className = "health-badge";
  } else if (!saved.clipboardHotkey) {
    badge.textContent = "未设置快捷键 · 输入“剪贴板 ”打开";
    badge.className = "health-badge";
  } else {
    badge.textContent = saved.registeredClipboardHotkey
      ? `剪贴板快捷键已启用 · ${saved.registeredClipboardHotkey}`
      : "剪贴板快捷键注册失败（可能被其他程序占用）";
    badge.className = `health-badge ${saved.registeredClipboardHotkey ? "ok" : "warn"}`;
  }
}

async function applySettingChange(patch) {
  const status = document.querySelector("#settings-status");
  try {
    const saved = await api.updateSettings(patch);
    updateHotkeyBadges(saved);
    // Show the normalized value (trimmed, clamped) the store actually kept.
    document.querySelector("#hotkey").value = saved.hotkey;
    document.querySelector("#screenshot-hotkey").value = saved.screenshotHotkey || "";
    document.querySelector("#topmost-hotkey").value = saved.topmostHotkey || "";
    document.querySelector("#long-press").value = saved.longPressMs;
    document.querySelector("#launch-at-login").checked = saved.launchAtLogin;
    document.querySelector("#translation-enabled").checked = saved.translationEnabled;
    document.querySelector("#record-quality").value = saved.recordQuality || "high";
    document.querySelector("#ffmpeg-path").value = saved.ffmpegPath || "";
    document.querySelector("#clipboard-enabled").checked = saved.clipboardEnabled !== false;
    document.querySelector("#clipboard-hotkey").value = saved.clipboardHotkey || "";
    document.querySelector("#super-panel-hotkey").value = saved.superPanelHotkey || "";
    document.querySelector("#right-long-press").checked = saved.rightLongPressSuperPanel === true;
    updateRightLongPressSlider(saved.rightLongPressMs);
    // On a conflict nothing was saved and the fields above show the old values.
    status.textContent = saved.hotkeyConflict ? `未保存：${saved.hotkeyConflict}` : "已自动保存";
  } catch (error) {
    status.textContent = error.message || String(error);
  }
}

const settingFields = [
  ["#hotkey", (el) => ({ hotkey: el.value })],
  ["#screenshot-hotkey", (el) => ({ screenshotHotkey: el.value })],
  ["#topmost-hotkey", (el) => ({ topmostHotkey: el.value })],
  ["#launch-at-login", (el) => ({ launchAtLogin: el.checked })],
  ["#translation-enabled", (el) => ({ translationEnabled: el.checked })],
  ["#long-press", (el) => ({ longPressMs: Number(el.value) })],
  ["#translation-provider", (el) => ({ translation: { provider: el.value } })],
  ["#translation-endpoint", (el) => ({ translation: { endpoint: el.value } })],
  ["#translation-key", (el) => ({ translation: { apiKey: el.value } })],
  ["#record-quality", (el) => ({ recordQuality: el.value })],
  ["#ffmpeg-path", (el) => ({ ffmpegPath: el.value })],
  ["#clipboard-enabled", (el) => ({ clipboardEnabled: el.checked })],
  ["#clipboard-hotkey", (el) => ({ clipboardHotkey: el.value })],
  ["#super-panel-hotkey", (el) => ({ superPanelHotkey: el.value })],
  ["#right-long-press", (el) => ({ rightLongPressSuperPanel: el.checked })],
  ["#right-long-press-ms", (el) => ({ rightLongPressMs: Number(el.value) })],
  [
    "#process-blacklist",
    (el) => ({
      processBlacklist: el.value
        .split(/\r?\n/)
        .map((item) => item.trim())
        .filter(Boolean),
    }),
  ],
];
for (const [selector, toPatch] of settingFields) {
  const element = document.querySelector(selector);
  // "change" fires for checkboxes/selects immediately and for text fields on
  // blur or Enter, so a half-typed hotkey is never registered.
  element?.addEventListener("change", () => void applySettingChange(toPatch(element)));
}
document.querySelector("#right-long-press-ms")?.addEventListener("input", (event) => {
  updateRightLongPressSlider(event.currentTarget.value);
});
for (const selector of ["#hotkey", "#screenshot-hotkey", "#topmost-hotkey", "#clipboard-hotkey", "#super-panel-hotkey", "#translation-endpoint", "#translation-key", "#long-press", "#ffmpeg-path"]) {
  document.querySelector(selector)?.addEventListener("keydown", (event) => {
    if (event.key === "Enter") event.currentTarget.blur();
  });
}

document.querySelector("#browse-ffmpeg")?.addEventListener("click", async () => {
  const status = document.querySelector("#settings-status");
  if (!api || typeof api.pickFfmpegPath !== "function") {
    status.textContent = "当前版本不支持浏览选择，请直接输入路径";
    return;
  }
  try {
    const picked = await api.pickFfmpegPath();
    if (!picked) return;
    document.querySelector("#ffmpeg-path").value = picked;
    await applySettingChange({ ffmpegPath: picked });
  } catch (error) {
    status.textContent = error.message || String(error);
  }
});

document.querySelector("#add-plugin").addEventListener("click", async () => {
  try {
    const added = await api.addPluginDirectory();
    await loadPlugins();
    if (added) {
      document.querySelector("#settings-status").textContent = "已添加插件目录";
    }
  } catch (error) {
    document.querySelector("#settings-status").textContent = error.message || String(error);
  }
});
document.querySelector("#install-plugin").addEventListener("click", async () => {
  try {
    const installed = await api.installPluginPackage();
    await loadPlugins();
    if (installed) {
      document.querySelector("#settings-status").textContent =
        `已安装：${installed.pluginName} ${installed.version}`;
    }
  } catch (error) {
    document.querySelector("#settings-status").textContent = error.message || String(error);
  }
});
document.querySelector("#refresh-plugins").addEventListener("click", async () => {
  try {
    const report = await api.refresh();
    await loadPlugins();
    document.querySelector("#settings-status").textContent = `插件已刷新：${report.plugins} 个插件`;
  } catch (error) {
    document.querySelector("#settings-status").textContent = error.message || String(error);
  }
});
document.querySelector("#plugin-search").addEventListener("input", renderPluginGrid);
for (const button of document.querySelectorAll(".nav-item[data-page]")) {
  button.addEventListener("click", () => showHubPage(button.dataset.page));
}
for (const button of document.querySelectorAll("[data-goto-page]")) {
  button.addEventListener("click", () => showHubPage(button.dataset.gotoPage));
}
document.querySelector("#add-item").addEventListener("click", async () => {
  try {
    const result = await api.addCustomItem();
    await loadCustomItems();
    reportCustomItemResult(result, "应用");
  } catch (error) {
    document.querySelector("#settings-status").textContent = error.message || String(error);
  }
});
document.querySelector("#add-directory").addEventListener("click", async () => {
  try {
    const result = await api.addCustomDirectory();
    await loadCustomItems();
    reportCustomItemResult(result, "目录");
  } catch (error) {
    document.querySelector("#settings-status").textContent = error.message || String(error);
  }
});
document.querySelector("#refresh-index").addEventListener("click", async () => {
  const report = await api.refresh();
  await loadCustomItems();
  document.querySelector("#settings-status").textContent = `索引已刷新：${report.applications} 个应用，${report.plugins} 个插件`;
});
document.querySelector("#clear-usage").addEventListener("click", async () => {
  try {
    await api.clearUsage();
    document.querySelector("#settings-status").textContent = "使用统计已清空";
  } catch (error) {
    document.querySelector("#settings-status").textContent = error.message || String(error);
  }
});
document.querySelector("#reset-position").addEventListener("click", async () => {
  try {
    const result = await api.resetPosition();
    if (result && result.ok) {
      document.querySelector("#settings-status").textContent = "窗口位置已还原";
      showToast("窗口位置已还原");
    }
  } catch (error) {
    document.querySelector("#settings-status").textContent = error.message || String(error);
  }
});

/* ---------- 检查更新 ---------- */
// 当前可下载的更新信息（来自 updater:check），下载完成后标记 ready。
let pendingUpdate = null;
let updateDownloaded = false;
let updateBusy = false;

function setUpdateStatus(message, isError) {
  const node = document.querySelector("#update-status");
  if (!node) return;
  node.textContent = message || "";
  node.classList.toggle("is-error", Boolean(isError));
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return "";
  const mb = bytes / (1024 * 1024);
  return `${mb.toFixed(1)} MB`;
}

function setUpdateProgress(received, total) {
  const wrap = document.querySelector("#update-progress");
  const bar = document.querySelector("#update-progress-bar");
  const label = document.querySelector("#update-progress-label");
  if (!wrap || !bar || !label) return;
  wrap.hidden = false;
  if (total > 0) {
    const percent = Math.min(100, Math.max(0, Math.round((received / total) * 100)));
    bar.style.width = `${percent}%`;
    label.textContent = `${percent}%`;
  } else {
    // 没有 Content-Length 时只显示已下载大小。
    bar.style.width = "100%";
    label.textContent = formatBytes(received) || "下载中";
  }
}

function resetUpdateProgress() {
  const wrap = document.querySelector("#update-progress");
  const bar = document.querySelector("#update-progress-bar");
  const label = document.querySelector("#update-progress-label");
  if (wrap) wrap.hidden = true;
  if (bar) bar.style.width = "0%";
  if (label) label.textContent = "0%";
}

// 使用 textContent 渲染更新说明，避免 release body 中的 HTML 注入。
function renderUpdateAvailable(info) {
  pendingUpdate = info;
  updateDownloaded = false;
  const result = document.querySelector("#update-result");
  const latest = document.querySelector("#update-latest");
  const published = document.querySelector("#update-published");
  const notes = document.querySelector("#update-notes");
  const warning = document.querySelector("#update-digest-warning");
  const downloadButton = document.querySelector("#update-download");

  if (result) result.hidden = false;
  if (latest) {
    const sizeText = formatBytes(info.size);
    latest.textContent = `新版本 v${info.latest}${sizeText ? ` · ${sizeText}` : ""}`;
  }
  if (published) {
    published.textContent = info.publishedAt
      ? new Date(info.publishedAt).toLocaleDateString()
      : "";
  }
  if (notes) notes.textContent = info.notes ? info.notes.trim() : "（本次发布没有提供更新说明）";
  if (warning) warning.hidden = !info.digestMissing;
  if (downloadButton) {
    downloadButton.textContent = "下载并安装";
    downloadButton.disabled = false;
  }
  resetUpdateProgress();
}

async function checkForUpdate() {
  if (updateBusy) return;
  updateBusy = true;
  const button = document.querySelector("#check-update");
  if (button) button.disabled = true;
  setUpdateStatus("正在检查更新…", false);
  try {
    const info = await api.checkUpdate();
    if (!info || info.status === "error") {
      document.querySelector("#update-result").hidden = true;
      setUpdateStatus(info && info.message ? info.message : "检查更新失败", true);
    } else if (info.status === "latest") {
      document.querySelector("#update-result").hidden = true;
      setUpdateStatus(`已是最新版本（v${info.current}）`, false);
    } else if (info.status === "available") {
      renderUpdateAvailable(info);
      setUpdateStatus(
        info.digestMissing
          ? "发现新版本。该版本无校验摘要，下载后将跳过完整性校验。"
          : "发现新版本，可下载并安装。",
        false,
      );
    }
  } catch (error) {
    document.querySelector("#update-result").hidden = true;
    setUpdateStatus(error.message || String(error), true);
  } finally {
    updateBusy = false;
    if (button) button.disabled = false;
  }
}

async function downloadAndInstall() {
  if (updateBusy) return;
  const button = document.querySelector("#update-download");

  // 下载完成后，按钮变为“立即安装并重启”。
  if (updateDownloaded) {
    updateBusy = true;
    if (button) button.disabled = true;
    setUpdateStatus("正在启动安装程序，应用即将重启…", false);
    try {
      const result = await api.installUpdate();
      if (!result || !result.ok) {
        setUpdateStatus(result && result.message ? result.message : "安装失败", true);
        if (button) button.disabled = false;
        updateBusy = false;
      }
      // 成功时主进程会退出应用，无需进一步处理。
    } catch (error) {
      setUpdateStatus(error.message || String(error), true);
      if (button) button.disabled = false;
      updateBusy = false;
    }
    return;
  }

  if (!pendingUpdate || !pendingUpdate.downloadUrl) {
    setUpdateStatus("没有可下载的更新", true);
    return;
  }

  updateBusy = true;
  if (button) {
    button.disabled = true;
    button.textContent = "下载中…";
  }
  setUpdateStatus("正在下载更新…", false);
  resetUpdateProgress();
  setUpdateProgress(0, pendingUpdate.size || 0);

  try {
    const result = await api.downloadUpdate({
      url: pendingUpdate.downloadUrl,
      assetName: pendingUpdate.assetName,
      sha256: pendingUpdate.sha256 || null,
      version: pendingUpdate.latest,
    });
    if (!result || !result.ok) {
      setUpdateStatus(result && result.message ? result.message : "下载失败", true);
      if (button) {
        button.disabled = false;
        button.textContent = "重试下载";
      }
      updateBusy = false;
      return;
    }
    updateDownloaded = true;
    setUpdateStatus(
      result.verified
        ? "下载完成并校验通过，可立即安装。"
        : "下载完成（未校验摘要）。安装前请确认来源可信。",
      false,
    );
    if (button) {
      button.disabled = false;
      button.textContent = "立即安装并重启";
    }
  } catch (error) {
    setUpdateStatus(error.message || String(error), true);
    if (button) {
      button.disabled = false;
      button.textContent = "重试下载";
    }
  } finally {
    updateBusy = false;
  }
}

if (api && typeof api.onUpdateProgress === "function") {
  api.onUpdateProgress((progress) => {
    if (progress) setUpdateProgress(progress.received || 0, progress.total || 0);
  });
}

const checkUpdateButton = document.querySelector("#check-update");
if (checkUpdateButton) checkUpdateButton.addEventListener("click", checkForUpdate);
const updateDownloadButton = document.querySelector("#update-download");
if (updateDownloadButton) updateDownloadButton.addEventListener("click", downloadAndInstall);
const openReleaseButton = document.querySelector("#update-open-release");
if (openReleaseButton) {
  openReleaseButton.addEventListener("click", () => {
    if (api && typeof api.openReleasePage === "function") api.openReleasePage();
  });
}

/* ---------- events ---------- */
// Focus the search box once the window really is in the foreground. The focus
// IPC can still race the OS activation (e.g. when Windows Settings was in
// front), so wait a frame and, if the document has no focus yet, focus again
// on the next window focus event.
let pendingWindowFocus = null;
let caretAtEndOnFocus = false;
function focusQuery() {
  const apply = () => {
    if (!settingsPanel.hidden) return;
    query.focus();
    if (caretAtEndOnFocus) {
      query.setSelectionRange(query.value.length, query.value.length);
    } else {
      query.select();
    }
  };
  if (pendingWindowFocus) {
    window.removeEventListener("focus", pendingWindowFocus);
    pendingWindowFocus = null;
  }
  requestAnimationFrame(() => {
    apply();
    if (document.hasFocus()) return;
    pendingWindowFocus = () => {
      pendingWindowFocus = null;
      apply();
    };
    window.addEventListener("focus", pendingWindowFocus, { once: true });
  });
}
api.onFocus((point) => {
  if (!settingsPanel.hidden) return;
  closeContextMenu();
  void api.getSettings().then((settings) => setBindings(settings.shortcutBindings)).catch(() => undefined);
  // The main process passes the current cursor point in screen coordinates.
  // Seeding the baseline here means the first real mouse movement can select a
  // row, while synthetic moves caused by showing/moving the window cannot.
  pointerX = point && Number.isFinite(point.x) ? point.x : -1;
  pointerY = point && Number.isFinite(point.y) ? point.y : -1;
  hoverOriginX = pointerX;
  hoverOriginY = pointerY;
  hoverArmed = false;
  focusQuery();
  // Startup race recovery: if the first search/resize were lost (IPC handlers
  // not yet registered when the window loaded), run the search once here.
  if (!hasSearched) {
    lastResizeHeight = 0;
    runSearch();
    return;
  }
  // Blur hides the compact launcher and pauses indexing polls. If it is opened
  // again while the status row is still visible, resume the pending query so a
  // completed Everything index replaces the status automatically.
  if (
    matches.some((match) => match.action === "file-indexing") &&
    isFileModeInput({ type: "text", data: query.value })
  ) {
    runSearch({ type: "text", data: query.value }, true);
    return;
  }
  // An empty box re-reads the home page so actions for a fresh copy appear
  // (and stale ones go away). Other views stay as they were.
  if (!query.value && fileTagPaths.length === 0) {
    runSearch();
    return;
  }
  // Do not re-run the search on every focus; the existing view stays.
});
api.onOpenSettings((page) => openSettings(page));
// The clipboard hotkey opens the launcher straight into clipboard mode.
api.onSetQuery((text) => {
  if (!settingsPanel.hidden) closeSettings();
  clearPlainTextPasteContext();
  clearFileTags();
  query.value = text;
  // The focus that follows the summon must not select the prefix, or typing
  // would replace it.
  caretAtEndOnFocus = true;
  runSearch();
  focusQuery();
});
api.onIndexUpdated(() => {
  // Share the typed-search single-flight gate. An index rebuild arriving while
  // the user types must not add another stale search beside the pending latest.
  if (!launcher.hidden) void runTypedSearch();
});
if (typeof api.onIconsUpdated === "function") {
  api.onIconsUpdated((updates) => applyIconUpdates(updates));
}

/* ---------- theme ---------- */
const themeChoices = document.querySelector("#theme-choices");
if (themeChoices) {
  themeChoices.addEventListener("click", async (event) => {
    const button = event.target.closest("[data-theme-choice]");
    if (!button || !themeChoices.contains(button)) return;
    const theme = normalizeTheme(button.dataset.themeChoice);
    // Apply immediately for instant preview, then persist.
    applyTheme(theme);
    try {
      await api.updateSettings({ theme });
    } catch (error) {
      showToast(error.message || String(error));
    }
  });
}

/* ---------- panel transparency ---------- */
const transparencySlider = document.querySelector("#panel-transparency");
if (transparencySlider) {
  transparencySlider.addEventListener("input", () => {
    applyPanelTransparency(transparencySlider.value);
  });
  transparencySlider.addEventListener("change", async () => {
    const panelTransparency = normalizePanelTransparency(transparencySlider.value);
    applyPanelTransparency(panelTransparency);
    try {
      await api.updateSettings({ panelTransparency });
    } catch (error) {
      showToast(error.message || String(error));
    }
  });
}

/* ---------- window drag setting ---------- */
const dragChoices = document.querySelector("#window-drag-choices");
if (dragChoices) {
  dragChoices.addEventListener("click", async (event) => {
    const button = event.target.closest("[data-drag-choice]");
    if (!button || !dragChoices.contains(button)) return;
    const enabled = button.dataset.dragChoice === "enabled";
    applyWindowDragSetting(enabled);
    try {
      await api.updateSettings({ windowDragEnabled: enabled });
    } catch (error) {
      showToast(error.message || String(error));
    }
  });
}

/* ---------- startup ---------- */
query.focus();
runSearch();

// Fetch the authoritative theme/drag preference; keep cached/default values on failure.
if (api && typeof api.getSettings === "function") {
  api
    .getSettings()
    .then((settings) => {
      if (settings && settings.theme) applyTheme(settings.theme);
      if (settings) {
        applyWindowDragSetting(settings.windowDragEnabled);
        applyPanelTransparency(settings.panelTransparency);
      }
    })
    .catch(() => {
      // Keep the cached theme; do not surface an error.
    });
}
