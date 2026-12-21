"use strict";

const canvas = $("scale");
const ctx = canvas.getContext("2d");
let scaleFactor = window.devicePixelRatio || 1;
// "dip" shows CSS / Windows logical pixels, "physical" multiplies by the display scale.
let unit = "dip";
let mark = null;

function vertical() {
  return window.innerHeight > window.innerWidth;
}

function cssVar(name) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

function draw() {
  const dpr = window.devicePixelRatio || 1;
  const w = window.innerWidth;
  const h = window.innerHeight;
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(h * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  const isVertical = vertical();
  document.body.classList.toggle("vertical", isVertical);
  const length = isVertical ? h : w;
  const factor = unit === "physical" ? scaleFactor : 1;
  ctx.strokeStyle = cssVar("--text");
  ctx.fillStyle = cssVar("--text");
  ctx.lineWidth = 1;
  ctx.font = "10px Segoe UI, sans-serif";
  ctx.textBaseline = "top";
  // Tick every 2 logical units (or physical units), label every 50 / 100.
  const minor = 2;
  const steps = Math.floor((length * factor) / minor);
  ctx.beginPath();
  for (let i = 0; i <= steps; i += 1) {
    const value = i * minor;
    const pos = Math.round(value / factor) + 0.5;
    const size = value % 100 === 0 ? 18 : value % 50 === 0 ? 13 : value % 10 === 0 ? 8 : 4;
    if (isVertical) {
      ctx.moveTo(0, pos);
      ctx.lineTo(size, pos);
    } else {
      ctx.moveTo(pos, 0);
      ctx.lineTo(pos, size);
    }
    if (value % 100 === 0 && value > 0) {
      if (isVertical) ctx.fillText(String(value), 21, pos - 5);
      else ctx.fillText(String(value), pos + 2, 18);
    }
  }
  ctx.stroke();
  if (mark !== null) {
    ctx.strokeStyle = cssVar("--bad");
    ctx.beginPath();
    if (isVertical) {
      ctx.moveTo(0, mark + 0.5);
      ctx.lineTo(w, mark + 0.5);
    } else {
      ctx.moveTo(mark + 0.5, 0);
      ctx.lineTo(mark + 0.5, h);
    }
    ctx.stroke();
  }
  $("unit").textContent = unit === "physical" ? "物理" : "px";
  if (mark === null) $("readout").textContent = `${Math.round(length * factor)}`;
}

function updateMark(event) {
  mark = vertical() ? event.clientY : event.clientX;
  const factor = unit === "physical" ? scaleFactor : 1;
  $("readout").textContent = `${Math.round(mark * factor)}`;
  draw();
}

document.addEventListener("mousemove", updateMark);
document.addEventListener("mouseleave", () => {
  mark = null;
  draw();
});

async function refreshInfo() {
  try {
    const info = await tool.invoke("info");
    scaleFactor = info.scaleFactor || scaleFactor;
  } catch {
    // keep the renderer's devicePixelRatio
  }
  draw();
}

$("unit").addEventListener("click", () => {
  unit = unit === "dip" ? "physical" : "dip";
  draw();
});
$("rotate").addEventListener("click", () => void tool.invoke("rotate"));
$("close").addEventListener("click", () => tool.close());
window.addEventListener("resize", () => void refreshInfo());
window.addEventListener("keydown", (event) => {
  if (event.key === "r" || event.key === "R") void tool.invoke("rotate");
  const step = event.shiftKey ? 10 : 1;
  const moves = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
  if (moves[event.key]) {
    event.preventDefault();
    if (event.ctrlKey) {
      const grow = { ArrowLeft: -step * 10, ArrowUp: -step * 10, ArrowRight: step * 10, ArrowDown: step * 10 }[event.key];
      void tool.invoke("grow", { delta: grow });
      return;
    }
    void tool.invoke("nudge", { dx: moves[event.key][0], dy: moves[event.key][1] });
  }
});

tool.onTheme(() => draw());
tool.onState((state) => {
  applyTheme(state.theme);
  void refreshInfo();
});
draw();
