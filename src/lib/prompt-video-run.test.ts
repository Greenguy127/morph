import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { MorphError } from "./errors";
import type { PromptVideoInput } from "./prompt-video";
import { runPromptVideo, type PromptVideoGateway } from "./prompt-video-run";

describe("runPromptVideo", () => {
  it("uploads prepared clips, clones voices, and never sends a safety switch", async () => {
    const workDir = await mkdtemp(path.join(tmpdir(), "morph-prompt-run-"));
    const submitted: PromptVideoInput[] = [];
    const voices: string[] = [];
    const gateway: PromptVideoGateway = {
      async upload(file) {
        return `https://example.com/${file instanceof File ? file.name : "clip"}`;
      },
      async createVoice(voiceUrl) {
        voices.push(voiceUrl);
        return `voice-${voices.length}`;
      },
      async submit(input) {
        submitted.push(input);
        return { requestId: "req-1" };
      },
      async status() {
        return { status: "COMPLETED" };
      },
      async result() {
        return { videoUrl: "https://v3.fal.media/files/out.mp4" };
      },
      async cancel() {},
    };
    try {
      await writeFile(path.join(workDir, "upload-1"), "clip");
      const raw = await runPromptVideo({
        prompt: "A person waves.",
        duration: "5",
        videos: [{ path: path.join(workDir, "upload-1"), label: "Video 1" }],
        workDir,
        gateway,
        hasKey: () => true,
        sleep: async () => undefined,
        prepare: async ({ outputPath }) => {
          await writeFile(outputPath, "prepared");
          return { clipPath: outputPath, seconds: 6, canCloneVoice: true };
        },
        download: async (_url, dest) => {
          await writeFile(dest, "raw-video");
        },
        onProgress: () => undefined,
      });
      assert.equal(raw.endsWith("prompt-raw.mp4"), true);
      assert.equal(voices.length, 1);
      assert.equal(submitted.length, 1);
      assert.equal(submitted[0]?.elements?.[0]?.voice_id, "voice-1");
      assert.equal("enable_safety_checker" in (submitted[0] ?? {}), false);
    } finally {
      await rm(workDir, { recursive: true, force: true });
    }
  });

  it("does not call fal when FAL_KEY is missing", async () => {
    let uploads = 0;
    await assert.rejects(
      () =>
        runPromptVideo({
          prompt: "A quiet street.",
          duration: "5",
          videos: [],
          workDir: "/tmp",
          hasKey: () => false,
          gateway: {
            async upload() {
              uploads += 1;
              return "https://example.com/x";
            },
            async createVoice() {
              return "voice";
            },
            async submit() {
              return { requestId: "x" };
            },
            async status() {
              return { status: "COMPLETED" };
            },
            async result() {
              return { videoUrl: "https://example.com/v.mp4" };
            },
            async cancel() {},
          },
          download: async () => undefined,
          onProgress: () => undefined,
        }),
      (error: unknown) =>
        error instanceof MorphError && /FAL_KEY/.test(error.message),
    );
    assert.equal(uploads, 0);
  });

  it("maps a safety block on the video step", async () => {
    const workDir = await mkdtemp(path.join(tmpdir(), "morph-prompt-safe-"));
    try {
      await assert.rejects(
        () =>
          runPromptVideo({
            prompt: "A quiet street.",
            duration: "5",
            videos: [],
            workDir,
            hasKey: () => true,
            sleep: async () => undefined,
            gateway: {
              async upload() {
                return "https://example.com/x";
              },
              async createVoice() {
                return "voice";
              },
              async submit() {
                throw new Error("blocked by safety checker");
              },
              async status() {
                return { status: "COMPLETED" };
              },
              async result() {
                return { videoUrl: "" };
              },
              async cancel() {},
            },
            download: async () => undefined,
            onProgress: () => undefined,
          }),
        (error: unknown) =>
          error instanceof MorphError &&
          error.kind === "safety" &&
          error.stage === "prompt-video" &&
          /video safety filter/.test(error.message),
      );
    } finally {
      await rm(workDir, { recursive: true, force: true });
    }
  });
});
