import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import {
  APP_SHARE_TEXT,
  APP_SHARE_TITLE,
  LINK_COPIED_MESSAGE,
  SHARE_TOO_LARGE_MESSAGE,
  appShareData,
  morphFileName,
  shareApp,
  shareOrDownload,
} from "./share-file";

const when = new Date(2026, 11, 15, 19, 12);

describe("shareApp", () => {
  it("shares only the site origin, title, and a short line", async () => {
    const data = appShareData("https://morph.example/app?passcode=hunter2#secret");
    assert.deepEqual(data, {
      title: APP_SHARE_TITLE,
      text: APP_SHARE_TEXT,
      url: "https://morph.example",
    });
    assert.equal(data.title, "Morph");
    assert.equal(data.text, "Open Morph");
    const packed = JSON.stringify(data);
    assert.equal(packed.includes("passcode"), false);
    assert.equal(packed.includes("hunter2"), false);
    assert.equal(packed.includes("secret"), false);
    assert.equal(data.url.includes("?"), false);

    let shared = "";
    const result = await shareApp({
      origin: "https://morph.example/app?passcode=hunter2",
      share: async (payload) => {
        shared = JSON.stringify(payload);
      },
      copy: async () => {
        throw new Error("should not copy");
      },
    });
    assert.equal(result, "shared");
    assert.equal(shared.includes("passcode"), false);
    assert.equal(shared.includes("hunter2"), false);
  });

  it("copies the link when Web Share is unavailable", async () => {
    let copied = "";
    const result = await shareApp({
      origin: "https://morph.example",
      copy: async (url) => {
        copied = url;
      },
    });
    assert.equal(result, "copied");
    assert.equal(copied, "https://morph.example");
    assert.equal(LINK_COPIED_MESSAGE, "Link copied");
  });

  it("does not copy when the share sheet is cancelled", async () => {
    let copied = false;
    const result = await shareApp({
      origin: "https://morph.example",
      share: async () => {
        throw new DOMException("The user aborted a request.", "AbortError");
      },
      copy: async () => {
        copied = true;
      },
    });
    assert.equal(result, "cancelled");
    assert.equal(copied, false);
  });

  it("is in the page header, including before the access code", () => {
    const source = readFileSync(
      new URL("../components/morph-app.tsx", import.meta.url),
      "utf8",
    );
    assert.match(source, /Share app/);
    assert.match(source, /FAL_BILLING_URL/);
    assert.match(source, /target="_blank"/);
    assert.match(source, /rel="noopener noreferrer"/);
    assert.match(source, /Add credits/);
    assert.match(source, /origin: location\.origin/);
    assert.equal((source.match(/\{header\}/g) ?? []).length, 3);
    assert.match(source, /if \(!passcode\) \{[\s\S]{0,240}\{header\}/);
  });
});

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
