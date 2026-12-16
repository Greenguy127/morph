import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { MorphError } from "./errors";
import {
  FAL_ENDPOINT,
  DEFAULT_MORPH_DURATION,
  isMorphDuration,
  promptForRegion,
  FACE_CFG_SCALE,
  FACE_NEGATIVE_PROMPT,
  MORPH_CFG_SCALE,
  MORPH_NEGATIVE_PROMPT,
  REGION_PROMPTS,
  buildMorphInput,
  buildTalkInput,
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
    const input = buildMorphInput("https://cdn.example/a.jpg", "https://cdn.example/b.jpg", "torso");
    assert.equal(FAL_ENDPOINT, "fal-ai/kling-video/v3/pro/image-to-video");
    assert.deepEqual(Object.keys(input).sort(), [
      "cfg_scale",
      "duration",
      "end_image_url",
      "generate_audio",
      "negative_prompt",
      "prompt",
      "start_image_url",
    ]);
    assert.equal(input.duration, DEFAULT_MORPH_DURATION);
    assert.equal(input.duration, "10");
    assert.equal(input.start_image_url, "https://cdn.example/a.jpg");
    assert.equal(input.end_image_url, "https://cdn.example/b.jpg");
    assert.equal(input.generate_audio, false);
    assert.equal(input.cfg_scale, MORPH_CFG_SCALE);
    assert.ok(input.cfg_scale > 0.5 && input.cfg_scale <= 1);
    assert.equal(input.negative_prompt, MORPH_NEGATIVE_PROMPT);
    assert.equal("enable_safety_checker" in input, false);

    // Motion comes first, and the prompt stays short.
    assert.match(REGION_PROMPTS.torso, /^Slow, continuous physical morph/);
    assert.ok(REGION_PROMPTS.torso.length < 800, `prompt is ${REGION_PROMPTS.torso.length} chars`);
    assert.match(REGION_PROMPTS.torso, /torso and arms gradually grow, shrink, stretch, and reshape/);
    assert.match(REGION_PROMPTS.face, /^Gradual, even reshaping of the facial features at a steady pace across the full ten seconds/);
    assert.match(REGION_PROMPTS.face, /head stays still and keeps facing the same direction/);
    assert.match(REGION_PROMPTS.face, /locked, fixed camera/);
    assert.match(REGION_PROMPTS.face, /full, healthy, and natural/);
    assert.doesNotMatch(REGION_PROMPTS.face, /sway|jiggl|skull/i);
    const face = buildMorphInput("https://cdn.example/a.jpg", "https://cdn.example/b.jpg", "face");
    assert.equal(face.negative_prompt, FACE_NEGATIVE_PROMPT);
    assert.equal(face.cfg_scale, FACE_CFG_SCALE);
    assert.ok(FACE_CFG_SCALE > MORPH_CFG_SCALE && FACE_CFG_SCALE <= 1);
    for (const term of ["sunken cheeks", "hollow face", "caved-in face", "gaunt", "skeletal", "collapsing features", "melting features", "sharp jaw ridges", "distorted anatomy", "deformed face", "head turning", "head rotation", "camera movement", "sudden snap", "curtain", "cuts"]) {
      assert.ok(FACE_NEGATIVE_PROMPT.includes(term), term);
    }
    assert.equal(input.negative_prompt, MORPH_NEGATIVE_PROMPT);
    assert.equal(input.cfg_scale, MORPH_CFG_SCALE);
    assert.match(REGION_PROMPTS.hips, /hips and legs gradually grow, shrink, stretch, and reshape/);
    for (const region of ["face", "torso", "hips"] as const) {
      assert.ok(REGION_PROMPTS[region].length < 1100);
      assert.match(REGION_PROMPTS[region], /fully clothed in the same outfit/);
      assert.doesNotMatch(REGION_PROMPTS[region], /curtain|outfit reveal/i);
    }
    assert.equal(input.prompt, REGION_PROMPTS.torso);
    assert.match(REGION_PROMPTS.torso, /fully visible and uncovered/);
    assert.match(REGION_PROMPTS.torso, /swaying and jiggling/);
    assert.match(MORPH_NEGATIVE_PROMPT, /nudity/);
    assert.match(MORPH_NEGATIVE_PROMPT, /see-through clothing/);
    assert.match(MORPH_NEGATIVE_PROMPT, /clothing removal/);

    assert.match(MORPH_NEGATIVE_PROMPT, /curtain/);
    assert.match(MORPH_NEGATIVE_PROMPT, /clothing pulled open/);
    assert.match(MORPH_NEGATIVE_PROMPT, /jacket opening/);
    assert.match(MORPH_NEGATIVE_PROMPT, /instant swap/);
  });
});

describe("runMorph", () => {
  it("polls a saved request and does not submit another clip", async () => {
    let uploads = 0;
    let submits = 0;
    const fake = gateway({
      async upload() {
        uploads += 1;
        return "https://v3.fal.media/a.jpg";
      },
      async submit() {
        submits += 1;
        return { requestId: "new" };
      },
      async result(requestId: string) {
        return { videoUrl: `https://v3.fal.media/${requestId}.mp4` };
      },
    });
    const url = await runMorph({
      start: new Blob(["x"]),
      end: new Blob(["y"]),
      gateway: fake,
      region: "torso",
      resumeRequestId: "already-paid",
      hasKey: () => true,
      sleep: async () => undefined,
      onProgress() {},
    });
    assert.equal(uploads, 0);
    assert.equal(submits, 0);
    assert.equal(url, "https://v3.fal.media/already-paid.mp4");
  });

  it("does not call fal when FAL_KEY is missing", async () => {
    let uploads = 0;
    await assert.rejects(
      () =>
        runMorph({
          region: "torso",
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
      region: "torso",
      start: new Blob(["start"]),
      end: new Blob(["end"]),
      hasKey: () => true,
      gateway: fake,
      onProgress() {},
    });
    assert.equal(url, "https://v3.fal.media/files/out.mp4");
    assert.equal(fake.submitted?.start_image_url.endsWith(".jpg"), true);
    assert.equal(fake.submitted?.end_image_url?.endsWith(".jpg"), true);
    assert.equal(fake.submitted?.duration, "10");
    assert.equal(fake.submitted?.generate_audio, false);
    assert.equal("enable_safety_checker" in (fake.submitted ?? {}), false);
  });

  it("reports the queue, then returns when the job completes", async () => {
    const messages: string[] = [];
    let checks = 0;
    const url = await runMorph({
      region: "torso",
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
          region: "torso",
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
          region: "torso",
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
        assert.equal(error.stage, "video");
        assert.equal(
          error.message,
          "Blocked by the video safety filter. Try different photos.",
        );
        return true;
      },
    );
  });

  it("names Talk only when the video safety filter blocks that clip", async () => {
    await assert.rejects(
      () =>
        runMorph({
          mode: "talk",
          region: "face",
          start: new Blob(["a"]),
          voice: { text: "Hello", voice: "auto" },
          hasKey: () => true,
          onProgress() {},
          gateway: gateway({
            async status() {
              throw new Error("content policy violation");
            },
          }),
        }),
      (error: unknown) => {
        assert.ok(error instanceof MorphError);
        assert.equal(error.stage, "talk");
        assert.equal(
          error.message,
          "Blocked by the video safety filter during Talk only. Try different photos.",
        );
        return true;
      },
    );
  });
});

describe("video length", () => {
  it("allows only 5 or 10 seconds", () => {
    assert.equal(isMorphDuration("5"), true);
    assert.equal(isMorphDuration("10"), true);
    for (const bad of ["3", "15", "7", "", 5, null, undefined]) {
      assert.equal(isMorphDuration(bad), false, String(bad));
    }
  });

  it("sends the chosen length as the string duration Kling expects", () => {
    for (const d of ["5", "10"] as const) {
      const input = buildMorphInput("https://cdn.example/a.jpg", "https://cdn.example/b.jpg", "face", d);
      assert.equal(input.duration, d);
    }
    assert.equal(buildMorphInput("a", "b", "torso").duration, "10");
  });

  it("adapts the face prompt to the chosen length", () => {
    assert.match(promptForRegion("face", "5"), /across the full five seconds/);
    assert.doesNotMatch(promptForRegion("face", "5"), /ten seconds/);
    assert.match(promptForRegion("face", "10"), /across the full ten seconds/);
    for (const region of ["torso", "hips"] as const) {
      assert.doesNotMatch(promptForRegion(region, "5"), /ten seconds|10 seconds/);
    }
  });
});

describe("talk only", () => {
  it("builds a start-image-only request with audio and the spoken line", () => {
    const input = buildTalkInput("https://cdn.example/a.jpg", "5", {
      text: "Hello there!",
      voice: "male",
    });
    assert.equal("end_image_url" in input, false);
    assert.equal(input.generate_audio, true);
    assert.equal(input.duration, "5");
    assert.equal(input.start_image_url, "https://cdn.example/a.jpg");
    assert.match(input.prompt, /talks naturally to the camera/);
    assert.match(input.prompt, /no morphing/);
    assert.match(input.prompt, /\[Character A: the person in the frame, male voice\]: "hello there!"/);
    assert.match(input.negative_prompt, /morphing/);
    assert.match(input.negative_prompt, /sunken cheeks/);
    assert.match(input.negative_prompt, /melting features/);
    assert.doesNotMatch(input.negative_prompt, /head turning/);
    assert.equal("enable_safety_checker" in input, false);
  });

  it("uploads one photo in talk mode and sends no end image", async () => {
    let uploads = 0;
    const fake = gateway({
      async upload(file: Blob) {
        uploads += 1;
        return `https://v3.fal.media/${file.size}.jpg`;
      },
    });
    await runMorph({
      mode: "talk",
      region: "face",
      start: new Blob(["a"]),
      voice: { text: "Hi", voice: "auto" },
      hasKey: () => true,
      onProgress() {},
      gateway: fake,
    });
    assert.equal(uploads, 1);
    assert.equal("end_image_url" in (fake.submitted ?? {}), false);
    assert.equal(fake.submitted?.generate_audio, true);
  });

  it("keeps the transform request unchanged with both frames", async () => {
    const fake = gateway();
    await runMorph({
      region: "torso",
      start: new Blob(["a"]),
      end: new Blob(["bb"]),
      hasKey: () => true,
      onProgress() {},
      gateway: fake,
    });
    assert.equal(typeof fake.submitted?.end_image_url, "string");
    assert.equal(fake.submitted?.generate_audio, false);
  });
});
