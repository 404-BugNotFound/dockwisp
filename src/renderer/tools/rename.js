"use strict";

const RULE_FIELDS = ["find", "replace", "prefix", "suffix", "template", "extension"];
const RULE_CHECKS = ["useRegex", "caseSensitive", "changeExtension"];
const RULE_NUMBERS = ["start", "step", "pad"];

let files = [];
let preview = [];
let busy = false;
let previewToken = 0;

function rules() {
  const result = { caseMode: $("caseMode").value };
  for (const id of RULE_FIELDS) result[id] = $(id).value;
  for (const id of RULE_CHECKS) result[id] = $(id).checked;
  for (const id of RULE_NUMBERS) result[id] = Number($(id).value);
  return result;
}

function addFiles(list) {
  const seen = new Set(files.map((file) => file.toLowerCase()));
  let added = 0;
  for (const file of list) {
    if (!file || seen.has(file.toLowerCase())) continue;
    seen.add(file.toLowerCase());
    files.push(file);
    added += 1;
  }
  if (added) void refresh();
  return added;
}

function render() {
  const body = $("rows");
  body.textContent = "";
  $("empty").hidden = files.length > 0;
  let changed = 0;
  let problems = 0;
  preview.forEach((row, index) => {
    const tr = document.createElement("tr");
    const idx = document.createElement("td");
    idx.className = "idx";
    idx.textContent = String(index + 1);
    const from = document.createElement("td");
    from.className = "name";
    from.textContent = row.from;
    from.title = files[index] || "";
    const to = document.createElement("td");
    to.className = `name${row.problem ? " problem" : row.changed ? " changed" : ""}`;
    to.textContent = row.to;
    const state = document.createElement("td");
    state.className = "state";
    state.textContent = row.problem || (row.changed ? "将重命名" : "不变");
    if (row.problem) state.classList.add("bad");
    const ops = document.createElement("td");
    ops.className = "ops";
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "remove-row";
    remove.title = "从列表移除";
    remove.textContent = "×";
    remove.addEventListener("click", () => {
      files.splice(index, 1);
      void refresh();
    });
    ops.appendChild(remove);
    tr.append(idx, from, to, state, ops);
    body.appendChild(tr);
    if (row.problem && row.changed) problems += 1;
    else if (row.changed) changed += 1;
  });
  $("summary").textContent = files.length ? `${files.length} 个文件 · ${changed} 个将重命名${problems ? ` · ${problems} 个有问题` : ""}` : "";
  $("apply").disabled = busy || changed === 0;
}

async function refresh() {
  const token = ++previewToken;
  if (!files.length) {
    preview = [];
    render();
    return;
  }
  const result = await tool.invoke("preview", { files, rules: rules() });
  if (token !== previewToken) return;
  preview = result;
  render();
}
const refreshSoon = debounce(refresh, 120);

async function apply() {
  const count = preview.filter((row) => row.changed && !row.problem).length;
  if (!count || !window.confirm(`确定重命名 ${count} 个文件？`)) return;
  busy = true;
  render();
  $("status").textContent = "重命名中…";
  try {
    const result = await tool.invoke("apply", { files, rules: rules() });
    files = result.files;
    const message = `已重命名 ${result.renamed} 个文件${result.failed.length ? `，${result.failed.length} 个失败` : ""}`;
    $("status").textContent = result.failed.length ? `${message}：${result.failed.slice(0, 3).join("；")}` : message;
    showToast(message);
  } catch (error) {
    $("status").textContent = `重命名失败：${errorText(error)}`;
  } finally {
    busy = false;
    await refresh();
  }
}

for (const id of [...RULE_FIELDS, ...RULE_NUMBERS]) $(id).addEventListener("input", refreshSoon);
for (const id of [...RULE_CHECKS, "caseMode"]) $(id).addEventListener("change", refresh);
$("changeExtension").addEventListener("change", () => {
  $("extension").disabled = !$("changeExtension").checked;
});
$("addFiles").addEventListener("click", async () => {
  const picked = await tool.invoke("pickFiles");
  addFiles(picked);
});
$("clearFiles").addEventListener("click", () => {
  files = [];
  void refresh();
});
$("resetRules").addEventListener("click", () => {
  for (const id of RULE_FIELDS) $(id).value = "";
  for (const id of RULE_CHECKS) $(id).checked = false;
  $("start").value = "1";
  $("step").value = "1";
  $("pad").value = "0";
  $("caseMode").value = "keep";
  $("extension").disabled = true;
  void refresh();
});
$("apply").addEventListener("click", () => void apply());

const zone = $("dropZone");
for (const name of ["dragenter", "dragover"]) {
  document.addEventListener(name, (event) => {
    event.preventDefault();
    zone.classList.add("over");
  });
}
document.addEventListener("dragleave", (event) => {
  if (!event.relatedTarget) zone.classList.remove("over");
});
document.addEventListener("drop", (event) => {
  event.preventDefault();
  zone.classList.remove("over");
  const paths = tool.pathsForFiles([...(event.dataTransfer?.files ?? [])]);
  const added = addFiles(paths);
  if (added) showToast(`添加了 ${added} 个文件`);
});

tool.onState((state) => {
  applyTheme(state.theme);
  if (Array.isArray(state.files) && state.files.length) addFiles(state.files);
  else render();
});

render();
