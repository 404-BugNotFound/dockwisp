"use strict";

let current = { r: 60, g: 120, b: 230 };
let formats = { hex: "#3C78E6", rgb: "rgb(60, 120, 230)", hsl: "hsl(219, 78%, 57%)" };

async function setColor(color) {
  current = color;
  formats = await tool.invoke("formats", color);
  $("swatch").style.background = formats.hex;
  $("native").value = formats.hex.toLowerCase();
  $("hex").textContent = formats.hex;
  $("rgb").textContent = formats.rgb;
  $("hsl").textContent = formats.hsl;
}

function parseHex(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex);
  if (!m) return null;
  const n = parseInt(m[1], 16);
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
}

function renderHistory(list) {
  const box = $("history");
  box.textContent = "";
  if (!Array.isArray(list) || list.length === 0) {
    const empty = document.createElement("span");
    empty.className = "empty muted";
    empty.textContent = "还没有取色记录";
    box.appendChild(empty);
    return;
  }
  for (const hex of list) {
    const button = document.createElement("button");
    button.type = "button";
    button.style.background = hex;
    button.title = hex;
    button.addEventListener("click", async () => {
      const color = parseHex(hex);
      if (color) await setColor(color);
      void copyText(hex, hex);
    });
    box.appendChild(button);
  }
}

tool.onState(async (state) => {
  applyTheme(state.theme);
  renderHistory(state.history);
  if (state.picked) {
    await setColor(state.picked);
    showToast(`已复制 ${formats.hex}`);
  }
});

for (const button of document.querySelectorAll(".format")) {
  button.addEventListener("click", () => {
    const value = formats[button.dataset.key];
    void copyText(value, value);
  });
}

$("native").addEventListener("input", (event) => {
  const color = parseHex(event.target.value);
  if (color) void setColor(color);
});

$("pick").addEventListener("click", () => void tool.invoke("pick"));
window.addEventListener("keydown", (event) => {
  if (event.key === " " && event.target === document.body) {
    event.preventDefault();
    void tool.invoke("pick");
  }
});

void setColor(current);
