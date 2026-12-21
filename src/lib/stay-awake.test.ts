import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import {
  noteJobFinished,
  noteJobStarted,
  publicOrigin,
  resetStayAwakeForTests,
  setStayAwakeFetch,
  shouldStayAwake,
  STAY_AWAKE_AFTER_MS,
} from "./stay-awake";

describe("publicOrigin", () => {
  it("uses the public Render URL and ignores loopback", () => {
    assert.equal(
      publicOrigin({ RENDER_EXTERNAL_URL: "https://morph-vlde.onrender.com" }),
      "https://morph-vlde.onrender.com",
    );
    assert.equal(
      publicOrigin({
        MORPH_PUBLIC_URL: "https://example.com/morph",
        RENDER_EXTERNAL_URL: "https://morph-vlde.onrender.com",
      }),
      "https://example.com",
    );
    assert.equal(publicOrigin({ RENDER_EXTERNAL_URL: "http://127.0.0.1:47231" }), null);
    assert.equal(publicOrigin({ RENDER_EXTERNAL_URL: "http://localhost:10000" }), null);
    assert.equal(publicOrigin({}), null);
  });
});

describe("pulseStayAwake", () => {
  const previous = process.env.MORPH_PUBLIC_URL;
  const previousRender = process.env.RENDER_EXTERNAL_URL;

  afterEach(() => {
    resetStayAwakeForTests();
    if (previous === undefined) delete process.env.MORPH_PUBLIC_URL;
    else process.env.MORPH_PUBLIC_URL = previous;
    if (previousRender === undefined) delete process.env.RENDER_EXTERNAL_URL;
    else process.env.RENDER_EXTERNAL_URL = previousRender;
  });

  it("pings the public health URL only while a job or its result still matters", async () => {
    process.env.MORPH_PUBLIC_URL = "https://morph-vlde.onrender.com";
    delete process.env.RENDER_EXTERNAL_URL;
    const seen: string[] = [];
    setStayAwakeFetch((async (url: string) => {
      seen.push(String(url));
      return new Response("ok");
    }) as typeof fetch);

    assert.equal(shouldStayAwake(), false);

    noteJobStarted();
    assert.deepEqual(seen, ["https://morph-vlde.onrender.com/api/health"]);

    noteJobFinished();
    assert.equal(shouldStayAwake(), true);
    assert.ok(STAY_AWAKE_AFTER_MS >= 60 * 60 * 1000);
    assert.equal(seen.length, 2);
  });
});
