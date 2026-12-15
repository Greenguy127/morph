import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

describe("service worker", () => {
  const source = readFileSync(new URL("./sw.js", import.meta.url), "utf8");

  it("uses the morph-v10 cache name", () => {
    assert.match(source, /const CACHE = "morph-v10"/);
    assert.equal(source.includes("morph-v9"), false);
  });

  it("never intercepts /api/ requests", () => {
    assert.match(source, /pathname\.startsWith\("\/api\/"\)/);
  });
});
