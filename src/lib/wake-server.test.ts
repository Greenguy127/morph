import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  HEALTH_PATH,
  isNoResponseNetworkError,
  reachServerMessage,
  waitForHealth,
} from "./wake-server";

describe("reachServerMessage", () => {
  it("mentions the Morph server when the device is online", () => {
    assert.match(reachServerMessage(true), /Couldn't reach the Morph server/);
  });

  it("mentions offline only when the device is offline", () => {
    assert.match(reachServerMessage(false), /appear to be offline/);
  });
});

describe("isNoResponseNetworkError", () => {
  it("detects a fetch that never got a response", () => {
    assert.equal(
      isNoResponseNetworkError(new TypeError("Failed to fetch")),
      true,
    );
    assert.equal(isNoResponseNetworkError(new TypeError("Load failed")), true);
    assert.equal(
      isNoResponseNetworkError(new TypeError("NetworkError when attempting to fetch resource.")),
      true,
    );
  });

  it("does not treat app errors or aborts as a missing response", () => {
    assert.equal(isNoResponseNetworkError(new Error("The AI mark could not be added to the video.")), false);
    const abort = new Error("The user aborted a request.");
    abort.name = "AbortError";
    assert.equal(isNoResponseNetworkError(abort), false);
    assert.equal(isNoResponseNetworkError("failed to fetch"), false);
  });
});

describe("waitForHealth", () => {
  it("returns true as soon as /api/health returns 200", async () => {
    const seen: string[] = [];
    const ok = await waitForHealth({
      timeoutMs: 20_000,
      async fetchImpl(input) {
        seen.push(String(input));
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      },
      sleep: async () => {
        throw new Error("should not back off after a success");
      },
    });
    assert.equal(ok, true);
    assert.deepEqual(seen, [HEALTH_PATH]);
  });

  it("retries with backoff until a 200 arrives", async () => {
    let calls = 0;
    const sleeps: number[] = [];
    let clock = 0;
    const ok = await waitForHealth({
      timeoutMs: 20_000,
      pingTimeoutMs: 1_000,
      now: () => clock,
      async sleep(ms) {
        sleeps.push(ms);
        clock += ms;
      },
      async fetchImpl() {
        calls += 1;
        if (calls < 3) {
          throw new TypeError("Failed to fetch");
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      },
    });
    assert.equal(ok, true);
    assert.equal(calls, 3);
    assert.deepEqual(sleeps, [1000, 2000]);
  });

  it("returns false if health never succeeds inside the window", async () => {
    let calls = 0;
    let clock = 0;
    const ok = await waitForHealth({
      timeoutMs: 5_000,
      pingTimeoutMs: 1_000,
      now: () => clock,
      async sleep(ms) {
        clock += ms;
      },
      async fetchImpl() {
        calls += 1;
        return new Response("no", { status: 503 });
      },
    });
    assert.equal(ok, false);
    assert.ok(calls >= 2);
    assert.ok(clock >= 5_000);
  });

  it("sends a no-store GET", async () => {
    let method: string | undefined;
    let cache: RequestCache | undefined;
    await waitForHealth({
      async fetchImpl(_input, init) {
        method = init?.method;
        cache = init?.cache;
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      },
    });
    assert.equal(method, "GET");
    assert.equal(cache, "no-store");
  });
});
