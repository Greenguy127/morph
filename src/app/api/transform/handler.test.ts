import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { disposeTransformJobsForTests, getTransformJob } from "@/lib/jobs";
import { MorphError, safetyError } from "@/lib/errors";
import sharp from "sharp";
import {
  KEYFRAME_CLIP_COUNT,
  KEYFRAME_INBETWEEN_COUNT,
} from "@/lib/keyframe-plan";
import { handleTransform, type TransformDeps } from "./handler";

let jpeg: Buffer | undefined;

async function photo(name: string) {
  jpeg ??= await sharp({
    create: { width: 600, height: 900, channels: 3, background: "#888888" },
  })
    .jpeg()
    .toBuffer();
  return new File([new Uint8Array(jpeg)], name, { type: "image/jpeg" });
}

function request(fields: Record<string, File | string> = {}) {
  const form = new FormData();
  for (const [key, value] of Object.entries(fields)) form.set(key, value);
  return new Request("http://localhost/api/transform", { method: "POST", body: form });
}

async function events(response: Response) {
  const type = response.headers.get("content-type") ?? "";
  if (type.includes("application/json")) {
    const body = (await response.json()) as { jobId?: string };
    if (!body.jobId) return [];
    let job = getTransformJob(body.jobId);
    for (let attempt = 0; attempt < 80 && job?.status === "running"; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 20));
      job = getTransformJob(body.jobId);
    }
    const payload: Record<string, unknown>[] = (job?.history ?? []).map((item) => ({
      type: "progress",
      message: item.message,
      percent: item.percent,
    }));
    if (job?.status === "complete") {
      payload.push({
        type: "complete",
        videoUrl: job.videoUrl,
        downloadUrl: job.downloadUrl,
      });
    }
    if (job?.status === "error") {
      payload.push({ type: "error", message: job.error });
    }
    return payload;
  }
  const text = await response.text();
  return text
    .split("\n\n")
    .map((block) => block.trim())
    .filter((block) => block.startsWith("data:"))
    .map((block) => JSON.parse(block.slice(5).trim()) as Record<string, unknown>);
}

function deps(overrides: Partial<TransformDeps> = {}): TransformDeps & {
  watermarked: string[];
  saved: string[];
  aborted: number;
} {
  const state = {
    watermarked: [] as string[],
    saved: [] as string[],
    aborted: 0,
  };
  return {
    watermarked: state.watermarked,
    saved: state.saved,
    get aborted() {
      return state.aborted;
    },
    hasKey: () => true,
    async run({ onProgress }) {
      onProgress({
        message: "Transforming the subject. This usually takes a few minutes.",
        percent: 72,
      });
      return "https://v3.fal.media/files/raw.mp4";
    },
    async download(url, destPath) {
      assert.equal(url, "https://v3.fal.media/files/raw.mp4");
      await writeFile(destPath, "provider-video");
    },
    async watermark(inputPath, outputPath) {
      state.watermarked.push((await readFile(inputPath)).toString());
      await writeFile(outputPath, "marked-video");
    },
    async reserve() {
      const directory = await mkdtemp(path.join(tmpdir(), "morph-test-slot-"));
      const partPath = path.join(directory, "slot.part");
      return {
        id: "11111111-1111-4111-8111-111111111111",
        partPath,
        async commit() {
          state.saved.push((await readFile(partPath)).toString());
          await rm(directory, { recursive: true, force: true });
        },
        async abort() {
          state.aborted += 1;
          await rm(directory, { recursive: true, force: true });
        },
      };
    },
    ...overrides,
  };
}

describe("handleTransform", () => {
  after(() => {
    disposeTransformJobsForTests();
  });

  it("asks for both photos", async () => {
    const response = await handleTransform(request(), deps());
    assert.equal(response.status, 400);
    const body = (await response.json()) as { error: string };
    assert.match(body.error, /box 1/);
  });

  it("stops before fal when FAL_KEY is missing", async () => {
    let ran = false;
    const response = await handleTransform(
      request({ image1: await photo("a.jpg"), image2: await photo("b.jpg"), region: "torso" }),
      deps({
        hasKey: () => false,
        async run() {
          ran = true;
          return "https://v3.fal.media/files/raw.mp4";
        },
      }),
    );
    assert.equal(response.status, 503);
    const body = (await response.json()) as { error: string };
    assert.match(body.error, /FAL_KEY/);
    assert.equal(ran, false);
  });

  it("returns only the watermarked same-origin video", async () => {
    const fake = deps();
    const response = await handleTransform(
      request({ image1: await photo("a.jpg"), image2: await photo("b.jpg"), region: "torso" }),
      fake,
    );
    assert.equal(response.status, 202);
    const payload = await events(response);
    const complete = payload.find((item) => item.type === "complete");
    assert.ok(complete);
    assert.equal(complete.videoUrl, "/api/videos/11111111-1111-4111-8111-111111111111");
    assert.equal(
      complete.downloadUrl,
      "/api/videos/11111111-1111-4111-8111-111111111111?download=1",
    );
    assert.equal(JSON.stringify(payload).includes("fal.media"), false);
    assert.equal(fake.watermarked[0], "provider-video");
    assert.equal(fake.saved[0], "marked-video");
    assert.equal(fake.aborted, 0);
    assert.ok(payload.some((item) => item.message === "Adding the AI mark"));
  });

  it("finishes after the browser request is aborted", async () => {
    let sawAbort = true;
    const fake = deps({
      async run({ signal }) {
        sawAbort = Boolean(signal?.aborted);
        await new Promise((resolve) => setTimeout(resolve, 30));
        sawAbort = Boolean(signal?.aborted);
        return "https://v3.fal.media/files/raw.mp4";
      },
    });
    const controller = new AbortController();
    const form = new FormData();
    form.set("image1", await photo("a.jpg"));
    form.set("image2", await photo("b.jpg"));
    form.set("region", "torso");
    const response = await handleTransform(
      new Request("http://localhost/api/transform", {
        method: "POST",
        body: form,
        signal: controller.signal,
      }),
      fake,
    );
    controller.abort();
    const payload = await events(response);
    assert.equal(sawAbort, false);
    assert.ok(payload.some((item) => item.type === "complete"));
  });

  it("does not save a video when the safety filter blocks it", async () => {
    const fake = deps({
      async run() {
        throw safetyError({ type: "video" });
      },
    });
    const response = await handleTransform(
      request({ image1: await photo("a.jpg"), image2: await photo("b.jpg"), region: "torso" }),
      fake,
    );
    const payload = await events(response);
    const error = payload.find((item) => item.type === "error");
    assert.equal(
      error?.message,
      "Blocked by the video safety filter. Try different photos.",
    );
    assert.equal(error?.partials, undefined);
    assert.equal(fake.saved.length, 0);
    assert.equal(fake.watermarked.length, 0);
  });

  it("does not return the provider file when the watermark fails", async () => {
    const fake = deps({
      async watermark() {
        throw new MorphError(
          "watermark",
          "The AI mark could not be added to the video.",
        );
      },
    });
    const response = await handleTransform(
      request({ image1: await photo("a.jpg"), image2: await photo("b.jpg"), region: "torso" }),
      fake,
    );
    const payload = await events(response);
    assert.equal(
      payload.some((item) => item.type === "complete"),
      false,
    );
    assert.match(String(payload.at(-1)?.message), /AI mark/);
    assert.equal(fake.saved.length, 0);
    assert.equal(fake.aborted, 1);
  });

  it("passes a 5 second length through and rejects other lengths", async () => {
    const seen: string[] = [];
    const fake = deps({
      async run({ duration, onProgress }) {
        seen.push(duration);
        onProgress({ message: "ok", percent: 50 });
        return "https://v3.fal.media/files/raw.mp4";
      },
    });
    const ok = await handleTransform(
      request({ image1: await photo("a.jpg"), image2: await photo("b.jpg"), region: "face", duration: "5" }),
      fake,
    );
    assert.equal(ok.status, 202);
    await events(ok);
    const missing = await handleTransform(
      request({ image1: await photo("a.jpg"), image2: await photo("b.jpg"), region: "face" }),
      fake,
    );
    await events(missing);
    assert.deepEqual(seen, ["5", "10"]);

    const bad = await handleTransform(
      request({ image1: await photo("a.jpg"), image2: await photo("b.jpg"), region: "face", duration: "7" }),
      fake,
    );
    assert.equal(bad.status, 400);
    assert.match(((await bad.json()) as { error: string }).error, /5 second or 10 second/);
    assert.deepEqual(seen, ["5", "10"]);
  });

  it("passes a voice line and voice through, and sends none when empty", async () => {
    const seen: unknown[] = [];
    const fake = deps({
      async run({ voice }) {
        seen.push(voice);
        return "https://v3.fal.media/files/raw.mp4";
      },
    });
    const withLine = await handleTransform(
      request({ image1: await photo("a.jpg"), image2: await photo("b.jpg"), region: "face", voiceLine: "  Hello   there ", voice: "male" }),
      fake,
    );
    await events(withLine);
    const empty = await handleTransform(
      request({ image1: await photo("a.jpg"), image2: await photo("b.jpg"), region: "face", voiceLine: "   " }),
      fake,
    );
    await events(empty);
    assert.deepEqual(seen, [{ text: "Hello there", voice: "male" }, null]);
  });

  it("rejects a voice line that is too long for the chosen length", async () => {
    let runs = 0;
    const fake = deps({
      async run() {
        runs += 1;
        return "https://v3.fal.media/files/raw.mp4";
      },
    });
    const long = "a".repeat(101);
    const five = await handleTransform(
      request({ image1: await photo("a.jpg"), image2: await photo("b.jpg"), region: "face", duration: "5", voiceLine: long }),
      fake,
    );
    assert.equal(five.status, 400);
    assert.match(((await five.json()) as { error: string }).error, /too long for a 5 second video.*100 characters/);
    const ten = await handleTransform(
      request({ image1: await photo("a.jpg"), image2: await photo("b.jpg"), region: "face", duration: "10", voiceLine: long }),
      fake,
    );
    assert.equal(ten.status, 202);
    await events(ten);
    assert.equal(runs, 1);
  });

  it("rejects a blocked voice line before any paid call", async () => {
    let runs = 0;
    const fake = deps({
      async run() {
        runs += 1;
        return "https://v3.fal.media/files/raw.mp4";
      },
    });
    const response = await handleTransform(
      request({ image1: await photo("a.jpg"), image2: await photo("b.jpg"), region: "face", voiceLine: "I will kill you" }),
      fake,
    );
    assert.equal(response.status, 400);
    assert.equal(
      ((await response.json()) as { error: string }).error,
      "The voice line was blocked by moderation. Try different wording.",
    );
    assert.equal(runs, 0);
  });

  it("rejects an unknown voice option", async () => {
    const response = await handleTransform(
      request({ image1: await photo("a.jpg"), image2: await photo("b.jpg"), region: "face", voiceLine: "Hi", voice: "robot" }),
      deps(),
    );
    assert.equal(response.status, 400);
    assert.match(((await response.json()) as { error: string }).error, /Auto, Female, Male, Deep, or Soft/);
  });
});

describe("talk only mode", () => {
  it("runs with one photo and a voice line, and sends no end frame", async () => {
    const seen: { end: unknown; mode: string; voice: unknown }[] = [];
    const fake = deps({
      async run({ end, mode, voice }) {
        seen.push({ end, mode, voice });
        return "https://v3.fal.media/files/raw.mp4";
      },
    });
    const response = await handleTransform(
      request({
        image1: await photo("a.jpg"),
        mode: "talk",
        voiceLine: "Hello from me",
        voice: "female",
        duration: "5",
      }),
      fake,
    );
    assert.equal(response.status, 202);
    const payload = await events(response);
    assert.ok(payload.some((item) => item.type === "complete"));
    assert.equal(seen.length, 1);
    assert.equal(seen[0].end, undefined);
    assert.equal(seen[0].mode, "talk");
    assert.deepEqual(seen[0].voice, { text: "Hello from me", voice: "female" });
    assert.equal(fake.watermarked.length, 1);
  });

  it("accepts the face close-up framing with a crop", async () => {
    let runs = 0;
    const fake = deps({
      async run() {
        runs += 1;
        return "https://v3.fal.media/files/raw.mp4";
      },
    });
    const response = await handleTransform(
      request({
        image1: await photo("a.jpg"),
        mode: "talk",
        framing: "face",
        crop1: JSON.stringify({ x: 0.1, y: 0, w: 0.8, h: 0.3 }),
        voiceLine: "Hi",
      }),
      fake,
    );
    assert.equal(response.status, 202);
    await events(response);
    assert.equal(runs, 1);
  });

  it("requires a voice line in talk mode before any paid call", async () => {
    let runs = 0;
    const fake = deps({
      async run() {
        runs += 1;
        return "https://v3.fal.media/files/raw.mp4";
      },
    });
    const response = await handleTransform(
      request({ image1: await photo("a.jpg"), mode: "talk", voiceLine: "  " }),
      fake,
    );
    assert.equal(response.status, 400);
    assert.match(((await response.json()) as { error: string }).error, /Add a voice line/);
    assert.equal(runs, 0);
  });

  it("rejects a second photo in talk mode", async () => {
    const response = await handleTransform(
      request({
        image1: await photo("a.jpg"),
        image2: await photo("b.jpg"),
        mode: "talk",
        voiceLine: "Hi",
      }),
      deps(),
    );
    assert.equal(response.status, 400);
    assert.match(((await response.json()) as { error: string }).error, /one photo/);
  });

  it("moderates the voice line in talk mode before any paid call", async () => {
    let runs = 0;
    const fake = deps({
      async run() {
        runs += 1;
        return "https://v3.fal.media/files/raw.mp4";
      },
    });
    const response = await handleTransform(
      request({ image1: await photo("a.jpg"), mode: "talk", voiceLine: "I will kill you" }),
      fake,
    );
    assert.equal(response.status, 400);
    assert.equal(
      ((await response.json()) as { error: string }).error,
      "The voice line was blocked by moderation. Try different wording.",
    );
    assert.equal(runs, 0);
  });

  it("rejects an unknown mode or framing", async () => {
    const badMode = await handleTransform(
      request({ image1: await photo("a.jpg"), image2: await photo("b.jpg"), region: "face", mode: "dance" }),
      deps(),
    );
    assert.equal(badMode.status, 400);
    const badFraming = await handleTransform(
      request({ image1: await photo("a.jpg"), mode: "talk", voiceLine: "Hi", framing: "zoom" }),
      deps(),
    );
    assert.equal(badFraming.status, 400);
  });

  it("runs smooth keyframes as one joined video and ignores a voice line", async () => {
    let singleRuns = 0;
    let keyframeRuns = 0;
    const fake = deps({
      async run() {
        singleRuns += 1;
        return "https://v3.fal.media/files/raw.mp4";
      },
      async runKeyframes({ region, onProgress, onKeyframe, workDir }) {
        keyframeRuns += 1;
        assert.equal(region, "torso");
        onProgress({ message: "Making keyframes 2/16", percent: 30 });
        const frame = path.join(workDir, "kf-1.jpg");
        await writeFile(frame, "still");
        onKeyframe(1, frame);
        onProgress({ message: "Clip 9/17", percent: 70 });
        onProgress({ message: "Joining", percent: 92 });
        const joined = path.join(workDir, "joined.mp4");
        await writeFile(joined, "joined-video");
        return joined;
      },
    });
    const response = await handleTransform(
      request({
        image1: await photo("a.jpg"),
        image2: await photo("b.jpg"),
        region: "torso",
        keyframes: "1",
        duration: "5",
        voiceLine: "I will kill you",
      }),
      fake,
    );
    assert.equal(response.status, 202);
    const body = (await response.json()) as { jobId: string };
    assert.match(body.jobId, /^[0-9a-f-]{36}$/i);
    let job = getTransformJob(body.jobId);
    for (let attempt = 0; attempt < 50 && job?.status === "running"; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 10));
      job = getTransformJob(body.jobId);
    }
    assert.equal(job?.status, "complete");
    assert.equal(job?.videoUrl, "/api/videos/11111111-1111-4111-8111-111111111111");
    assert.deepEqual(fake.watermarked, ["joined-video"]);
    assert.deepEqual(fake.saved, ["marked-video"]);
    assert.equal(singleRuns, 0);
    assert.equal(keyframeRuns, 1);
    assert.equal(job?.frames.get(1)?.endsWith("kf-1.jpg"), true);
  });

  it("rejects an unknown keyframes value before any paid call", async () => {
    let ran = false;
    const response = await handleTransform(
      request({
        image1: await photo("a.jpg"),
        image2: await photo("b.jpg"),
        region: "face",
        keyframes: "yes",
      }),
      deps({
        async run() {
          ran = true;
          return "https://v3.fal.media/files/raw.mp4";
        },
      }),
    );
    assert.equal(response.status, 400);
    assert.match(
      ((await response.json()) as { error: string }).error,
      /smooth keyframes/,
    );
    assert.equal(ran, false);
  });

  it("offers watermarked keyframes and clips when a later clip is blocked", async () => {
    const joined: string[] = [];
    const stills: string[] = [];
    let runs = 0;
    const fake = deps({
      async run() {
        runs += 1;
        return "https://v3.fal.media/files/raw.mp4";
      },
      async runKeyframes({ workDir, onKeyframe, onClip }) {
        runs += 1;
        for (let index = 1; index <= 4; index += 1) {
          const file = path.join(workDir, `kf-${index}.jpg`);
          await writeFile(file, `kf-${index}`);
          await onKeyframe(index, file);
        }
        for (let index = 1; index <= 2; index += 1) {
          const file = path.join(workDir, `clip-${index}.mp4`);
          await writeFile(file, `clip-${index}`);
          await onClip(index, file);
        }
        throw safetyError({ type: "clip", index: 3, total: KEYFRAME_CLIP_COUNT });
      },
      async watermarkImage(inputPath, outputPath) {
        stills.push((await readFile(inputPath)).toString());
        await writeFile(outputPath, "marked-still");
      },
      async join({ clips, boundaries, outputPath }) {
        joined.push(`${clips.length}:${boundaries.length}`);
        await writeFile(outputPath, "joined-partial");
      },
    });
    const response = await handleTransform(
      request({
        image1: await photo("a.jpg"),
        image2: await photo("b.jpg"),
        region: "torso",
        keyframes: "1",
      }),
      fake,
    );
    assert.equal(response.status, 202);
    const { jobId } = (await response.json()) as { jobId: string };
    let job = getTransformJob(jobId);
    for (let attempt = 0; attempt < 50 && job?.status === "running"; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 20));
      job = getTransformJob(jobId);
    }
    assert.equal(job?.status, "error");
    assert.equal(
      job?.error,
      `Blocked by the video safety filter (clip 3 of ${KEYFRAME_CLIP_COUNT}). Try different photos.`,
    );
    assert.equal(
      job?.partialSummary,
      `Blocked at clip 3 of ${KEYFRAME_CLIP_COUNT}. 2 clips and 4 keyframes finished:`,
    );
    assert.equal(KEYFRAME_INBETWEEN_COUNT, 16);
    assert.equal(KEYFRAME_CLIP_COUNT, 17);
    assert.deepEqual(
      job?.partials.map((item) => item.label),
      [
        "Download what finished",
        `Clip 1 of ${KEYFRAME_CLIP_COUNT}`,
        `Clip 2 of ${KEYFRAME_CLIP_COUNT}`,
        ...Array.from(
          { length: 4 },
          (_, index) => `Keyframe ${index + 1} of ${KEYFRAME_INBETWEEN_COUNT}`,
        ),
      ],
    );
    assert.equal(joined.length, 1);
    assert.equal(joined[0], "2:3");
    assert.deepEqual(fake.watermarked, ["clip-1", "clip-2", "joined-partial"]);
    assert.deepEqual(stills, ["kf-1", "kf-2", "kf-3", "kf-4"]);
    assert.equal(runs, 1);
    assert.equal(job?.frames.get(1)?.endsWith("kf-1-marked.jpg"), true);
  });
});
