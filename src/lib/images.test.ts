import assert from "node:assert/strict";
import { describe, it } from "node:test";
import sharp from "sharp";
import { prepareFrame } from "./images";

async function jpeg(width: number, height: number) {
  return sharp({
    create: {
      width,
      height,
      channels: 3,
      background: { r: 20, g: 80, b: 140 },
    },
  })
    .jpeg()
    .toBuffer();
}

describe("prepareFrame", () => {
  it("scales a small photo up to the model minimum", async () => {
    const output = await prepareFrame(await jpeg(100, 100));
    const meta = await sharp(output).metadata();
    assert.equal(meta.format, "jpeg");
    assert.ok((meta.width ?? 0) >= 300);
    assert.ok((meta.height ?? 0) >= 300);
    assert.equal(meta.width, 300);
    assert.equal(meta.height, 300);
  });

  it("pads an extreme aspect instead of cropping the subject", async () => {
    const output = await prepareFrame(await jpeg(80, 400));
    const meta = await sharp(output).metadata();
    const width = meta.width ?? 0;
    const height = meta.height ?? 0;
    assert.ok(width / height >= 0.4);
    assert.ok(width / height <= 2.5);
    assert.ok(Math.min(width, height) >= 300);
  });

  it("rejects a file that is not an image", async () => {
    await assert.rejects(() => prepareFrame(Buffer.from("not-a-photo")));
  });
});
