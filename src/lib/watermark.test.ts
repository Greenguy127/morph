import { spawn } from "node:child_process";
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import sharp from "sharp";
import { burnAiWatermark } from "./watermark";

function run(command: string, args: string[]) {
  return new Promise<void>((resolve, reject) => {
    const child = spawn(command, args, { stdio: "ignore" });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`${command} exited ${code}`));
    });
  });
}

async function sample(file: string, at: string) {
  const directory = await mkdtemp(path.join(tmpdir(), "morph-frame-"));
  const frame = path.join(directory, "frame.png");
  try {
    await run("ffmpeg", [
      "-y",
      "-ss",
      at,
      "-i",
      file,
      "-frames:v",
      "1",
      frame,
    ]);
    return await sharp(frame).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

function countCorner(frame: {
  data: Buffer;
  info: { width: number; height: number; channels: number };
}) {
  const { width, height, channels } = frame.info;
  const size = Math.round(Math.min(width, height) * 0.34);
  let white = 0;
  for (let y = 0; y < size; y += 1) {
    for (let x = width - size; x < width; x += 1) {
      const index = (y * width + x) * channels;
      const r = frame.data[index] ?? 0;
      const g = frame.data[index + 1] ?? 0;
      const b = frame.data[index + 2] ?? 0;
      if (r > 230 && g > 230 && b > 230) white += 1;
    }
  }
  return white;
}

function centerIsGreen(frame: {
  data: Buffer;
  info: { width: number; height: number; channels: number };
}) {
  const { width, height, channels } = frame.info;
  const x = Math.floor(width / 2);
  const y = Math.floor(height / 2);
  const index = (y * width + x) * channels;
  const r = frame.data[index] ?? 0;
  const g = frame.data[index + 1] ?? 0;
  const b = frame.data[index + 2] ?? 0;
  return g > 180 && r < 80 && b < 80;
}

function probeStreams(file: string) {
  return new Promise<string[]>((resolve, reject) => {
    const child = spawn("ffprobe", [
      "-v", "error",
      "-show_entries", "stream=codec_type",
      "-of", "csv=p=0",
      file,
    ]);
    let out = "";
    child.stdout.on("data", (chunk: Buffer) => {
      out += chunk.toString();
    });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) resolve(out.split(/\s+/).filter(Boolean));
      else reject(new Error(`ffprobe exited ${code}`));
    });
  });
}

describe("burnAiWatermark", () => {
  it("keeps a visible AI mark in a corner for the whole clip", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "morph-src-"));
    const source = path.join(directory, "source.mp4");
    const markedPath = path.join(directory, "marked.mp4");
    try {
      await run("ffmpeg", [
        "-y",
        "-f",
        "lavfi",
        "-i",
        "color=c=0x00ff00:s=640x360:d=2",
        "-c:v",
        "libx264",
        "-pix_fmt",
        "yuv420p",
        source,
      ]);
      const sourceBytes = await import("node:fs/promises").then((fs) =>
        fs.readFile(source),
      );
      const marked = await burnAiWatermark(sourceBytes);
      assert.notEqual(marked.equals(sourceBytes), true);
      await writeFile(markedPath, marked);

      const early = await sample(markedPath, "0.2");
      const late = await sample(markedPath, "1.6");
      assert.ok(countCorner(early) > 12, "early frame is missing the corner mark");
      assert.ok(countCorner(late) > 12, "late frame is missing the corner mark");
      assert.equal(centerIsGreen(early), true);
      assert.equal(centerIsGreen(late), true);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("keeps the audio track and the AI mark when the clip has sound", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "morph-audio-"));
    const source = path.join(directory, "source.mp4");
    try {
      await run("ffmpeg", [
        "-y",
        "-f", "lavfi", "-i", "color=c=0x00ff00:s=640x360:d=2",
        "-f", "lavfi", "-i", "sine=frequency=440:duration=2",
        "-c:v", "libx264", "-pix_fmt", "yuv420p",
        "-c:a", "aac", "-shortest",
        source,
      ]);
      const marked = await burnAiWatermark(await readFile(source));
      const markedPath = path.join(directory, "marked.mp4");
      await writeFile(markedPath, marked);
      const streams = await probeStreams(markedPath);
      assert.ok(streams.includes("video"), "video stream missing");
      assert.ok(streams.includes("audio"), "audio stream was dropped by the watermark pass");
      const frame = await sample(markedPath, "1.0");
      assert.ok(countCorner(frame) > 12, "frame is missing the corner mark");
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
