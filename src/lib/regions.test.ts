import assert from "node:assert/strict";
import { describe, it } from "node:test";
import sharp from "sharp";
import {
  cropToPixels,
  extractCrop,
  matchRectAspects,
  orientImage,
} from "./images";
import {
  cropAspect,
  moveCrop,
  parseCrop,
  presetCrop,
  resizeCrop,
  withAspect,
} from "./regions";

const portrait = { width: 600, height: 900 };
const landscape = { width: 1200, height: 600 };

describe("preset crops", () => {
  it("stacks face, torso, and hips from top to bottom with a 3:4 shape", () => {
    const face = presetCrop("face", portrait);
    const torso = presetCrop("torso", portrait);
    const hips = presetCrop("hips", portrait);
    assert.equal(face.y, 0);
    assert.ok(face.y < torso.y && torso.y < hips.y);
    assert.ok(hips.y + hips.h > 0.99);
    for (const crop of [face, torso, hips]) {
      assert.ok(Math.abs(cropAspect(crop, portrait) - 0.75) < 0.01);
    }
  });

  it("keeps the preset inside a wide photo", () => {
    const face = presetCrop("face", landscape);
    assert.ok(face.x >= 0 && face.x + face.w <= 1.0001);
    assert.ok(Math.abs(cropAspect(face, landscape) - 0.75) < 0.01);
  });
});

describe("crop adjustments", () => {
  it("moves a crop but keeps it inside the photo", () => {
    const crop = presetCrop("torso", portrait);
    const moved = moveCrop(crop, 5, -5);
    assert.ok(moved.x + moved.w <= 1.0001);
    assert.equal(moved.y, 0);
  });

  it("resizes from a corner and keeps the aspect ratio", () => {
    const crop = presetCrop("hips", portrait);
    // The hips preset touches the bottom edge, so grow from the top-left corner.
    const bigger = resizeCrop(crop, "nw", crop.x - crop.w * 0.2, crop.y - crop.h * 0.2, portrait);
    assert.ok(bigger.w > crop.w);
    assert.ok(Math.abs(cropAspect(bigger, portrait) - cropAspect(crop, portrait)) < 0.01);
  });

  it("matches the other photo's crop to a new aspect", () => {
    const crop = presetCrop("face", portrait);
    const changed = withAspect(crop, portrait, 1.2);
    assert.ok(Math.abs(cropAspect(changed, portrait) - 1.2) < 0.01);
  });

  it("rejects malformed crop JSON", () => {
    assert.equal(parseCrop("nope"), null);
    assert.equal(parseCrop(JSON.stringify({ x: 0, y: 0, w: 2, h: 0.5 })), null);
    assert.deepEqual(parseCrop(JSON.stringify({ x: 0.1, y: 0.1, w: 0.5, h: 0.5 })), {
      x: 0.1,
      y: 0.1,
      w: 0.5,
      h: 0.5,
    });
  });
});

describe("server crops", () => {
  it("cuts both photos to the same shape and at least 300px", async () => {
    const a = await sharp({ create: { width: 600, height: 900, channels: 3, background: "#444" } }).jpeg().toBuffer();
    const b = await sharp({ create: { width: 1000, height: 700, channels: 3, background: "#666" } }).jpeg().toBuffer();
    const oa = await orientImage(a);
    const ob = await orientImage(b);
    const [ra, rb] = matchRectAspects(
      cropToPixels(presetCrop("face", oa), oa),
      cropToPixels({ x: 0, y: 0, w: 1, h: 0.5 }, ob),
    );
    assert.ok(Math.abs(ra.width / ra.height - rb.width / rb.height) < 0.01);
    const out = await sharp(await extractCrop(oa, ra)).metadata();
    assert.ok(Math.min(out.width ?? 0, out.height ?? 0) >= 300);
    assert.ok(Math.abs((out.width ?? 0) / (out.height ?? 1) - ra.width / ra.height) < 0.01);
  });
});
