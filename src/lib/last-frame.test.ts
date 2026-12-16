import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { lastFinishedStill, seekTimeForLastFrame } from "./last-frame";
import type { PartialAsset } from "./partials";

function asset(
  label: string,
  kind: PartialAsset["kind"] = "video",
): PartialAsset {
  return {
    kind,
    label,
    url: `/media/${label}`,
    downloadUrl: `/media/${label}?download=1`,
  };
}

describe("lastFinishedStill", () => {
  it("uses the last finished clip, not the joined file or an earlier clip", () => {
    const chosen = lastFinishedStill([
      asset("Download what finished"),
      asset("Clip 1 of 5"),
      asset("Clip 2 of 5"),
      asset("Keyframe 1 of 16", "image"),
      asset("Keyframe 16 of 16", "image"),
    ]);
    assert.equal(chosen?.label, "Clip 2 of 5");
    assert.equal(chosen?.url, "/media/Clip 2 of 5");
  });

  it("uses the last keyframe when no clip finished", () => {
    const chosen = lastFinishedStill([
      asset("Keyframe 1 of 16", "image"),
      asset("Keyframe 3 of 16", "image"),
    ]);
    assert.equal(chosen?.label, "Keyframe 3 of 16");
    assert.equal(chosen?.kind, "image");
  });

  it("returns nothing when the run produced no still", () => {
    assert.equal(lastFinishedStill([]), null);
    assert.equal(lastFinishedStill([asset("Download what finished")]), null);
  });
});

describe("seekTimeForLastFrame", () => {
  it("stops just before the end so the captured frame is not blank", () => {
    assert.equal(seekTimeForLastFrame(10), 9.95);
    assert.equal(seekTimeForLastFrame(0.04), 0.02);
    assert.equal(seekTimeForLastFrame(0), 0);
    assert.equal(seekTimeForLastFrame(Number.NaN), 0);
  });
});

describe("Download last frame button", () => {
  const source = readFileSync(
    new URL("../components/morph-app.tsx", import.meta.url),
    "utf8",
  );

  it("is offered on a finished video and beside the partial download", () => {
    const labels = source.match(/Download last frame/g) ?? [];
    assert.equal(labels.length, 2);
    const partialAt = source.indexOf("Download what finished");
    const lastFrameAt = source.indexOf("Download last frame");
    assert.ok(partialAt > 0 && lastFrameAt > partialAt);
    assert.ok(source.indexOf("Save video") < source.lastIndexOf("Download last frame"));
  });
});
