import assert from "node:assert/strict";
import test from "node:test";
import {
  atempoChain,
  buildExportArgs,
  parseLastStatsTime,
  parseProbeOutput,
  parseProgressLine,
  progressPercent,
  type ExportSourceInfo,
} from "../src/main/ffmpeg";

const INFO: ExportSourceInfo = { durationSec: 60, width: 1920, height: 1080, hasAudio: true };
const OUT = "C:\\out\\clip-edited.mp4";

function argAfter(args: string[], flag: string): string | undefined {
  const index = args.indexOf(flag);
  return index >= 0 ? args[index + 1] : undefined;
}

test("trim only: -ss/-to before -i, libx264 + aac + faststart", () => {
  const { args, outputDurationSec } = buildExportArgs(
    { input: "C:\\in\\clip.mp4", trim: { start: 5, end: 15 }, format: "mp4" },
    INFO,
    OUT,
  );
  const inputIndex = args.indexOf("-i");
  assert.ok(args.indexOf("-ss") < inputIndex && args.indexOf("-ss") >= 0);
  assert.ok(args.indexOf("-to") < inputIndex && args.indexOf("-to") >= 0);
  assert.equal(argAfter(args, "-ss"), "5");
  assert.equal(argAfter(args, "-to"), "15");
  assert.equal(argAfter(args, "-i"), "C:\\in\\clip.mp4");
  assert.equal(argAfter(args, "-c:v"), "libx264");
  assert.equal(argAfter(args, "-pix_fmt"), "yuv420p");
  assert.equal(argAfter(args, "-c:a"), "aac");
  assert.equal(argAfter(args, "-movflags"), "+faststart");
  assert.equal(argAfter(args, "-crf"), "23");
  assert.equal(argAfter(args, "-progress"), "pipe:1");
  assert.equal(args.at(-1), OUT);
  assert.equal(outputDurationSec, 10);
});

test("mask + crop + scale: masks first in source coords, then crop, then scale", () => {
  const { args } = buildExportArgs(
    {
      input: "in.mp4",
      trim: { start: 10, end: 40 },
      masks: [{ x: 100, y: 50, width: 200, height: 120, mode: "mosaic", strength: 5, start: 12, end: 20 }],
      crop: { x: 0, y: 0, width: 1280, height: 720 },
      scale: { width: 640 },
      quality: "high",
      format: "mp4",
    },
    INFO,
    "out.mp4",
  );
  const graph = argAfter(args, "-filter_complex") ?? "";
  assert.match(graph, /split\[mb0\]\[ms0\]/);
  assert.match(graph, /\[ms0\]crop=200:120:100:50,scale=/);
  assert.match(graph, /overlay=100:50:enable='between\(t,2,10\)'/);
  const cropIndex = graph.indexOf("crop=1280:720:0:0");
  const scaleIndex = graph.indexOf("scale=640:-2");
  assert.ok(graph.indexOf("overlay") < cropIndex, "打码在裁剪之前");
  assert.ok(cropIndex < scaleIndex, "裁剪在缩放之前");
  assert.equal(argAfter(args, "-crf"), "18");
  assert.ok(args.includes("0:a:0"));
});

test("blur mask without time range has no enable", () => {
  const { args } = buildExportArgs(
    { input: "in.mp4", masks: [{ x: 0, y: 0, width: 100, height: 100, mode: "blur" }], format: "mp4" },
    INFO,
    "out.mp4",
  );
  const graph = argAfter(args, "-filter_complex") ?? "";
  assert.match(graph, /boxblur=/);
  assert.doesNotMatch(graph, /enable=/);
});

test("speed 3x chains atempo 2 * 1.5 and setpts", () => {
  assert.deepEqual(atempoChain(3), [2, 1.5]);
  assert.deepEqual(atempoChain(0.25), [0.5, 0.5]);
  assert.deepEqual(atempoChain(1), []);
  const { args, outputDurationSec } = buildExportArgs({ input: "in.mp4", speed: 3, format: "mp4" }, INFO, "out.mp4");
  const graph = argAfter(args, "-filter_complex") ?? "";
  assert.match(graph, /setpts=PTS\/3/);
  assert.match(graph, /\[0:a:0\]atempo=2,atempo=1\.5\[aout\]/);
  assert.ok(args.includes("[aout]"));
  assert.equal(outputDurationSec, 20);
});

test("removeAudio drops the audio stream", () => {
  const { args } = buildExportArgs({ input: "in.mp4", removeAudio: true, format: "mp4" }, INFO, "out.mp4");
  assert.ok(args.includes("-an"));
  assert.ok(!args.includes("-c:a"));
});

test("gif uses palettegen/paletteuse and fps", () => {
  const { args } = buildExportArgs(
    { input: "in.mp4", scale: { width: 480 }, format: "gif", gifFps: 10 },
    INFO,
    "out.gif",
  );
  const graph = argAfter(args, "-filter_complex") ?? "";
  assert.match(graph, /scale=480:-2,fps=10,split\[g0\]\[g1\]/);
  assert.match(graph, /palettegen/);
  assert.match(graph, /paletteuse/);
  assert.ok(args.includes("-an"));
  assert.ok(!args.includes("libx264"));
  assert.equal(args.at(-1), "out.gif");
});

test("mp3 is audio only and ignores video filters", () => {
  const { args } = buildExportArgs(
    {
      input: "in.mp4",
      crop: { x: 0, y: 0, width: 100, height: 100 },
      masks: [{ x: 0, y: 0, width: 10, height: 10, mode: "mosaic" }],
      format: "mp3",
      speed: 2,
    },
    INFO,
    "out.mp3",
  );
  assert.ok(args.includes("-vn"));
  assert.ok(!args.includes("-filter_complex"));
  assert.equal(argAfter(args, "-af"), "atempo=2");
  assert.equal(argAfter(args, "-c:a"), "libmp3lame");
  assert.equal(argAfter(args, "-q:a"), "2");
  assert.throws(() => buildExportArgs({ input: "in.mp4", format: "mp3" }, { ...INFO, hasAudio: false }, "o.mp3"));
});

test("probe output parsing", () => {
  const stderr = [
    "Input #0, mov,mp4,m4a,3gp,3g2,mj2, from 'a.mp4':",
    "  Duration: 00:01:02.50, start: 0.000000, bitrate: 2000 kb/s",
    "  Stream #0:0[0x1](und): Video: h264 (High) (avc1 / 0x31637661), yuv420p(tv, bt709, progressive), 1920x1080 [SAR 1:1 DAR 16:9], 1800 kb/s, 29.97 fps, 29.97 tbr, 30k tbn (default)",
    "  Stream #0:1[0x2](und): Audio: aac (LC) (mp4a / 0x6134706D), 48000 Hz, stereo, fltp, 128 kb/s (default)",
  ].join("\n");
  const info = parseProbeOutput(stderr);
  assert.equal(info.durationSec, 62.5);
  assert.equal(info.width, 1920);
  assert.equal(info.height, 1080);
  assert.equal(info.fps, 29.97);
  assert.equal(info.videoCodec, "h264");
  assert.equal(info.audioCodec, "aac");
  assert.equal(info.hasAudio, true);

  const webm = parseProbeOutput(
    "  Duration: N/A, start: 0.000000, bitrate: N/A\n  Stream #0:0: Video: vp9, yuv420p(tv), 1280x720, SAR 1:1 DAR 16:9, 1k tbr, 1k tbn (default)",
  );
  assert.equal(webm.durationSec, 0);
  assert.equal(webm.width, 1280);
  assert.equal(webm.hasAudio, false);
  assert.equal(parseLastStatsTime("frame=1 time=00:00:01.00 x\rframe=2 time=00:00:12.34 bitrate"), 12.34);
});

test("progress parsing", () => {
  assert.equal(parseProgressLine("out_time_ms=5000000"), 5);
  assert.equal(parseProgressLine("out_time_us=2500000"), 2.5);
  assert.equal(parseProgressLine("out_time=00:00:03.000000"), 3);
  assert.equal(parseProgressLine("out_time_ms=N/A"), null);
  assert.equal(parseProgressLine("frame=12"), null);
  assert.equal(progressPercent(5, 20), 25);
  assert.equal(progressPercent(30, 20), 100);
  assert.equal(progressPercent(1, 0), 0);
});
