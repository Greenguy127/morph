import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { MorphError } from "./errors";
import {
  prepareReferenceVideo,
  probeReferenceVideo,
  referenceScaleFilter,
} from "./prompt-video-media";

function ffmpeg(args: string[]) {
  return new Promise<void>((resolve, reject) => {
    const child = spawn("ffmpeg", args, { stdio: "ignore" });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`ffmpeg exited ${code}`));
    });
  });
}

describe("reference video prep", () => {
  it("scales a small frame up to Kling's 700px minimum", () => {
    assert.equal(referenceScaleFilter(640, 480), "scale=934:700");
  });

  it("trims a clip to 8 seconds and marks a 6 second voice as clonable", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "morph-ref-"));
    const source = path.join(dir, "source.mp4");
    const output = path.join(dir, "ref.mp4");
    try {
      await ffmpeg([
        "-y",
        "-f",
        "lavfi",
        "-i",
        "color=c=gray:s=720x1280:d=6:r=30",
        "-f",
        "lavfi",
        "-i",
        "sine=f=440:d=6",
        "-c:v",
        "libx264",
        "-pix_fmt",
        "yuv420p",
        "-c:a",
        "aac",
        "-shortest",
        source,
      ]);
      const prepared = await prepareReferenceVideo({
        inputPath: source,
        outputPath: output,
        label: "Video 1",
      });
      assert.equal(prepared.canCloneVoice, true);
      assert.ok(prepared.seconds >= 5.5 && prepared.seconds <= 6.2);
      const probe = await probeReferenceVideo(output);
      assert.ok(Math.min(probe.width, probe.height) >= 700);
      assert.equal(probe.hasAudio, true);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("rejects a clip shorter than 3 seconds", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "morph-ref-short-"));
    const source = path.join(dir, "short.mp4");
    try {
      await ffmpeg([
        "-y",
        "-f",
        "lavfi",
        "-i",
        "color=c=gray:s=720x1280:d=1:r=30",
        "-c:v",
        "libx264",
        "-pix_fmt",
        "yuv420p",
        source,
      ]);
      await assert.rejects(
        () =>
          prepareReferenceVideo({
            inputPath: source,
            outputPath: path.join(dir, "out.mp4"),
            label: "Video 1",
          }),
        (error: unknown) =>
          error instanceof MorphError && /at least 3 seconds/.test(error.message),
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
