"use strict";

/* Shared helpers for every tool page. Loaded before the page script. */
// `tool` is the preload's window.tool. Redeclaring it at the top level throws
// "Identifier 'tool' has already been declared" and stops this whole file.
const $ = (id) => document.getElementById(id);

function applyTheme(theme) {
  document.documentElement.dataset.theme = theme === "dark" ? "dark" : "light";
}
tool.onTheme(applyTheme);

let toastTimer = null;
function showToast(message) {
  let el = $("toast");
  if (!el) {
    el = document.createElement("div");
    el.id = "toast";
    el.className = "toast";
    document.body.appendChild(el);
  }
  el.textContent = message;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (el.hidden = true), 1600);
}

async function copyText(text, label) {
  await tool.invoke("copy", String(text));
  showToast(label ? `已复制 ${label}` : "已复制");
}

function errorText(error) {
  const message = error && error.message ? error.message : String(error);
  return message.replace(/^Error invoking remote method '[^']+': (Error: )?/, "");
}

function escapeHtml(text) {
  return String(text).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

function debounce(fn, ms) {
  let timer = null;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), ms);
  };
}

window.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && !event.defaultPrevented && document.body.dataset.escClose !== "false") {
    tool.close();
  }
});

/** Pin toggle shared by tools that have a #pin button. */
function bindPinButton(button) {
  if (!button) return;
  button.addEventListener("click", async () => {
    const pinned = await tool.invoke("pin");
    button.setAttribute("aria-pressed", pinned ? "true" : "false");
    showToast(pinned ? "已置顶" : "已取消置顶");
  });
}
