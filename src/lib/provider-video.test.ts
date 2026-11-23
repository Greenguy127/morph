import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { MorphError } from "./errors";
import { downloadProviderVideo } from "./provider-video";

function response(body: string, init: { status?: number; headers?: Record<string, string> } = {}) {
  return new Response(body, {
    status: init.status ?? 200,
    headers: init.headers,
  });
}

let dir: string;
let dest: string;
let count = 0;

describe("downloadProviderVideo", () => {
  before(async () => {
    dir = await mkdtemp(path.join(tmpdir(), "morph-dl-test-"));
  });
  after(async () => {
    await rm(dir, { recursive: true, force: true });
  });
  const nextDest = () => {
    count += 1;
    dest = path.join(dir, `out-${count}.mp4`);
    return dest;
  };

  it("downloads an https fal media URL", async () => {
    const written = await downloadProviderVideo(
      "https://v3b.fal.media/files/clip.mp4",
      nextDest(),
      async () => response("video-bytes"),
    );
    assert.equal(written, 11);
    assert.equal((await readFile(dest)).toString(), "video-bytes");
  });

  it("follows a redirect only when the next host is allowed", async () => {
    const seen: string[] = [];
    await downloadProviderVideo(
      "https://queue.fal.run/files/clip.mp4",
      nextDest(),
      async (input) => {
        const url = input.toString();
        seen.push(url);
        if (seen.length === 1) {
          return response("", {
            status: 302,
            headers: { location: "https://v3.fal.media/files/clip.mp4" },
          });
        }
        return response("ok");
      },
    );
    assert.equal((await readFile(dest)).toString(), "ok");
    assert.equal(seen.length, 2);
  });

  it("rejects a redirect onto an arbitrary host", async () => {
    await assert.rejects(
      () =>
        downloadProviderVideo("https://v3.fal.media/files/clip.mp4", nextDest(), async () =>
          response("", {
            status: 302,
            headers: { location: "http://169.254.169.254/latest/meta-data" },
          }),
        ),
      (error: unknown) => error instanceof MorphError && error.kind === "result",
    );
  });

  it("rejects hosts that are not the provider", async () => {
    await assert.rejects(
      () => downloadProviderVideo("https://example.com/video.mp4", nextDest(), async () => response("x")),
      (error: unknown) => error instanceof MorphError,
    );
    await assert.rejects(
      () => downloadProviderVideo("http://v3.fal.media/files/clip.mp4", nextDest(), async () => response("x")),
      (error: unknown) => error instanceof MorphError,
    );
    await assert.rejects(
      () =>
        downloadProviderVideo("https://fal.media.evil.example/clip.mp4", nextDest(), async () => response("x")),
      (error: unknown) => error instanceof MorphError,
    );
  });

  it("streams the body to disk and refuses an empty download", async () => {
    await assert.rejects(
      () =>
        downloadProviderVideo(
          "https://v3.fal.media/files/clip.mp4",
          nextDest(),
          async () => response(""),
        ),
      (error: unknown) => error instanceof MorphError && error.kind === "result",
    );
    await assert.rejects(() => stat(dest));
  });

  it("stops and removes the file when the stream grows past the cap", async () => {
    const chunk = new Uint8Array(8 * 1024 * 1024);
    let sent = 0;
    const body = new ReadableStream({
      pull(controller) {
        if (sent >= 14) {
          controller.close();
          return;
        }
        sent += 1;
        controller.enqueue(chunk);
      },
    });
    await assert.rejects(
      () =>
        downloadProviderVideo(
          "https://v3.fal.media/files/clip.mp4",
          nextDest(),
          async () => new Response(body, { status: 200 }),
        ),
      (error: unknown) =>
        error instanceof MorphError && /too large/.test(error.message),
    );
    await assert.rejects(() => stat(dest));
  });
});
