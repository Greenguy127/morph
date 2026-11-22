import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

describe("photo picker", () => {
  it("offers the gallery without forcing the camera", () => {
    const source = readFileSync(
      new URL("./morph-app.tsx", import.meta.url),
      "utf8",
    );
    assert.match(source, /type="file"/);
    assert.match(source, /accept="image\/\*"/);
    assert.equal(/capture\s*=/.test(source), false);
  });
});
