"use strict";

const LOUPE = 150;
const $ = (id) => document.getElementById(id);
const canvas = $("loupe");
const context = canvas.getContext("2d");
const scratch = document.createElement("canvas");
const scratchContext = scratch.getContext("2d");

function hex2(value) {
  return value.toString(16).padStart(2, "0").toUpperCase();
}

function hexOf(color) {
  return `#${hex2(color.r)}${hex2(color.g)}${hex2(color.b)}`;
}

function drawLoupe(frame) {
  const size = frame.size;
  if (scratch.width !== size) {
    scratch.width = size;
    scratch.height = size;
  }
  const image = scratchContext.createImageData(size, size);
  const data = image.data;
  for (let index = 0, offset = 0; index < size * size; index += 1, offset += 6) {
    const value = parseInt(frame.pixels.slice(offset, offset + 6), 16);
    data[index * 4] = (value >> 16) & 255;
    data[index * 4 + 1] = (value >> 8) & 255;
    data[index * 4 + 2] = value & 255;
    data[index * 4 + 3] = 255;
  }
  scratchContext.putImageData(image, 0, 0);
  // Each sampled pixel becomes a cell of `cell` px; the grid is centered so
  // the middle pixel sits in the middle of the loupe.
  const cell = LOUPE / size;
  context.imageSmoothingEnabled = false;
  context.drawImage(scratch, 0, 0, size, size, 0, 0, LOUPE, LOUPE);
  context.strokeStyle = "rgba(0, 0, 0, 0.12)";
  context.lineWidth = 1;
  context.beginPath();
  for (let line = 1; line < size; line += 1) {
    const at = Math.round(line * cell) + 0.5;
    context.moveTo(at, 0);
    context.lineTo(at, LOUPE);
    context.moveTo(0, at);
    context.lineTo(LOUPE, at);
  }
  context.stroke();
  const middle = Math.floor(size / 2);
  const x = Math.round(middle * cell);
  const y = Math.round(middle * cell);
  const edge = Math.round((middle + 1) * cell) - x;
  context.lineWidth = 2.5;
  context.strokeStyle = "rgba(0, 0, 0, 0.6)";
  context.strokeRect(x - 1, y - 1, edge + 2, edge + 2);
  context.lineWidth = 1.5;
  context.strokeStyle = "#ffffff";
  context.strokeRect(x + 0.25, y + 0.25, edge - 0.5, edge - 0.5);
}

function showLive() {
  $("copied").hidden = true;
  $("live").hidden = false;
}

window.eyedropper.onFrame((frame) => {
  showLive();
  drawLoupe(frame);
  const hex = hexOf(frame);
  $("chip").style.background = hex;
  $("hex").textContent = hex;
  $("rgb").textContent = `${frame.r}, ${frame.g}, ${frame.b}`;
  $("zoom").textContent = `${frame.zoom}×`;
});

window.eyedropper.onCopied((copied) => {
  $("live").hidden = true;
  $("copied").hidden = false;
  $("copied-chip").style.background = hexOf(copied);
  $("copied-text").textContent = String(copied.text || hexOf(copied));
});

window.eyedropper.onLive(showLive);
