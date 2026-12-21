"use strict";

const HASH_LENGTHS = { 32: "md5", 40: "sha1", 64: "sha256" };
const LABELS = { md5: "MD5", sha1: "SHA1", sha256: "SHA256" };

let tab = "hash";
let files = [];
// Hash results by file path.
const hashResults = new Map();
let hashing = false;
let imageResults = new Map();
let processing = false;
// Files of the hash run in flight; progress events index into it.
let hashBatch = [];

tool.onProgress((progress) => {
  if (typeof progress.total === "number") {
    $("status").textContent = `处理中 ${progress.index}/${progress.total}`;
    return;
  }
  if (typeof progress.read !== "number") return;
  const file = hashBatch[progress.index];
  const current = file && hashResults.get(file);
  if (current && current.pending) {
    current.read = progress.read;
    current.size = progress.size;
    if (tab === "hash") renderHash();
  }
});

function baseName(file) {
  return file.split(/[\\/]/).pop();
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes / 1024;
  let index = 0;
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024;
    index += 1;
  }
  return `${value >= 100 ? value.toFixed(0) : value.toFixed(1)} ${units[index]}`;
}

function normalizeHash(text) {
  const value = text.trim().replace(/^(md5|sha-?1|sha-?256)\s*[:=]\s*/i, "").replace(/[\s:-]/g, "").toLowerCase();
  return /^[0-9a-f]+$/.test(value) ? value : "";
}

function setTab(next) {
  tab = next;
  $("tabHash").setAttribute("aria-pressed", tab === "hash" ? "true" : "false");
  $("tabImage").setAttribute("aria-pressed", tab === "image" ? "true" : "false");
  $("hashView").hidden = tab !== "hash";
  $("imageView").hidden = tab !== "image";
  render();
}

function isImage(file) {
  return /\.(jpe?g|jfif|png|webp|avif)$/i.test(file);
}

function addFiles(list) {
  const seen = new Set(files.map((file) => file.toLowerCase()));
  const added = [];
  for (const file of list) {
    if (!file || seen.has(file.toLowerCase())) continue;
    seen.add(file.toLowerCase());
    files.push(file);
    added.push(file);
  }
  render();
  if (tab === "hash" && added.length) void runHash();
  return added.length;
}

/* ------------------------------ 哈希 ------------------------------ */

function renderHash() {
  const box = $("hashList");
  box.textContent = "";
  const expected = normalizeHash($("expected").value);
  const algorithm = HASH_LENGTHS[expected.length] || null;
  let matched = 0;
  if (!files.length) {
    const empty = document.createElement("div");
    empty.className = "empty";
    empty.textContent = "把文件拖到这里，或点击「添加文件」，计算 MD5 / SHA1 / SHA256";
    box.appendChild(empty);
  }
  for (const file of files) {
    const result = hashResults.get(file);
    const item = document.createElement("div");
    item.className = "hash-item";
    const head = document.createElement("div");
    head.className = "hash-head";
    const name = document.createElement("span");
    name.className = "hash-name";
    name.textContent = baseName(file);
    name.title = file;
    const size = document.createElement("span");
    size.className = "hash-size";
    size.textContent = result && result.size ? formatBytes(result.size) : "";
    head.append(name, size);
    item.appendChild(head);
    if (!result || result.pending) {
      const bar = document.createElement("div");
      bar.className = "progress";
      const fill = document.createElement("div");
      fill.style.width = result && result.size ? `${Math.round((result.read / result.size) * 100)}%` : "0";
      bar.appendChild(fill);
      item.appendChild(bar);
    } else if (result.error) {
      const error = document.createElement("div");
      error.className = "bad";
      error.textContent = result.error;
      item.appendChild(error);
    } else {
      for (const key of ["md5", "sha1", "sha256"]) {
        const row = document.createElement("div");
        row.className = "hash-row";
        if (algorithm === key) {
          const ok = result.hashes[key] === expected;
          row.classList.add(ok ? "match" : "mismatch");
          if (ok) matched += 1;
        }
        const label = document.createElement("span");
        label.className = "label";
        label.textContent = LABELS[key];
        const value = document.createElement("span");
        value.className = "value";
        value.textContent = result.hashes[key];
        const copy = document.createElement("button");
        copy.type = "button";
        copy.className = "soft-button";
        copy.textContent = "复制";
        copy.addEventListener("click", () => copyText(result.hashes[key], LABELS[key]));
        row.append(label, value, copy);
        item.appendChild(row);
      }
    }
    box.appendChild(item);
  }
  const compare = $("compare");
  compare.className = "compare";
  if (!$("expected").value.trim()) compare.textContent = "";
  else if (!algorithm) {
    compare.textContent = "不是有效的哈希值";
    compare.classList.add("bad");
  } else if (matched) {
    compare.textContent = `✓ ${LABELS[algorithm]} 一致`;
    compare.classList.add("ok");
  } else if ([...hashResults.values()].some((item) => item.hashes)) {
    compare.textContent = `✗ ${LABELS[algorithm]} 不一致`;
    compare.classList.add("bad");
  } else compare.textContent = "";
}

async function runHash() {
  const pending = files.filter((file) => !hashResults.has(file) || hashResults.get(file).error);
  if (!pending.length || hashing) return;
  hashing = true;
  for (const file of pending) hashResults.set(file, { pending: true, read: 0, size: 0 });
  renderHash();
  $("status").textContent = `正在计算 ${pending.length} 个文件…`;
  hashBatch = pending;
  try {
    const results = await tool.invoke("hash", pending);
    for (const result of results) hashResults.set(result.file, result);
    $("status").textContent = `已计算 ${results.length} 个文件`;
  } catch (error) {
    $("status").textContent = errorText(error);
  } finally {
    for (const file of pending) if (hashResults.get(file)?.pending) hashResults.delete(file);
    hashing = false;
    renderHash();
    // Files added while hashing.
    if (files.some((file) => !hashResults.has(file))) void runHash();
  }
}

/* ------------------------------ 图片 ------------------------------ */

function sizeChange(before, after) {
  if (!before) return `${formatBytes(after)}`;
  const percent = Math.round(((after - before) / before) * 100);
  return `${formatBytes(before)} → ${formatBytes(after)}（${percent > 0 ? "+" : ""}${percent}%）`;
}

function renderImages() {
  const body = $("imageRows");
  body.textContent = "";
  const images = files.filter(isImage);
  for (const file of images) {
    const result = imageResults.get(file);
    const tr = document.createElement("tr");
    const name = document.createElement("td");
    name.className = "file";
    name.textContent = baseName(file);
    name.title = file;
    const size = document.createElement("td");
    size.className = "size";
    const ops = document.createElement("td");
    ops.className = "ops";
    if (!result) size.textContent = processing ? "等待中" : "";
    else if (result.error) {
      size.textContent = result.error;
      size.classList.add("bad");
    } else if (result.skippedLarger) {
      size.textContent = `已是最优，未写出（${sizeChange(result.before, result.after)}）`;
      size.classList.add("muted");
    } else {
      size.textContent = `${sizeChange(result.before, result.after)} · ${result.width}×${result.height}`;
      size.classList.add(result.after < result.before ? "ok" : "muted");
      const reveal = document.createElement("button");
      reveal.type = "button";
      reveal.className = "soft-button";
      reveal.textContent = "定位";
      reveal.addEventListener("click", () => void tool.invoke("reveal", result.output));
      ops.appendChild(reveal);
    }
    tr.append(name, size, ops);
    body.appendChild(tr);
  }
  if (!images.length) {
    const tr = document.createElement("tr");
    const td = document.createElement("td");
    td.colSpan = 3;
    td.className = "empty";
    td.textContent = files.length ? "列表里没有支持的图片（JPG / PNG / WebP / AVIF）" : "把图片拖到这里，或点击「添加文件」";
    tr.appendChild(td);
    body.appendChild(tr);
  }
  $("runImages").disabled = processing || images.length === 0;
}

function updateResizeFields() {
  const mode = $("resizeMode").value;
  $("resizeValueRow").hidden = !["percent", "width", "height"].includes(mode);
  $("resizeFitRow").hidden = mode !== "fit";
  $("enlargeRow").hidden = mode === "none";
  $("resizeUnit").textContent = mode === "percent" ? "%" : "px";
  if (mode === "percent" && Number($("resizeValue").value) > 400) $("resizeValue").value = "50";
  if ((mode === "width" || mode === "height") && Number($("resizeValue").value) < 16) $("resizeValue").value = "1280";
}

async function runImages() {
  const images = files.filter(isImage);
  if (!images.length) return;
  processing = true;
  imageResults = new Map();
  renderImages();
  try {
    const results = await tool.invoke("images", {
      files: images,
      quality: Number($("quality").value),
      format: $("format").value || null,
      stripMetadata: $("strip").checked,
      resize: {
        mode: $("resizeMode").value,
        value: Number($("resizeValue").value),
        maxWidth: Number($("maxWidth").value),
        maxHeight: Number($("maxHeight").value),
        enlarge: $("enlarge").checked,
      },
    });
    for (const result of results) imageResults.set(result.input, result);
    const done = results.filter((item) => item.output).length;
    const saved = results.reduce((sum, item) => sum + (item.output ? item.before - item.after : 0), 0);
    $("status").textContent = `完成 ${done} 张${saved > 0 ? `，共节省 ${formatBytes(saved)}` : ""}`;
  } catch (error) {
    $("status").textContent = errorText(error);
  } finally {
    processing = false;
    renderImages();
  }
}

function render() {
  if (tab === "hash") renderHash();
  else renderImages();
}

$("tabHash").addEventListener("click", () => {
  setTab("hash");
  void runHash();
});
$("tabImage").addEventListener("click", () => setTab("image"));
$("addFiles").addEventListener("click", async () => {
  addFiles(await tool.invoke("pickFiles", tab === "image" ? "images" : "all"));
});
$("clearFiles").addEventListener("click", () => {
  if (hashing) void tool.invoke("cancelHash");
  files = [];
  hashResults.clear();
  imageResults = new Map();
  $("status").textContent = "";
  render();
});
$("expected").addEventListener("input", renderHash);
$("quality").addEventListener("input", () => {
  $("qualityValue").textContent = $("quality").value;
});
$("resizeMode").addEventListener("change", updateResizeFields);
$("runImages").addEventListener("click", () => void runImages());

let dragDepth = 0;
document.addEventListener("dragenter", (event) => {
  event.preventDefault();
  dragDepth += 1;
  document.body.classList.add("dragging");
});
document.addEventListener("dragover", (event) => event.preventDefault());
document.addEventListener("dragleave", () => {
  dragDepth = Math.max(0, dragDepth - 1);
  if (!dragDepth) document.body.classList.remove("dragging");
});
document.addEventListener("drop", (event) => {
  event.preventDefault();
  dragDepth = 0;
  document.body.classList.remove("dragging");
  const added = addFiles(tool.pathsForFiles([...(event.dataTransfer?.files ?? [])]));
  if (added) showToast(`添加了 ${added} 个文件`);
});

tool.onState((state) => {
  applyTheme(state.theme);
  setTab(state.tab === "image" ? "image" : "hash");
  if (Array.isArray(state.files) && state.files.length) addFiles(state.files);
});

updateResizeFields();
render();
