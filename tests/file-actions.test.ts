import assert from "node:assert/strict";
import test from "node:test";
import {
  clampQuality,
  compareHash,
  compressFormatFor,
  extensionFor,
  formatBytes,
  hashAlgorithmFor,
  normalizeHash,
  resizeTarget,
  sizeChangeText,
} from "../src/core/file-actions";

const MD5 = "d41d8cd98f00b204e9800998ecf8427e";
const SHA1 = "da39a3ee5e6b4b0d3255bfef95601890afd80709";
const SHA256 = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";

test("normalizeHash strips prefixes, separators and case", () => {
  assert.equal(normalizeHash(`  SHA256: ${SHA256.toUpperCase()} `), SHA256);
  assert.equal(normalizeHash("d4:1d:8c"), "d41d8c");
  assert.equal(normalizeHash("not a hash"), "");
});

test("hashAlgorithmFor picks the algorithm by length", () => {
  assert.equal(hashAlgorithmFor(MD5), "md5");
  assert.equal(hashAlgorithmFor(SHA1), "sha1");
  assert.equal(hashAlgorithmFor(SHA256), "sha256");
  assert.equal(hashAlgorithmFor("abc"), null);
});

test("compareHash reports match / mismatch / unknown / empty", () => {
  const hashes = { md5: MD5, sha1: SHA1, sha256: SHA256 };
  assert.deepEqual(compareHash(MD5.toUpperCase(), hashes), { result: "match", algorithm: "md5" });
  assert.deepEqual(compareHash("0".repeat(40), hashes), { result: "mismatch", algorithm: "sha1" });
  assert.deepEqual(compareHash("xyz", hashes), { result: "unknown", algorithm: null });
  assert.deepEqual(compareHash("  ", hashes), { result: "empty", algorithm: null });
});

test("resizeTarget keeps aspect ratio and does not enlarge by default", () => {
  const size = { width: 4000, height: 3000 };
  assert.deepEqual(resizeTarget(size, { mode: "percent", value: 50 }), { width: 2000, height: 1500 });
  assert.deepEqual(resizeTarget(size, { mode: "width", value: 1000 }), { width: 1000, height: 750 });
  assert.deepEqual(resizeTarget(size, { mode: "height", value: 300 }), { width: 400, height: 300 });
  assert.deepEqual(resizeTarget(size, { mode: "fit", maxWidth: 1920, maxHeight: 1080 }), { width: 1440, height: 1080 });
  assert.deepEqual(resizeTarget(size, { mode: "percent", value: 200 }), size);
  assert.deepEqual(resizeTarget(size, { mode: "percent", value: 200, enlarge: true }), { width: 8000, height: 6000 });
  assert.deepEqual(resizeTarget(size, { mode: "none" }), size);
  assert.deepEqual(resizeTarget(size, { mode: "width", value: -5 }), size);
});

test("compress formats and extensions", () => {
  assert.equal(compressFormatFor(".JPEG"), "jpeg");
  assert.equal(compressFormatFor("png"), "png");
  assert.equal(compressFormatFor("gif"), null);
  assert.equal(extensionFor("jpeg", "jpeg"), "jpeg");
  assert.equal(extensionFor("jpeg", "png"), "jpg");
  assert.equal(extensionFor("webp", "jpg"), "webp");
});

test("quality clamps and byte formatting", () => {
  assert.equal(clampQuality(150), 100);
  assert.equal(clampQuality(0), 1);
  assert.equal(clampQuality("abc"), 80);
  assert.equal(formatBytes(512), "512 B");
  assert.equal(formatBytes(1536), "1.5 KB");
  assert.equal(sizeChangeText(1000, 250), "1000 B → 250 B（-75%）");
});
