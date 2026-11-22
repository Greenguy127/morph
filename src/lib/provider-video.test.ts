import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { MorphError } from "./errors";
import { downloadProviderVideo } from "./provider-video";

function response(body: string, init: { status?: number; headers?: Record<string, string> } = {}) {
  return new Response(body, {
    status: init.status ?? 200,
    headers: init.headers,
  });
}

describe("downloadProviderVideo", () => {
  it("downloads an https fal media URL", async () => {
    const bytes = await downloadProviderVideo(
      "https://v3b.fal.media/files/clip.mp4",
      async () => response("video-bytes"),
    );
    assert.equal(bytes.toString(), "video-bytes");
  });

  it("follows a redirect only when the next host is allowed", async () => {
    const seen: string[] = [];
    const bytes = await downloadProviderVideo(
      "https://queue.fal.run/files/clip.mp4",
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
    assert.equal(bytes.toString(), "ok");
    assert.equal(seen.length, 2);
  });

  it("rejects a redirect onto an arbitrary host", async () => {
    await assert.rejects(
      () =>
        downloadProviderVideo("https://v3.fal.media/files/clip.mp4", async () =>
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
      () => downloadProviderVideo("https://example.com/video.mp4", async () => response("x")),
      (error: unknown) => error instanceof MorphError,
    );
    await assert.rejects(
      () => downloadProviderVideo("http://v3.fal.media/files/clip.mp4", async () => response("x")),
      (error: unknown) => error instanceof MorphError,
    );
    await assert.rejects(
      () =>
        downloadProviderVideo("https://fal.media.evil.example/clip.mp4", async () => response("x")),
      (error: unknown) => error instanceof MorphError,
    );
  });
});
