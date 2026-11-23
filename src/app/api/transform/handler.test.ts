import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { MorphError } from "@/lib/errors";
import { handleTransform, type TransformDeps } from "./handler";

function photo(name: string) {
  return new File([new Uint8Array([1, 2, 3, 4])], name, { type: "image/jpeg" });
}

function request(fields: Record<string, File | string> = {}) {
  const form = new FormData();
  for (const [key, value] of Object.entries(fields)) form.set(key, value);
  return new Request("http://localhost/api/transform", { method: "POST", body: form });
}

async function events(response: Response) {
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
    prepare: async (input) => input,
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
  it("asks for both photos", async () => {
    const response = await handleTransform(request(), deps());
    assert.equal(response.status, 400);
    const body = (await response.json()) as { error: string };
    assert.match(body.error, /box 1/);
  });

  it("stops before fal when FAL_KEY is missing", async () => {
    let ran = false;
    const response = await handleTransform(
      request({ image1: photo("a.jpg"), image2: photo("b.jpg") }),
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
      request({ image1: photo("a.jpg"), image2: photo("b.jpg") }),
      fake,
    );
    assert.equal(response.status, 200);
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

  it("does not save a video when the safety filter blocks it", async () => {
    const fake = deps({
      async run() {
        throw new MorphError(
          "safety",
          "This transformation was blocked by the safety filter. Try different photos.",
        );
      },
    });
    const response = await handleTransform(
      request({ image1: photo("a.jpg"), image2: photo("b.jpg") }),
      fake,
    );
    const payload = await events(response);
    const error = payload.find((item) => item.type === "error");
    assert.match(String(error?.message), /safety filter/);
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
      request({ image1: photo("a.jpg"), image2: photo("b.jpg") }),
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
});
