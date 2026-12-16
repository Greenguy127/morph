import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  CREDITS_MESSAGE,
  FAL_BILLING_URL,
  logFailure,
  mapProviderError,
  safeReason,
  safetyError,
  toClientMessage,
} from "./errors";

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
    assert.equal(FAL_BILLING_URL, "https://fal.ai/dashboard/billing");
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
    assert.equal(
      toClientMessage(blocked),
      "Blocked by the safety filter during this step. Try different photos.",
    );
    const keyframe = mapProviderError(blocked, {
      type: "keyframe",
      index: 2,
      total: 16,
    });
    assert.equal(keyframe.kind, "safety");
    assert.equal(keyframe.stage, "keyframe 2/16");
    assert.equal(
      keyframe.message,
      "Blocked by the image safety filter while making keyframe 2 of 16. Try turning Smooth off or using different photos.",
    );
    const clip = safetyError({ type: "clip", index: 3, total: 17 });
    assert.equal(clip.stage, "clip 3/17");
    assert.equal(
      clip.message,
      "Blocked by the video safety filter (clip 3 of 17). Try different photos.",
    );
    assert.equal(
      safetyError({ type: "video" }).message,
      "Blocked by the video safety filter. Try different photos.",
    );
    assert.equal(
      safetyError({ type: "voice" }).message,
      "The voice line was blocked by moderation. Try different wording.",
    );
    assert.equal(safetyError({ type: "voice" }).stage, "voice");
  });

  it("logs the safety stage and leaves out secrets and links", () => {
    const lines: string[] = [];
    const original = console.error;
    console.error = (line?: unknown) => {
      lines.push(String(line));
    };
    process.env.FAL_KEY = "test-secret-key-value";
    try {
      logFailure(safetyError({ type: "keyframe", index: 2, total: 16 }));
      logFailure(
        new FakeApiError("Bad", 500, {
          detail: "see https://v3.fal.media/files/photo.jpg and test-secret-key-value",
        }),
      );
    } finally {
      console.error = original;
      delete process.env.FAL_KEY;
    }
    assert.match(lines[0] ?? "", /^morph failed: stage=keyframe 2\/16 safety /);
    assert.doesNotMatch(lines[0] ?? "", /https?:|test-secret-key-value/);
    assert.match(lines[1] ?? "", /morph failed:/);
    assert.doesNotMatch(lines[1] ?? "", /https?:\/\/|test-secret-key-value|fal\.media/);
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
