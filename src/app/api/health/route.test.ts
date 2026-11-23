import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

describe("GET /api/health", () => {
  const source = readFileSync(new URL("./route.ts", import.meta.url), "utf8");

  it("is a public no-store JSON health check", () => {
    assert.match(source, /export async function GET/);
    assert.match(source, /Cache-Control": "no-store"/);
    assert.match(source, /\{\s*ok:\s*true\s*\}/);
    assert.equal(/MORPH_PASSCODE|passcodeOk|FAL_KEY/.test(source), false);
  });
});
