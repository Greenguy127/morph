import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { CREDITS_MESSAGE, mapProviderError, safeReason, toClientMessage } from "./errors";

class FakeApiError extends Error {
  readonly status: number;
  readonly body: unknown;
  constructor(message: string, status: number, body: unknown) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.body = body;
  }
}

const locked = new FakeApiError("Forbidden", 403, {
  detail:
    "User is locked. Reason: Exhausted balance. Top up your balance at fal.ai/dashboard/billing",
});

describe("error messages", () => {
  it("maps the exhausted-balance lock to the credits message", () => {
    assert.equal(toClientMessage(locked), CREDITS_MESSAGE);
    const mapped = mapProviderError(locked);
    assert.equal(mapped.kind, "credits");
    assert.equal(mapped.message, CREDITS_MESSAGE);
    assert.equal(
      CREDITS_MESSAGE,
      "Video generation is paused because your fal account is out of credits. Add credits at fal.ai, then try again.",
    );
    assert.doesNotMatch(CREDITS_MESSAGE, /in a moment/i);
  });

  it("keeps the safety message ahead of everything else", () => {
    const blocked = new FakeApiError("Unprocessable Entity", 422, {
      detail: "content_policy_violation",
    });
    assert.match(toClientMessage(blocked), /safety filter/);
  });

  it("shows a short reason for other unmapped provider errors", () => {
    const invalid = new FakeApiError("Unprocessable Entity", 422, {
      detail: [{ loc: ["body", "duration"], msg: "Input should be a valid string" }],
    });
    assert.equal(
      toClientMessage(invalid),
      "The transformation failed. Reason: 422: body.duration: Input should be a valid string",
    );
  });

  it("falls back to a plain message when there is no reason", () => {
    assert.equal(toClientMessage(undefined), "The transformation failed. Try again later.");
  });

  it("never shows secrets", () => {
    process.env.FAL_KEY = "test-secret-key-value";
    process.env.MORPH_PASSCODE = "hunter2pass";
    try {
      const leaky = new FakeApiError("Bad", 500, {
        detail:
          "failed with test-secret-key-value and hunter2pass and Authorization: Key abc123 and aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee:ffffffffffffffff",
      });
      const reason = safeReason(leaky);
      assert.doesNotMatch(reason, /test-secret-key-value|hunter2pass|abc123|ffffffff/);
      assert.ok(reason.length <= 160);
    } finally {
      delete process.env.FAL_KEY;
      delete process.env.MORPH_PASSCODE;
    }
  });

  it("truncates long reasons", () => {
    const long = new FakeApiError("Bad", 500, { detail: "x ".repeat(300) });
    assert.ok(safeReason(long).length <= 160);
  });
});
