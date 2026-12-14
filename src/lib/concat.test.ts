import { spawn } from "node:child_process";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import sharp from "sharp";
import { joinKeyframeClips } from "./concat";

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

async function solid(file: string, color: string) {
  await sharp({
    create: { width: 64, height: 64, channels: 3, background: color },
  })
    .jpeg()
    .toFile(file);
}

async function clip(file: string, color: string) {
  await run("ffmpeg", [
    "-y",
    "-f",
    "lavfi",
    "-i",
    `color=c=${color}:s=64x64:r=10`,
    "-frames:v",
    "6",
    "-pix_fmt",
    "yuv420p",
    file,
  ]);
}

async function frameAt(file: string, index: number) {
  const directory = await mkdtemp(path.join(tmpdir(), "morph-join-frame-"));
  const frame = path.join(directory, "frame.png");
  try {
    await run("ffmpeg", [
      "-y",
      "-i",
      file,
      "-vf",
      `select=eq(n\\,${index})`,
      "-vframes",
      "1",
      frame,
    ]);
    const { data, info } = await sharp(frame)
      .removeAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    const x = Math.floor(info.width / 2);
    const y = Math.floor(info.height / 2);
    const offset = (y * info.width + x) * info.channels;
    return {
      r: data[offset] ?? 0,
      g: data[offset + 1] ?? 0,
      b: data[offset + 2] ?? 0,
    };
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

async function frameCount(file: string) {
  const text = await new Promise<string>((resolve, reject) => {
    const child = spawn(
      "ffprobe",
      [
        "-v",
        "error",
        "-count_frames",
        "-select_streams",
        "v:0",
        "-show_entries",
        "stream=nb_read_frames",
        "-of",
        "csv=p=0",
        file,
      ],
      { stdio: ["ignore", "pipe", "ignore"] },
    );
    let stdout = "";
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString();
    });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) resolve(stdout.trim());
      else reject(new Error(`ffprobe exited ${code}`));
    });
  });
  return Number(text);
}

function isRed(pixel: { r: number; g: number; b: number }) {
  return pixel.r > 180 && pixel.g < 90 && pixel.b < 90;
}
function isWhite(pixel: { r: number; g: number; b: number }) {
  return pixel.r > 200 && pixel.g > 200 && pixel.b > 200;
}
function isBlack(pixel: { r: number; g: number; b: number }) {
  return pixel.r < 40 && pixel.g < 40 && pixel.b < 40;
}
function isBlue(pixel: { r: number; g: number; b: number }) {
  return pixel.b > 180 && pixel.r < 90 && pixel.g < 90;
}

describe("joinKeyframeClips", () => {
  it("shares the boundary frame once and drops the duplicate", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "morph-join-"));
    const start = path.join(directory, "start.jpg");
    const mid = path.join(directory, "mid.jpg");
    const end = path.join(directory, "end.jpg");
    const first = path.join(directory, "a.mp4");
    const second = path.join(directory, "b.mp4");
    const output = path.join(directory, "out.mp4");
    try {
      await solid(start, "#ff0000");
      await solid(mid, "#ffffff");
      await solid(end, "#000000");
      await clip(first, "green");
      await clip(second, "blue");
      await joinKeyframeClips({
        clips: [first, second],
        boundaries: [start, mid, end],
        outputPath: output,
      });

      // 6 frames + 6 frames, minus the dropped opening frame of clip 2.
      assert.equal(await frameCount(output), 11);
      assert.ok(isRed(await frameAt(output, 0)), "opens on the exact first still");
      assert.ok(isWhite(await frameAt(output, 5)), "join is the exact shared still");
      assert.ok(isBlue(await frameAt(output, 6)), "the shared still is not repeated");
      assert.ok(isBlack(await frameAt(output, 10)), "ends on the exact last still");
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
