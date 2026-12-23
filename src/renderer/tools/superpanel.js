"use strict";

const HINT = "↑↓ 选择 · Enter 执行 · Esc 关闭";
const EMPTY_HINTS = {
  hotkey: "没有读取到选区。请先选中文字，或在资源管理器中选中文件，再按快捷键。",
  "long-press": "没有读取到选区。请先在目标窗口选中文字，或在资源管理器中选中文件。",
};
const EMPTY_HINT_DEFAULT = "没有读取到选区。请先在目标窗口选中文字，或在资源管理器中选中文件，再呼出超级面板。";
let actions = [];
let selected = 0;
let running = false;
let trigger = null;

function setStatus(text, bad) {
  const el = $("status");
  el.textContent = text;
  el.parentElement.classList.toggle("bad", Boolean(bad));
}

function render() {
  const list = $("list");
  list.textContent = "";
  if (actions.length === 0) {
    const empty = document.createElement("li");
    empty.className = "sp-empty";
    empty.textContent = EMPTY_HINTS[trigger] || EMPTY_HINT_DEFAULT;
    list.appendChild(empty);
    return;
  }
  actions.forEach((action, index) => {
    const item = document.createElement("li");
    item.className = "sp-item";
    item.setAttribute("role", "option");
    item.setAttribute("aria-selected", index === selected ? "true" : "false");
    const title = document.createElement("span");
    title.className = "sp-title";
    title.textContent = action.title;
    const sub = document.createElement("span");
    sub.className = "sp-sub";
    sub.textContent = action.subtitle;
    item.append(title, sub);
    item.addEventListener("mousemove", () => select(index));
    item.addEventListener("click", () => runSelected());
    list.appendChild(item);
  });
}

function select(index) {
  if (actions.length === 0 || index === selected) return;
  selected = (index + actions.length) % actions.length;
  const items = $("list").children;
  for (let i = 0; i < items.length; i += 1) items[i].setAttribute("aria-selected", i === selected ? "true" : "false");
  items[selected]?.scrollIntoView({ block: "nearest" });
}

async function runSelected() {
  const action = actions[selected];
  if (!action || running) return;
  running = true;
  setStatus("正在执行…");
  try {
    const result = await tool.invoke("run", action.id);
    if (result && result.ok) setStatus(result.message || HINT);
    else setStatus((result && result.message) || "执行失败", true);
  } catch (error) {
    setStatus(errorText(error), true);
  } finally {
    running = false;
  }
}

window.addEventListener("keydown", (event) => {
  if (event.key === "ArrowDown") {
    event.preventDefault();
    select(selected + 1);
  } else if (event.key === "ArrowUp") {
    event.preventDefault();
    select(selected - 1);
  } else if (event.key === "Home") {
    event.preventDefault();
    select(0);
  } else if (event.key === "End") {
    event.preventDefault();
    select(actions.length - 1);
  } else if (event.key === "Enter") {
    event.preventDefault();
    void runSelected();
  } else if (event.key === "Escape") {
    event.preventDefault();
    void tool.invoke("hide");
  }
});

tool.onState((state) => {
  applyTheme(state.theme);
  const model = state.model || null;
  actions = model && Array.isArray(model.actions) ? model.actions : [];
  trigger = typeof state.trigger === "string" ? state.trigger : null;
  selected = 0;
  $("label").textContent = model ? model.label : "超级面板";
  $("preview").textContent = model ? model.preview : "";
  setStatus(HINT);
  render();
  $("list").scrollTop = 0;
});
