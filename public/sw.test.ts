import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

describe("service worker", () => {
  const source = readFileSync(new URL("./sw.js", import.meta.url), "utf8");

  it("uses the morph-v13 cache name", () => {
    assert.match(source, /const CACHE = "morph-v13"/);
    assert.equal(source.includes("morph-v12"), false);
  });

  it("never intercepts /api/ requests", () => {
    assert.match(source, /pathname\.startsWith\("\/api\/"\)/);
  });
});
