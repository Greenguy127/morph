import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { MorphError } from "./errors";
import {
  KEYFRAME_CLIP_COUNT,
  KEYFRAME_FRACTIONS,
  KEYFRAME_IMAGE_ENDPOINT,
  KEYFRAME_INBETWEEN_COUNT,
  KEYFRAME_TOTAL,
  buildKeyframeClipInput,
  buildKeyframeImageInput,
  keyframeClipPrompt,
  keyframeImagePrompt,
} from "./keyframe-plan";
import { runKeyframePipeline, type ImageGateway } from "./keyframe-run";
import type { FalGateway, MorphInput, QueueSnapshot } from "./morph";

const REVEAL = /curtain|outfit reveal|jacket opening/i;
const CLOTHING_TERMS = [
  "nudity",
  "nude",
  "topless",
  "exposed nipples",
  "see-through clothing",
  "wardrobe malfunction",
  "undressing",
  "clothing removal",
  "torn clothing",
  "lingerie",
];

describe("keyframe plan", () => {
  it("asks for sixteen evenly spaced stills and keeps the safety filter on", () => {
    assert.equal(KEYFRAME_IMAGE_ENDPOINT, "google/nano-banana-2.1/edit");
    assert.equal(KEYFRAME_TOTAL, 18);
    assert.equal(KEYFRAME_INBETWEEN_COUNT, 16);
    assert.equal(KEYFRAME_CLIP_COUNT, 17);
    assert.equal(KEYFRAME_FRACTIONS.length, 16);
    assert.equal(KEYFRAME_FRACTIONS[0], 1 / 17);
    assert.equal(KEYFRAME_FRACTIONS[15], 16 / 17);
    const percents = KEYFRAME_FRACTIONS.map((fraction) => Math.round(fraction * 100));
    assert.equal(new Set(percents).size, percents.length);
    assert.deepEqual(percents[0], 6);
    assert.deepEqual(percents[15], 94);

    const first = buildKeyframeImageInput({
      startUrl: "https://v3.fal.media/a.jpg",
      endUrl: "https://v3.fal.media/b.jpg",
      fraction: KEYFRAME_FRACTIONS[0] ?? 0,
      region: "torso",
    });
    assert.equal(first.safety_tolerance, "4");
    assert.equal("enable_safety_checker" in first, false);
    assert.deepEqual(first.image_urls, [
      "https://v3.fal.media/a.jpg",
      "https://v3.fal.media/b.jpg",
    ]);
    assert.equal(first.num_images, 1);
    assert.equal(first.output_format, "jpeg");
    assert.equal(first.resolution, "1K");
    assert.match(first.prompt, /6 percent/);
    assert.ok(first.image_urls.length <= 3);
    assert.match(first.prompt, /Image 1 is the starting photograph/);
    assert.doesNotMatch(first.prompt, /Image 3/);
    assert.doesNotMatch(first.prompt, REVEAL);

    const next = buildKeyframeImageInput({
      startUrl: "https://v3.fal.media/a.jpg",
      endUrl: "https://v3.fal.media/b.jpg",
      previousUrl: "https://v3.fal.media/prev.jpg",
      fraction: 0.6,
      region: "face",
    });
    assert.deepEqual(next.image_urls, [
      "https://v3.fal.media/a.jpg",
      "https://v3.fal.media/b.jpg",
      "https://v3.fal.media/prev.jpg",
    ]);
    assert.match(next.prompt, /60 percent/);
    assert.match(next.prompt, /Image 3 is the previous step/);
    assert.match(next.prompt, /face shape/);
    assert.doesNotMatch(next.prompt, REVEAL);

    for (const region of ["face", "torso", "hips"] as const) {
      for (const fraction of KEYFRAME_FRACTIONS) {
        const still = buildKeyframeImageInput({
          startUrl: "https://v3.fal.media/a.jpg",
          endUrl: "https://v3.fal.media/b.jpg",
          previousUrl: "https://v3.fal.media/prev.jpg",
          fraction,
          region,
        });
        const clip = buildKeyframeClipInput(
          "https://v3.fal.media/a.jpg",
          "https://v3.fal.media/b.jpg",
          region,
        );
        assert.match(still.prompt, /fully clothed in the same outfit/);
        assert.match(still.prompt, /same coverage and no added skin/);
        assert.match(clip.prompt, /fully clothed in the same outfit/);
        assert.match(clip.prompt, /does not slip, tear, open, or turn see-through/);
        assert.match(keyframeImagePrompt(region, fraction, true), /gradually|evenly|only that far/);
        assert.match(clip.prompt, /small step|No sudden snap/);
        assert.doesNotMatch(still.prompt, REVEAL);
        assert.doesNotMatch(clip.prompt, REVEAL);
        assert.equal(still.safety_tolerance, "4");
        assert.equal("enable_safety_checker" in still, false);
        assert.equal("enable_safety_checker" in clip, false);
        for (const term of CLOTHING_TERMS) {
          assert.ok(still.prompt.includes(term), `keyframe prompt missing ${term}`);
          assert.ok(clip.negative_prompt.includes(term), `clip negative missing ${term}`);
        }
        assert.ok(keyframeClipPrompt(region).length < 1100);
      }
    }
  });

  it("builds seventeen silent 3-second clips that share boundary frames", () => {
    const urls = Array.from({ length: KEYFRAME_TOTAL }, (_, index) => `u${index}`);
    const clips = urls.slice(0, -1).map((start, index) =>
      buildKeyframeClipInput(start, urls[index + 1], "hips"),
    );
    assert.equal(clips.length, KEYFRAME_CLIP_COUNT);
    for (let index = 0; index < clips.length; index += 1) {
      const clip = clips[index];
      assert.equal(clip.duration, "3");
      assert.equal(clip.generate_audio, false);
      assert.equal(clip.start_image_url, urls[index]);
      assert.equal(clip.end_image_url, urls[index + 1]);
      assert.equal("enable_safety_checker" in clip, false);
      assert.match(clip.negative_prompt, /curtain/);
      if (index > 0) {
        assert.equal(clip.start_image_url, clips[index - 1].end_image_url);
      }
    }
    const face = buildKeyframeClipInput("a", "b", "face");
    assert.match(face.negative_prompt, /distorted anatomy/);
    assert.match(face.prompt, /head stays still/);
    assert.doesNotMatch(face.prompt, /sway/);
  });
});

function imageGateway(
  hooks: {
    status?: () => Promise<QueueSnapshot>;
    failSubmit?: boolean;
  } = {},
): ImageGateway & {
  inputs: ReturnType<typeof buildKeyframeImageInput>[];
  cancelled: number;
} {
  const fake = {
    inputs: [] as ReturnType<typeof buildKeyframeImageInput>[],
    cancelled: 0,
    async submitImage(input: ReturnType<typeof buildKeyframeImageInput>) {
      if (hooks.failSubmit) throw new Error("safety filter blocked this image");
      fake.inputs.push(input);
      return { requestId: `img-${fake.inputs.length}` };
    },
    async imageStatus() {
      if (hooks.status) return hooks.status();
      return { status: "COMPLETED" as const };
    },
    async imageResult(requestId: string) {
      return { imageUrl: `https://v3.fal.media/${requestId}.jpg` };
    },
    async cancelImage() {
      fake.cancelled += 1;
    },
  };
  return fake;
}

function videoGateway(
  hooks: { status?: () => Promise<QueueSnapshot> } = {},
): FalGateway & { inputs: MorphInput[] } {
  const fake = {
    inputs: [] as MorphInput[],
    async upload(file: Blob) {
      assert.ok(file.size > 0);
      return `https://v3.fal.media/upload-${file.size}.jpg`;
    },
    async submit(input: MorphInput) {
      fake.inputs.push(input);
      return { requestId: `vid-${fake.inputs.length}` };
    },
    async status() {
      if (hooks.status) return hooks.status();
      return { status: "COMPLETED" as const };
    },
    async result(requestId: string) {
      return { videoUrl: `https://v3.fal.media/${requestId}.mp4` };
    },
    async cancel() {},
  };
  return fake;
}

describe("runKeyframePipeline", () => {
  it("chains sixteen stills into seventeen clips and joins them once", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "morph-kf-"));
    const messages: string[] = [];
    const previews: number[] = [];
    const uploads: string[] = [];
    let uploadCount = 0;
    const images = imageGateway();
    const video = videoGateway();
    const joined: { clips: number; boundaries: number }[] = [];
    try {
      await writeFile(path.join(directory, "start.jpg"), Buffer.from("start"));
      await writeFile(path.join(directory, "end.jpg"), Buffer.from("end"));
      const output = await runKeyframePipeline({
        startPath: path.join(directory, "start.jpg"),
        endPath: path.join(directory, "end.jpg"),
        region: "torso",
        workDir: directory,
        hasKey: () => true,
        sleep: async () => undefined,
        upload: async () => {
          uploadCount += 1;
          const url = `https://v3.fal.media/up-${uploadCount}.jpg`;
          uploads.push(url);
          return url;
        },
        images,
        video,
        download: async (_url, dest) => {
          await writeFile(dest, "bytes");
        },
        join: async ({ clips, boundaries, outputPath }) => {
          joined.push({ clips: clips.length, boundaries: boundaries.length });
          await writeFile(outputPath, "joined");
        },
        onProgress: (update) => {
          messages.push(update.message);
          assert.ok(update.percent >= 0 && update.percent <= 100);
        },
        onKeyframe: (index) => {
          previews.push(index);
        },
      });
      assert.equal(output, path.join(directory, "joined.mp4"));
      assert.equal(images.inputs.length, 16);
      assert.deepEqual(
        images.inputs.map((input) => input.image_urls.length),
        [2, ...Array<number>(15).fill(3)],
      );
      assert.ok(images.inputs.every((input) => input.image_urls.length <= 3));
      assert.ok(images.inputs.every((input) => input.num_images === 1));
      assert.ok(images.inputs.every((input) => input.safety_tolerance === "4"));
      assert.match(images.inputs[0].prompt, /6 percent/);
      assert.match(images.inputs[15].prompt, /94 percent/);
      assert.equal(images.inputs[1].image_urls[2], uploads[2]);
      assert.equal(video.inputs.length, 17);
      const pairs = video.inputs.map((input) => [
        input.start_image_url,
        input.end_image_url,
      ]);
      assert.deepEqual(pairs[0], [uploads[0], uploads[2]]);
      for (let index = 1; index < pairs.length - 1; index += 1) {
        assert.deepEqual(pairs[index], [uploads[index + 1], uploads[index + 2]]);
      }
      assert.deepEqual(pairs[16], [uploads[17], uploads[1]]);
      for (const input of video.inputs) {
        assert.equal(input.duration, "3");
        assert.equal(input.generate_audio, false);
        assert.equal("enable_safety_checker" in input, false);
      }
      assert.deepEqual(
        previews,
        Array.from({ length: 16 }, (_, index) => index + 1),
      );
      assert.deepEqual(joined, [{ clips: 17, boundaries: 18 }]);
      assert.deepEqual(
        messages.filter((message) => message.startsWith("Making keyframes")),
        Array.from(
          { length: 16 },
          (_, index) => `Making keyframes ${index + 1}/16`,
        ),
      );
      assert.ok(messages.includes("Clip 9/17"));
      assert.ok(messages.includes("Joining"));
      assert.equal(images.cancelled, 0);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("polls a saved still instead of paying for it again", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "morph-kf-resume-"));
    const images = imageGateway();
    const seen: string[] = [];
    images.imageStatus = async (requestId: string) => {
      seen.push(requestId);
      return { status: "COMPLETED" as const };
    };
    const saves: string[] = [];
    try {
      await writeFile(path.join(directory, "start.jpg"), Buffer.from("start"));
      await writeFile(path.join(directory, "end.jpg"), Buffer.from("end"));
      await runKeyframePipeline({
        startPath: path.join(directory, "start.jpg"),
        endPath: path.join(directory, "end.jpg"),
        region: "face",
        workDir: directory,
        hasKey: () => true,
        sleep: async () => undefined,
        upload: async () => "https://v3.fal.media/up.jpg",
        images,
        video: videoGateway(),
        download: async (_url, dest) => {
          await writeFile(dest, "bytes");
        },
        join: async ({ outputPath }) => {
          await writeFile(outputPath, "joined");
        },
        onProgress() {},
        recall: {
          startUrl: "https://v3.fal.media/start.jpg",
          endUrl: "https://v3.fal.media/end.jpg",
          stillUrls: [],
          pendingImage: { index: 0, requestId: "already-paid" },
        },
        saveRecall: async (ledger) => {
          if (ledger.pendingImage) saves.push(ledger.pendingImage.requestId);
        },
      });
      assert.equal(seen[0], "already-paid");
      assert.equal(images.inputs.length, 15);
      assert.equal(saves.includes("already-paid"), false);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("does not call fal when FAL_KEY is missing", async () => {
    let uploads = 0;
    await assert.rejects(
      () =>
        runKeyframePipeline({
          startPath: "start.jpg",
          endPath: "end.jpg",
          region: "face",
          workDir: "/tmp",
          hasKey: () => false,
          upload: async () => {
            uploads += 1;
            return "https://v3.fal.media/a.jpg";
          },
          images: imageGateway(),
          video: videoGateway(),
          download: async () => undefined,
          onProgress() {},
        }),
      (error: unknown) => error instanceof MorphError && error.kind === "config",
    );
    assert.equal(uploads, 0);
  });

  it("cancels the in-flight still when the job is aborted", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "morph-kf-abort-"));
    const controller = new AbortController();
    let polls = 0;
    const images = imageGateway({
      status: async () => {
        polls += 1;
        if (polls === 1) controller.abort();
        return { status: "IN_PROGRESS" };
      },
    });
    try {
      await writeFile(path.join(directory, "start.jpg"), Buffer.from("start"));
      await writeFile(path.join(directory, "end.jpg"), Buffer.from("end"));
      await assert.rejects(
        () =>
          runKeyframePipeline({
            startPath: path.join(directory, "start.jpg"),
            endPath: path.join(directory, "end.jpg"),
            region: "face",
            workDir: directory,
            hasKey: () => true,
            signal: controller.signal,
            sleep: async () => undefined,
            upload: async () => "https://v3.fal.media/up.jpg",
            images,
            video: videoGateway(),
            download: async () => undefined,
            onProgress() {},
          }),
        (error: unknown) => error instanceof MorphError && error.kind === "aborted",
      );
      assert.equal(images.cancelled, 1);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("names the keyframe when the image safety filter blocks it and does not continue", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "morph-kf-safety-"));
    let polls = 0;
    const images = imageGateway({
      status: async () => {
        polls += 1;
        if (polls === 2) throw new Error("content_policy_violation");
        return { status: "COMPLETED" };
      },
    });
    const video = videoGateway();
    const stills: number[] = [];
    try {
      await writeFile(path.join(directory, "start.jpg"), Buffer.from("start"));
      await writeFile(path.join(directory, "end.jpg"), Buffer.from("end"));
      await assert.rejects(
        () =>
          runKeyframePipeline({
            startPath: path.join(directory, "start.jpg"),
            endPath: path.join(directory, "end.jpg"),
            region: "torso",
            workDir: directory,
            hasKey: () => true,
            sleep: async () => undefined,
            upload: async () => `https://v3.fal.media/up-${stills.length}.jpg`,
            images,
            video,
            download: async (_url, dest) => {
              await writeFile(dest, "bytes");
            },
            onProgress() {},
            onKeyframe: (index) => {
              stills.push(index);
            },
          }),
        (error: unknown) => {
          assert.ok(error instanceof MorphError);
          assert.equal(error.kind, "safety");
          assert.equal(error.stage, "keyframe 2/16");
          assert.equal(
            error.message,
            "Blocked by the image safety filter while making keyframe 2 of 16. Try turning Smooth off or using different photos.",
          );
          return true;
        },
      );
      assert.deepEqual(stills, [1]);
      assert.equal(images.inputs.length, 2);
      assert.equal(video.inputs.length, 0);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("names the clip when the video safety filter blocks it and does not start the next clip", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "morph-kf-clip-"));
    let polls = 0;
    const video = videoGateway({
      status: async () => {
        polls += 1;
        if (polls === 3) throw new Error("safety filter blocked this video");
        return { status: "COMPLETED" };
      },
    });
    const clips: number[] = [];
    try {
      await writeFile(path.join(directory, "start.jpg"), Buffer.from("start"));
      await writeFile(path.join(directory, "end.jpg"), Buffer.from("end"));
      await assert.rejects(
        () =>
          runKeyframePipeline({
            startPath: path.join(directory, "start.jpg"),
            endPath: path.join(directory, "end.jpg"),
            region: "hips",
            workDir: directory,
            hasKey: () => true,
            sleep: async () => undefined,
            upload: async () => "https://v3.fal.media/up.jpg",
            images: imageGateway(),
            video,
            download: async (_url, dest) => {
              await writeFile(dest, "bytes");
            },
            onProgress() {},
            onClip: (index) => {
              clips.push(index);
            },
          }),
        (error: unknown) => {
          assert.ok(error instanceof MorphError);
          assert.equal(error.stage, "clip 3/17");
          assert.equal(
            error.message,
            "Blocked by the video safety filter (clip 3 of 17). Try different photos.",
          );
          return true;
        },
      );
      assert.deepEqual(clips, [1, 2]);
      assert.equal(video.inputs.length, 3);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
