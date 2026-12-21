"use strict";

const LIST_VARS = /^(path|pathext|psmodulepath|include|lib|libpath|classpath)$/i;

let scope = "user";
// Each row: { key, name, value, expand, original: {name,value,expand}|null, removed }
let rows = [];
let selectedKey = null;
let nextKey = 1;
let entryView = "list";
let busy = false;

function splitList(value) {
  return value.split(";").map((item) => item.trim()).filter(Boolean);
}

function isDirty(row) {
  if (row.removed) return row.original !== null;
  if (!row.original) return true;
  return row.name !== row.original.name || row.value !== row.original.value || row.expand !== row.original.expand;
}

function dirtyRows() {
  return rows.filter(isDirty);
}

function buildChanges() {
  const changes = [];
  for (const row of dirtyRows()) {
    if (row.original && (row.removed || row.name !== row.original.name)) {
      changes.push({ name: row.original.name, value: null });
    }
    if (!row.removed) changes.push({ name: row.name.trim(), value: row.value, expand: row.expand });
  }
  return changes;
}

function updateSaveState() {
  const count = dirtyRows().length;
  $("save").disabled = busy || count === 0;
  $("save").textContent = count ? `保存修改 (${count})` : "保存修改";
}

function renderList() {
  const box = $("varList");
  box.textContent = "";
  const filter = $("filter").value.trim().toLowerCase();
  const visible = rows.filter(
    (row) => !filter || row.name.toLowerCase().includes(filter) || row.value.toLowerCase().includes(filter),
  );
  if (visible.length === 0) {
    const empty = document.createElement("div");
    empty.className = "empty";
    empty.textContent = rows.length ? "没有匹配的变量" : "没有变量";
    box.appendChild(empty);
  }
  for (const row of visible) {
    const item = document.createElement("button");
    item.type = "button";
    item.className = `var-item${row.removed ? " removed" : ""}`;
    item.setAttribute("aria-selected", row.key === selectedKey ? "true" : "false");
    const name = document.createElement("div");
    name.className = "var-name";
    const label = document.createElement("span");
    label.textContent = row.name || "(未命名)";
    name.appendChild(label);
    if (isDirty(row)) {
      const badge = document.createElement("span");
      badge.className = `badge${row.removed ? " removed" : ""}`;
      badge.textContent = row.removed ? "将删除" : row.original ? "已修改" : "新建";
      name.appendChild(badge);
    }
    const value = document.createElement("div");
    value.className = "var-value";
    value.textContent = row.value;
    item.append(name, value);
    item.addEventListener("click", () => select(row.key));
    box.appendChild(item);
  }
  updateSaveState();
}

function selectedRow() {
  return rows.find((row) => row.key === selectedKey) || null;
}

function setEntryView(view) {
  entryView = view;
  $("viewList").setAttribute("aria-pressed", view === "list" ? "true" : "false");
  $("viewText").setAttribute("aria-pressed", view === "text" ? "true" : "false");
  const row = selectedRow();
  if (row) fillEditor(row);
}

function fillEditor(row) {
  $("editorEmpty").hidden = !!row;
  $("editor").hidden = !row;
  if (!row) return;
  $("varName").value = row.name;
  $("varExpand").checked = row.expand;
  $("deleteVar").textContent = row.removed ? "撤销删除" : "删除";
  const list = entryView === "list";
  $("varEntries").hidden = !list;
  $("varValue").hidden = list;
  $("dedupe").hidden = !list;
  const entries = splitList(row.value);
  $("varEntries").value = entries.join("\n");
  $("varValue").value = row.value;
  $("entryInfo").textContent = list ? `${entries.length} 条` : `${row.value.length} 字符`;
  for (const id of ["varName", "varExpand", "varEntries", "varValue"]) $(id).disabled = row.removed;
}

function select(key) {
  selectedKey = key;
  const row = selectedRow();
  if (row) setEntryView(LIST_VARS.test(row.name) || row.value.includes(";") ? "list" : "text");
  fillEditor(row);
  renderList();
}

function editSelected(patch) {
  const row = selectedRow();
  if (!row) return;
  Object.assign(row, patch);
  renderList();
}

async function load() {
  busy = true;
  updateSaveState();
  $("status").textContent = "读取中…";
  try {
    const result = await tool.invoke("list", scope);
    rows = result.variables.map((item) => ({
      key: nextKey++,
      name: item.name,
      value: item.value,
      expand: item.expand,
      original: { name: item.name, value: item.value, expand: item.expand },
      removed: false,
    }));
    $("status").textContent = `${rows.length} 个${scope === "system" ? "系统" : "用户"}变量`;
  } catch (error) {
    rows = [];
    $("status").textContent = `读取失败：${errorText(error)}`;
  } finally {
    busy = false;
  }
  selectedKey = null;
  fillEditor(null);
  renderList();
}

async function setScope(next) {
  if (next === scope) return;
  if (dirtyRows().length && !window.confirm("当前有未保存的修改，切换后将丢弃。继续？")) return;
  scope = next;
  $("scopeUser").setAttribute("aria-pressed", scope === "user" ? "true" : "false");
  $("scopeSystem").setAttribute("aria-pressed", scope === "system" ? "true" : "false");
  $("systemNote").hidden = scope !== "system";
  await load();
}

async function save() {
  const names = new Map();
  for (const row of rows) {
    if (row.removed) continue;
    const name = row.name.trim();
    if (!name || /=/.test(name)) {
      showToast(`变量名无效：${name || "(空)"}`);
      select(row.key);
      return;
    }
    const lower = name.toLowerCase();
    if (names.has(lower)) {
      showToast(`变量名重复：${name}`);
      select(row.key);
      return;
    }
    names.set(lower, true);
  }
  const changes = buildChanges();
  const removed = changes.filter((change) => change.value === null && !changes.some((other) => other.value !== null && other.name.toLowerCase() === change.name.toLowerCase()));
  if (removed.length && !window.confirm(`将删除 ${removed.length} 个变量：\n${removed.map((item) => item.name).join("\n")}\n\n确定保存？`)) return;
  busy = true;
  updateSaveState();
  $("status").textContent = scope === "system" ? "等待管理员授权…" : "保存中…";
  try {
    const result = await tool.invoke("apply", { scope, changes });
    showToast(result.message);
    $("status").textContent = result.message;
    busy = false;
    if (result.ok) await load();
  } catch (error) {
    $("status").textContent = `保存失败：${errorText(error)}`;
  } finally {
    busy = false;
    updateSaveState();
  }
}

$("scopeUser").addEventListener("click", () => void setScope("user"));
$("scopeSystem").addEventListener("click", () => void setScope("system"));
$("filter").addEventListener("input", renderList);
$("reload").addEventListener("click", () => {
  if (dirtyRows().length && !window.confirm("丢弃未保存的修改并重新读取？")) return;
  void load();
});
$("save").addEventListener("click", () => void save());
$("addVar").addEventListener("click", () => {
  const row = { key: nextKey++, name: "NEW_VARIABLE", value: "", expand: false, original: null, removed: false };
  rows.unshift(row);
  $("filter").value = "";
  select(row.key);
  $("varName").focus();
  $("varName").select();
});
$("deleteVar").addEventListener("click", () => {
  const row = selectedRow();
  if (!row) return;
  if (!row.original) {
    rows = rows.filter((item) => item !== row);
    selectedKey = null;
    fillEditor(null);
    renderList();
    return;
  }
  row.removed = !row.removed;
  fillEditor(row);
  renderList();
});
$("varName").addEventListener("input", (event) => editSelected({ name: event.target.value }));
$("varExpand").addEventListener("change", (event) => editSelected({ expand: event.target.checked }));
$("varEntries").addEventListener("input", (event) => {
  const entries = event.target.value.split(/\r?\n/).map((item) => item.trim()).filter(Boolean);
  $("entryInfo").textContent = `${entries.length} 条`;
  editSelected({ value: entries.join(";") });
});
$("varValue").addEventListener("input", (event) => {
  $("entryInfo").textContent = `${event.target.value.length} 字符`;
  editSelected({ value: event.target.value });
});
$("viewList").addEventListener("click", () => setEntryView("list"));
$("viewText").addEventListener("click", () => setEntryView("text"));
$("dedupe").addEventListener("click", () => {
  const row = selectedRow();
  if (!row) return;
  const seen = new Set();
  const kept = [];
  for (const item of splitList(row.value)) {
    const key = item.replace(/[\\/]+$/, "").toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    kept.push(item);
  }
  const removed = splitList(row.value).length - kept.length;
  editSelected({ value: kept.join(";") });
  fillEditor(row);
  showToast(removed ? `去掉了 ${removed} 条重复` : "没有重复条目");
});

window.addEventListener("beforeunload", (event) => {
  if (dirtyRows().length) {
    event.preventDefault();
    event.returnValue = "";
  }
});

tool.onState((state) => {
  applyTheme(state.theme);
  if (!rows.length) void load();
});
