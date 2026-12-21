"use strict";

let notes = [];

function title(text) {
  const line = String(text)
    .split(/\r?\n/)
    .map((item) => item.replace(/^\s*\[[ xX]\]\s*/, "").trim())
    .find(Boolean);
  return line ? line.slice(0, 40) : "空白便签";
}

function progress(text) {
  let done = 0;
  let total = 0;
  for (const line of String(text).split(/\r?\n/)) {
    const match = line.match(/^\s*\[([ xX])\]/);
    if (!match) continue;
    total += 1;
    if (match[1] !== " ") done += 1;
  }
  return { done, total };
}

function formatTime(ms) {
  if (!ms) return "";
  const date = new Date(ms);
  const pad = (n) => String(n).padStart(2, "0");
  return `${date.getMonth() + 1}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function render() {
  const list = $("list");
  list.textContent = "";
  const filter = $("filter").value.trim().toLowerCase();
  const visible = notes.filter((note) => !filter || note.text.toLowerCase().includes(filter));
  if (!visible.length) {
    const empty = document.createElement("div");
    empty.className = "empty";
    empty.textContent = notes.length ? "没有匹配的便签" : "还没有便签，点击「新建」";
    list.appendChild(empty);
  }
  for (const note of visible) {
    const card = document.createElement("div");
    card.className = "note-card";
    card.dataset.color = note.color;
    card.tabIndex = 0;
    const head = document.createElement("div");
    head.className = "note-head";
    const name = document.createElement("span");
    name.className = "note-title";
    name.textContent = title(note.text);
    const meta = document.createElement("span");
    meta.className = "note-meta";
    const todo = progress(note.text);
    meta.textContent = `${note.pinned ? "📌 " : ""}${todo.total ? `${todo.done}/${todo.total} · ` : ""}${formatTime(note.updatedAt)}`;
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "icon-button";
    remove.title = "删除";
    remove.innerHTML = '<svg viewBox="0 0 24 24"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/></svg>';
    remove.addEventListener("click", async (event) => {
      event.stopPropagation();
      await tool.invoke("remove", note.id);
    });
    head.append(name, meta, remove);
    const preview = document.createElement("div");
    preview.className = "note-preview";
    preview.textContent = note.text.split(/\r?\n/).slice(1).join("\n").trim();
    card.append(head, preview);
    card.addEventListener("click", () => void tool.invoke("open", note.id));
    card.addEventListener("keydown", (event) => {
      if (event.key === "Enter") void tool.invoke("open", note.id);
    });
    list.appendChild(card);
  }
  $("status").textContent = notes.length ? `${notes.length} 张便签` : "";
}

tool.onState((state) => {
  applyTheme(state.theme);
  if (Array.isArray(state.notes)) {
    notes = state.notes;
    render();
  }
});

$("filter").addEventListener("input", render);
$("newNote").addEventListener("click", async () => {
  try {
    await tool.invoke("create", "");
  } catch (error) {
    showToast(errorText(error));
  }
});

render();
