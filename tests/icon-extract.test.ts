import assert from "node:assert/strict";
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import sharp from "sharp";
import { hasSkippedScanDirectory, isSkippedScanDirectoryName } from "../src/core/app-scan";
import { planIconExtraction, renderIconCandidate } from "../src/main/icon-extract";

/** Wrap PNG bytes in a one-entry .ico container. */
function buildIco(png: Buffer, size: number): Buffer {
  const header = Buffer.alloc(22);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(1, 4);
  header.writeUInt8(size >= 256 ? 0 : size, 6);
  header.writeUInt8(size >= 256 ? 0 : size, 7);
  header.writeUInt16LE(1, 10);
  header.writeUInt16LE(32, 12);
  header.writeUInt32LE(png.length, 14);
  header.writeUInt32LE(22, 18);
  return Buffer.concat([header, png]);
}

function decodeDataUrl(url: string): Buffer {
  const comma = url.indexOf(",");
  assert.ok(comma > 0, "expected a data URL");
  return Buffer.from(url.slice(comma + 1), "base64");
}

test("extracts and shrinks an ICO icon to a 64px PNG data URL", async () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), "dockwisp-icon-"));
  try {
    const png = await sharp({
      create: { width: 128, height: 128, channels: 4, background: { r: 30, g: 120, b: 220, alpha: 1 } },
    })
      .png()
      .toBuffer();
    const icoPath = path.join(directory, "app.ico");
    writeFileSync(icoPath, buildIco(png, 128));

    const plan = await planIconExtraction(icoPath);
    assert.ok(plan);
    assert.equal(plan.candidates.length, 1);
    assert.equal(plan.candidates[0].kind, "ico");
    assert.equal(plan.fallbackSource, icoPath);
    assert.ok(plan.fallbackKey);

    const url = await renderIconCandidate(plan.candidates[0]);
    assert.ok(url?.startsWith("data:image/png;base64,"));
    const metadata = await sharp(decodeDataUrl(url as string)).metadata();
    assert.equal(metadata.format, "png");
    assert.equal(metadata.width, 64);
    assert.equal(metadata.height, 64);

    // Updating the file mtime invalidates the cached key.
    utimesSync(icoPath, new Date(1000), new Date(1000));
    const updated = await planIconExtraction(icoPath);
    assert.ok(updated);
    assert.notEqual(updated.candidates[0].cacheKey, plan.candidates[0].cacheKey);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("renders image icons and resolves a shortcut's explicit icon file", async () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), "dockwisp-icon-"));
  try {
    const pngPath = path.join(directory, "logo.png");
    await sharp({
      create: { width: 32, height: 32, channels: 4, background: { r: 200, g: 40, b: 40, alpha: 1 } },
    })
      .png()
      .toFile(pngPath);

    const imagePlan = await planIconExtraction(pngPath);
    assert.ok(imagePlan);
    assert.equal(imagePlan.candidates[0].kind, "image");
    assert.ok(await renderIconCandidate(imagePlan.candidates[0]));

    const lnkPath = path.join(directory, "App.lnk");
    writeFileSync(lnkPath, "not a real shortcut");
    const lnkPlan = await planIconExtraction(lnkPath, { icon: pngPath, iconIndex: 0 });
    assert.ok(lnkPlan);
    assert.equal(lnkPlan.candidates[0].kind, "image");
    assert.equal(lnkPlan.candidates[0].source, pngPath);
    assert.equal(lnkPlan.fallbackSource, pngPath);
    assert.ok(await renderIconCandidate(lnkPlan.candidates[0]));

    assert.equal(await planIconExtraction(path.join(directory, "missing.exe")), null);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("app scan skips dependency, virtualenv and VCS directories", () => {
  assert.equal(isSkippedScanDirectoryName("node_modules"), true);
  assert.equal(isSkippedScanDirectoryName(".VENV"), true);
  assert.equal(isSkippedScanDirectoryName("venv"), true);
  assert.equal(isSkippedScanDirectoryName(".git"), true);
  assert.equal(isSkippedScanDirectoryName("__pycache__"), true);
  assert.equal(isSkippedScanDirectoryName("MyApps"), false);
  assert.equal(hasSkippedScanDirectory("project\\.venv\\Scripts\\tool.exe"), true);
  assert.equal(hasSkippedScanDirectory("project/node_modules/pkg/tool.exe"), true);
  assert.equal(hasSkippedScanDirectory("project/tools/tool.exe"), false);
});
