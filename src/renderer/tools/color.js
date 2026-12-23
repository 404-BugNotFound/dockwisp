"use strict";

let current = { r: 60, g: 120, b: 230 };
let formats = { hex: "#3C78E6", rgb: "rgb(60, 120, 230)", hsl: "hsl(219, 78%, 57%)" };
let copyFormat = "hex";
let history = [];

function parseHex(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex);
  if (!m) return null;
  const n = parseInt(m[1], 16);
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
}

// Same rule as src/core/color-format.ts readableTextColor.
function prefersDarkText({ r, g, b }) {
  const linear = (value) => {
    const v = value / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  const luminance = 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
  return (luminance + 0.05) / 0.05 >= 1.05 / (luminance + 0.05);
}

async function setColor(color, note) {
  current = color;
  formats = await tool.invoke("formats", color);
  const hero = $("hero");
  const dark = prefersDarkText(color);
  hero.style.background = formats.hex;
  hero.style.color = dark ? "#1d1f27" : "#ffffff";
  hero.classList.toggle("on-light", dark);
  $("hero-hex").textContent = formats.hex;
  if (note !== undefined) $("hero-note").textContent = note;
  $("native").value = formats.hex.toLowerCase();
  $("hex").textContent = formats.hex;
  $("rgb").textContent = formats.rgb;
  $("hsl").textContent = formats.hsl;
  renderHistory();
}

function renderCopyFormat() {
  for (const row of document.querySelectorAll(".format")) {
    const button = row.querySelector(".format-default");
    const selected = row.dataset.key === copyFormat;
    button.setAttribute("aria-pressed", selected ? "true" : "false");
    button.textContent = selected ? "单击取色默认" : "设为默认";
  }
}

function renderHistory() {
  const box = $("history");
  box.textContent = "";
  const list = Array.isArray(history) ? history.slice(0, 16) : [];
  for (const hex of list) {
    const button = document.createElement("button");
    button.type = "button";
    button.style.background = hex;
    button.title = hex;
    if (hex === formats.hex) button.classList.add("current");
    button.addEventListener("click", async () => {
      const color = parseHex(hex);
      if (color) await setColor(color, "来自最近取色");
      void copyText(hex, hex);
    });
    box.appendChild(button);
  }
  for (let index = list.length; index < 16; index += 1) {
    const slot = document.createElement("span");
    slot.className = "slot";
    box.appendChild(slot);
  }
}

tool.onState(async (state) => {
  applyTheme(state.theme);
  if (Array.isArray(state.history)) history = state.history;
  if (typeof state.copyFormat === "string") {
    copyFormat = state.copyFormat;
    renderCopyFormat();
  }
  if (state.picked) {
    await setColor(state.picked, "刚刚从屏幕取色 · 已复制");
    const copied = formats[copyFormat] || formats.hex;
    showToast(`已复制 ${copied}`);
  } else {
    renderHistory();
  }
  if (typeof state.notice === "string" && state.notice) showToast(state.notice);
});

for (const row of document.querySelectorAll(".format")) {
  const key = row.dataset.key;
  const copy = () => {
    const value = formats[key];
    void copyText(value, value);
  };
  row.querySelector(".format-value").addEventListener("click", copy);
  row.querySelector(".format-copy").addEventListener("click", copy);
  row.querySelector(".format-default").addEventListener("click", async () => {
    copyFormat = await tool.invoke("setCopyFormat", key);
    renderCopyFormat();
    showToast(`单击取色将复制 ${key.toUpperCase()}`);
  });
}

$("native").addEventListener("input", (event) => {
  const color = parseHex(event.target.value);
  if (color) void setColor(color, "来自调色板");
});

$("pick").addEventListener("click", () => void tool.invoke("pick"));
window.addEventListener("keydown", (event) => {
  if (event.key === " " && event.target === document.body) {
    event.preventDefault();
    void tool.invoke("pick");
  }
});

renderCopyFormat();
void setColor(current);
