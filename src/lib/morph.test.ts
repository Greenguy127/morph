import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { MorphError } from "./errors";
import {
  FAL_ENDPOINT,
  MORPH_DURATION_SECONDS,
  MORPH_PROMPT,
  buildMorphInput,
  runMorph,
  type FalGateway,
  type MorphInput,
} from "./morph";

function gateway(overrides: Partial<FalGateway> = {}): FalGateway & {
  submitted?: MorphInput;
  cancelled: number;
} {
  const fake = {
    cancelled: 0,
    submitted: undefined as MorphInput | undefined,
    async upload(file: Blob) {
      assert.ok(file.size > 0);
      return `https://v3.fal.media/${file.size}.jpg`;
    },
    async submit(input: MorphInput) {
      fake.submitted = input;
      return { requestId: "req_1" };
    },
    async status() {
      return { status: "COMPLETED" as const };
    },
    async result() {
      return { videoUrl: "https://v3.fal.media/files/out.mp4" };
    },
    async cancel() {
      fake.cancelled += 1;
    },
    ...overrides,
  };
  return fake;
}

describe("buildMorphInput", () => {
  it("locks the first frame, last frame, and a 10 second duration", () => {
    const input = buildMorphInput("https://cdn.example/a.jpg", "https://cdn.example/b.jpg");
    assert.equal(FAL_ENDPOINT, "kling/v4/image-to-video");
    assert.deepEqual(Object.keys(input).sort(), [
      "duration",
      "end_image_url",
      "prompt",
      "resolution",
      "start_image_url",
    ]);
    assert.equal(input.duration, MORPH_DURATION_SECONDS);
    assert.equal(input.duration, 10);
    assert.equal(input.start_image_url, "https://cdn.example/a.jpg");
    assert.equal(input.end_image_url, "https://cdn.example/b.jpg");
    assert.equal(input.resolution, "1080p");
    assert.equal("enable_safety_checker" in input, false);
    assert.equal("negative_prompt" in input, false);
    assert.equal("cfg_scale" in input, false);
    assert.match(MORPH_PROMPT, /continuous, unbroken camera shot/);
    assert.match(MORPH_PROMPT, /grows, shrinks, stretches, and reshapes/);
    assert.match(MORPH_PROMPT, /proportions, size, and silhouette/);
    assert.match(MORPH_PROMPT, /sways and jiggles/);
    assert.match(MORPH_PROMPT, /person becomes another person/);
    assert.match(MORPH_PROMPT, /person becomes a creature/);
    assert.match(MORPH_PROMPT, /creature becomes another creature/);
    assert.match(MORPH_PROMPT, /Do not use cuts, scene transitions, fades, dissolves, wipes, flashes, or instant swaps/);
    assert.match(MORPH_PROMPT, /curtain, cloth, clothing, or fabric falling over/);
    assert.match(MORPH_PROMPT, /reveal the next form/);
  });
});

describe("runMorph", () => {
  it("does not call fal when FAL_KEY is missing", async () => {
    let uploads = 0;
    await assert.rejects(
      () =>
        runMorph({
          start: new Blob(["a"]),
          end: new Blob(["b"]),
          hasKey: () => false,
          onProgress() {},
          gateway: gateway({
            async upload() {
              uploads += 1;
              return "https://v3.fal.media/a.jpg";
            },
          }),
        }),
      (error: unknown) => {
        assert.ok(error instanceof MorphError);
        assert.equal(error.kind, "config");
        return true;
      },
    );
    assert.equal(uploads, 0);
  });

  it("submits image 1 as the first frame and image 2 as the last frame", async () => {
    const fake = gateway();
    const url = await runMorph({
      start: new Blob(["start"]),
      end: new Blob(["end"]),
      hasKey: () => true,
      gateway: fake,
      onProgress() {},
    });
    assert.equal(url, "https://v3.fal.media/files/out.mp4");
    assert.equal(fake.submitted?.start_image_url.endsWith(".jpg"), true);
    assert.equal(fake.submitted?.end_image_url.endsWith(".jpg"), true);
    assert.equal(fake.submitted?.duration, 10);
    assert.equal("enable_safety_checker" in (fake.submitted ?? {}), false);
  });

  it("reports the queue, then returns when the job completes", async () => {
    const messages: string[] = [];
    let checks = 0;
    const url = await runMorph({
      start: new Blob(["a"]),
      end: new Blob(["b"]),
      hasKey: () => true,
      pollMs: 1,
      sleep: async () => {},
      onProgress: (update) => messages.push(update.message),
      gateway: gateway({
        async status() {
          checks += 1;
          if (checks === 1) return { status: "IN_QUEUE", queuePosition: 2 };
          if (checks === 2) return { status: "IN_PROGRESS" };
          return { status: "COMPLETED" };
        },
      }),
    });
    assert.equal(url.includes("fal.media"), true);
    assert.match(messages.join("\n"), /position 2/);
    assert.match(messages.join("\n"), /Transforming the subject/);
  });

  it("cancels a job that exceeds the timeout", async () => {
    let now = 0;
    const fake = gateway({
      async status() {
        return { status: "IN_PROGRESS" };
      },
    });
    await assert.rejects(
      () =>
        runMorph({
          start: new Blob(["a"]),
          end: new Blob(["b"]),
          hasKey: () => true,
          gateway: fake,
          timeoutMs: 1000,
          now: () => now,
          sleep: async () => {
            now += 1001;
          },
          onProgress() {},
        }),
      (error: unknown) => error instanceof MorphError && error.kind === "timeout",
    );
    assert.equal(fake.cancelled, 1);
  });

  it("turns a provider safety block into a friendly error", async () => {
    await assert.rejects(
      () =>
        runMorph({
          start: new Blob(["a"]),
          end: new Blob(["b"]),
          hasKey: () => true,
          onProgress() {},
          gateway: gateway({
            async status() {
              throw new Error("content_policy_violation from the safety checker");
            },
          }),
        }),
      (error: unknown) => {
        assert.ok(error instanceof MorphError);
        assert.equal(error.kind, "safety");
        assert.match(error.message, /safety filter/);
        return true;
      },
    );
  });
});
