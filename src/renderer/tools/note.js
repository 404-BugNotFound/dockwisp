"use strict";

const COLORS = ["yellow", "green", "blue", "pink", "purple", "gray"];
const textEl = $("text");
let loaded = false;

function updateProgress() {
  let done = 0;
  let total = 0;
  for (const line of textEl.value.split(/\r?\n/)) {
    const match = line.match(/^\s*\[([ xX])\]/);
    if (!match) continue;
    total += 1;
    if (match[1] !== " ") done += 1;
  }
  $("progress").textContent = total ? `待办 ${done}/${total}` : "";
}

const saveSoon = debounce(() => {
  if (loaded) void tool.invoke("update", { text: textEl.value });
}, 300);

function setColor(color) {
  document.body.dataset.color = color;
  for (const button of $("colors").children) {
    button.setAttribute("aria-pressed", button.dataset.color === color ? "true" : "false");
  }
}

for (const color of COLORS) {
  const button = document.createElement("button");
  button.type = "button";
  button.dataset.color = color;
  button.title = "颜色";
  button.addEventListener("click", () => {
    setColor(color);
    void tool.invoke("update", { color });
  });
  $("colors").appendChild(button);
}

/** Toggle "[ ]" / "[x]" on the caret line, or add a "[ ] " marker when the line has none. */
function toggleTodoLine(insertIfMissing) {
  const value = textEl.value;
  const caret = textEl.selectionStart;
  const lineStart = value.lastIndexOf("\n", caret - 1) + 1;
  const lineEndRaw = value.indexOf("\n", caret);
  const lineEnd = lineEndRaw === -1 ? value.length : lineEndRaw;
  const line = value.slice(lineStart, lineEnd);
  const match = line.match(/^(\s*)\[([ xX])\]/);
  let next;
  let shift = 0;
  if (match) {
    const mark = match[2] === " " ? "x" : " ";
    next = `${match[1]}[${mark}]${line.slice(match[0].length)}`;
  } else if (insertIfMissing) {
    next = `[ ] ${line}`;
    shift = 4;
  } else {
    return false;
  }
  textEl.setRangeText(next, lineStart, lineEnd, "preserve");
  textEl.selectionStart = textEl.selectionEnd = caret + shift;
  updateProgress();
  saveSoon();
  return true;
}

textEl.addEventListener("input", () => {
  updateProgress();
  saveSoon();
});

// Clicking on the "[ ]" marker of a line toggles it.
textEl.addEventListener("click", () => {
  if (textEl.selectionStart !== textEl.selectionEnd) return;
  const value = textEl.value;
  const caret = textEl.selectionStart;
  const lineStart = value.lastIndexOf("\n", caret - 1) + 1;
  const match = value.slice(lineStart).match(/^(\s*)\[[ xX]\]/);
  if (match && caret - lineStart <= match[0].length) toggleTodoLine(false);
});

textEl.addEventListener("keydown", (event) => {
  if (event.ctrlKey && (event.key === "l" || event.key === "L")) {
    event.preventDefault();
    toggleTodoLine(true);
    return;
  }
  // Enter on a todo line continues the list; Enter on an empty todo ends it.
  if (event.key === "Enter" && !event.shiftKey && !event.ctrlKey && textEl.selectionStart === textEl.selectionEnd) {
    const value = textEl.value;
    const caret = textEl.selectionStart;
    const lineStart = value.lastIndexOf("\n", caret - 1) + 1;
    const line = value.slice(lineStart, caret);
    const match = line.match(/^(\s*)\[[ xX]\]\s?/);
    if (!match) return;
    event.preventDefault();
    if (line.trim() === match[0].trim()) {
      textEl.setRangeText("", lineStart, caret, "end");
    } else {
      textEl.setRangeText(`\n${match[1]}[ ] `, caret, caret, "end");
    }
    updateProgress();
    saveSoon();
  }
});

$("todo").addEventListener("click", () => {
  textEl.focus();
  toggleTodoLine(true);
});
$("newNote").addEventListener("click", async () => {
  try {
    await tool.invoke("create", "");
  } catch (error) {
    showToast(errorText(error));
  }
});
$("pin").addEventListener("click", async () => {
  const pinned = await tool.invoke("pin");
  $("pin").setAttribute("aria-pressed", pinned ? "true" : "false");
  $("pin").title = pinned ? "取消置顶" : "置顶";
});
$("remove").addEventListener("click", () => void tool.invoke("remove"));
$("close").addEventListener("click", async () => {
  if (loaded) await tool.invoke("update", { text: textEl.value });
  tool.close();
});

tool.onState(async (state) => {
  applyTheme(state.theme);
  const note = await tool.invoke("get");
  if (!note) {
    tool.close();
    return;
  }
  textEl.value = note.text;
  setColor(note.color);
  $("pin").setAttribute("aria-pressed", note.pinned ? "true" : "false");
  $("pin").title = note.pinned ? "取消置顶" : "置顶";
  updateProgress();
  loaded = true;
  if (!note.text) textEl.focus();
});
