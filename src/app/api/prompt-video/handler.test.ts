import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { disposeTransformJobsForTests, getTransformJob } from "@/lib/jobs";
import { handlePromptVideo, type PromptVideoDeps } from "./handler";

after(() => {
  disposeTransformJobsForTests();
});

function request(fields: Record<string, File | string>) {
  const form = new FormData();
  for (const [key, value] of Object.entries(fields)) form.set(key, value);
  return new Request("http://localhost/api/prompt-video", {
    method: "POST",
    body: form,
  });
}

function deps(overrides: Partial<PromptVideoDeps> = {}): PromptVideoDeps & {
  runs: number;
  watermarked: string[];
} {
  const state = { runs: 0, watermarked: [] as string[] };
  return {
    get runs() {
      return state.runs;
    },
    watermarked: state.watermarked,
    hasKey: () => true,
    async run({ workDir }) {
      state.runs += 1;
      const raw = path.join(workDir, "prompt-raw.mp4");
      await writeFile(raw, "provider-video");
      return raw;
    },
    async watermark(inputPath, outputPath) {
      state.watermarked.push((await readFile(inputPath)).toString());
      await writeFile(outputPath, "marked-video");
    },
    async reserve() {
      const directory = await mkdtemp(path.join(tmpdir(), "morph-prompt-slot-"));
      const partPath = path.join(directory, "slot.part");
      return {
        id: "22222222-2222-4222-8222-222222222222",
        partPath,
        async commit() {
          await rm(directory, { recursive: true, force: true });
        },
        async abort() {
          await rm(directory, { recursive: true, force: true });
        },
      };
    },
    ...overrides,
  };
}

async function waitForJob(jobId: string) {
  for (let i = 0; i < 40; i += 1) {
    const job = getTransformJob(jobId);
    if (job && job.status !== "running") return job;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error("job did not finish");
}

describe("handlePromptVideo", () => {
  it("rejects a flagged prompt before any paid call", async () => {
    const fake = deps();
    const response = await handlePromptVideo(
      request({ prompt: "a nude scene in the park", duration: "5" }),
      fake,
    );
    assert.equal(response.status, 400);
    const body = (await response.json()) as { error: string };
    assert.match(body.error, /blocked by moderation/);
    assert.equal(fake.runs, 0);
  });

  it("requires permission when a video is attached", async () => {
    const fake = deps();
    const video = new File([new Uint8Array([1, 2, 3, 4])], "person.mp4", {
      type: "video/mp4",
    });
    const response = await handlePromptVideo(
      request({ prompt: "A person waves hello.", duration: "5", video1: video }),
      fake,
    );
    assert.equal(response.status, 400);
    assert.match(
      ((await response.json()) as { error: string }).error,
      /permission/,
    );
    assert.equal(fake.runs, 0);
  });

  it("watermarks the finished video and does not call fal in the test double path", async () => {
    const fake = deps();
    const response = await handlePromptVideo(
      request({ prompt: "A person walks through a quiet park.", duration: "10" }),
      fake,
    );
    assert.equal(response.status, 202);
    const { jobId } = (await response.json()) as { jobId: string };
    const job = await waitForJob(jobId);
    assert.equal(job.status, "complete");
    assert.deepEqual(fake.watermarked, ["provider-video"]);
    assert.equal(job.videoUrl, "/api/videos/22222222-2222-4222-8222-222222222222");
  });

  it("stops before fal when FAL_KEY is missing", async () => {
    const fake = deps({ hasKey: () => false });
    const response = await handlePromptVideo(
      request({ prompt: "A quiet park.", duration: "5" }),
      fake,
    );
    assert.equal(response.status, 503);
    assert.match(((await response.json()) as { error: string }).error, /FAL_KEY/);
    assert.equal(fake.runs, 0);
  });
});
