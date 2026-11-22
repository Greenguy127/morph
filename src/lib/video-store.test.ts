import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { saveVideo, videoFilePath, videoResponse } from "./video-store";

describe("video store", () => {
  it("serves the saved bytes for playback and download", async () => {
    const bytes = Buffer.from("watermarked-video-bytes");
    const id = await saveVideo(bytes);
    const inline = await videoResponse(
      id,
      new Request(`http://localhost/api/videos/${id}`),
    );
    const saved = await videoResponse(
      id,
      new Request(`http://localhost/api/videos/${id}?download=1`),
    );
    assert.equal(inline.status, 200);
    assert.equal(saved.status, 200);
    assert.equal(Buffer.from(await inline.arrayBuffer()).equals(bytes), true);
    assert.equal(Buffer.from(await saved.arrayBuffer()).equals(bytes), true);
    assert.match(saved.headers.get("content-disposition") ?? "", /attachment/);
    assert.match(saved.headers.get("content-disposition") ?? "", /morph\.mp4/);
    assert.match(inline.headers.get("content-disposition") ?? "", /inline/);
  });

  it("supports a byte range for inline playback", async () => {
    const bytes = Buffer.from("0123456789abcdef");
    const id = await saveVideo(bytes);
    const ranged = await videoResponse(
      id,
      new Request(`http://localhost/api/videos/${id}`, {
        headers: { range: "bytes=0-3" },
      }),
    );
    assert.equal(ranged.status, 206);
    assert.equal(Buffer.from(await ranged.arrayBuffer()).toString(), "0123");
    assert.equal(ranged.headers.get("content-range"), `bytes 0-3/${bytes.length}`);
  });

  it("rejects ids that escape the video directory", () => {
    assert.equal(videoFilePath("../secret"), null);
    assert.equal(videoFilePath("not-a-uuid"), null);
  });
});
