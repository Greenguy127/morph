import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  SHARE_TOO_LARGE_MESSAGE,
  morphFileName,
  shareOrDownload,
} from "./share-file";

const when = new Date(2026, 11, 15, 19, 12);

describe("morphFileName", () => {
  it("uses the date and minute", () => {
    assert.equal(morphFileName("mp4", when), "morph-2026-12-15-1912.mp4");
    assert.equal(morphFileName("jpg", when), "morph-2026-12-15-1912.jpg");
  });
});

describe("shareOrDownload", () => {
  const blob = new Blob(["video"], { type: "video/mp4" });

  it("shares the file when the browser accepts files", async () => {
    let sharedName = "";
    const result = await shareOrDownload({
      blob,
      filename: "morph-2026-12-15-1912.mp4",
      canShare: (data) => data.files.length === 1,
      share: async (data) => {
        sharedName = data.files[0]?.name ?? "";
      },
      download() {
        throw new Error("should not download");
      },
    });
    assert.equal(result, "shared");
    assert.equal(sharedName, "morph-2026-12-15-1912.mp4");
  });

  it("downloads when file sharing is not supported", async () => {
    let saved = "";
    const result = await shareOrDownload({
      blob,
      filename: "morph-2026-12-15-1912.jpg",
      canShare: () => false,
      share: async () => {
        throw new Error("unavailable");
      },
      download(_blob, filename) {
        saved = filename;
      },
    });
    assert.equal(result, "downloaded");
    assert.equal(saved, "morph-2026-12-15-1912.jpg");
  });

  it("downloads and flags a share that fails, such as a file that is too large", async () => {
    let saved = false;
    const result = await shareOrDownload({
      blob,
      filename: "morph-2026-12-15-1912.mp4",
      canShare: () => true,
      share: async () => {
        throw new Error("Payload too large");
      },
      download() {
        saved = true;
      },
    });
    assert.equal(result, "too-large");
    assert.equal(saved, true);
    assert.match(SHARE_TOO_LARGE_MESSAGE, /too large to share/);
    assert.match(SHARE_TOO_LARGE_MESSAGE, /downloaded instead/);
  });

  it("does not download when the share sheet is cancelled", async () => {
    let saved = false;
    const result = await shareOrDownload({
      blob,
      filename: "morph-2026-12-15-1912.mp4",
      canShare: () => true,
      share: async () => {
        throw new DOMException("The user aborted a request.", "AbortError");
      },
      download() {
        saved = true;
      },
    });
    assert.equal(result, "cancelled");
    assert.equal(saved, false);
  });
});
