import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  KEYFRAME_LENGTH_NOTE,
  KLING_AUDIO_NANO_PER_SECOND,
  KLING_SILENT_NANO_PER_SECOND,
  NANO_BANANA_IMAGE_TOKENS,
  NANO_BANANA_INPUT_TOKEN_NANO,
  NANO_BANANA_OUTPUT_IMAGE_TOKEN_NANO,
  NANO_BANANA_OUTPUT_TEXT_TOKEN_NANO,
  NANO_BANANA_OUTPUT_TEXT_TOKENS,
  estimatePromptVideoUsd,
  estimateTransformUsd,
  formatUsd,
  inbetweenNano,
  keyframeTotalNano,
} from "./cost";
import { KEYFRAME_OUTPUT_SECONDS } from "./keyframe-plan";

describe("estimateTransformUsd", () => {
  it("matches fal's exact Kling 3.0 Pro rates for 5s and 10s", () => {
    assert.equal(KLING_SILENT_NANO_PER_SECOND, 112_000_000);
    assert.equal(KLING_AUDIO_NANO_PER_SECOND, 168_000_000);
    assert.equal(
      estimateTransformUsd({ duration: "5", audio: false, keyframes: false }).usd,
      0.56,
    );
    assert.equal(
      estimateTransformUsd({ duration: "10", audio: false, keyframes: false }).usd,
      1.12,
    );
    assert.equal(
      estimateTransformUsd({ duration: "5", audio: true, keyframes: false }).usd,
      0.84,
    );
    assert.equal(
      estimateTransformUsd({ duration: "10", audio: true, keyframes: false }).usd,
      1.68,
    );
    assert.equal(
      estimatePromptVideoUsd({ duration: "5", videoCount: 0 }).usd,
      0.79,
    );
    assert.equal(
      estimatePromptVideoUsd({ duration: "10", videoCount: 0 }).usd,
      1.57,
    );
    assert.equal(
      estimatePromptVideoUsd({ duration: "5", videoCount: 2 }).usd,
      1.99,
    );
    assert.equal(
      estimatePromptVideoUsd({ duration: "10", videoCount: 2 }).usd,
      2.46,
    );
    assert.equal(formatUsd(0.56), "about $0.56");
    assert.equal(formatUsd(1.68), "about $1.68");
  });

  it("prices smooth mode as 51 silent seconds plus sixteen 1K stills, for either length", () => {
    // 1120 output-image tokens × $0.000035294 = $0.03952928, the figure
    // fal estimate_cost returned for a 1K JPEG on 2026-12-14.
    assert.equal(
      NANO_BANANA_IMAGE_TOKENS * NANO_BANANA_OUTPUT_IMAGE_TOKEN_NANO,
      39_529_280,
    );
    assert.equal(
      2 * NANO_BANANA_IMAGE_TOKENS * NANO_BANANA_INPUT_TOKEN_NANO,
      3_951_360,
    );
    assert.equal(
      NANO_BANANA_OUTPUT_TEXT_TOKENS * NANO_BANANA_OUTPUT_TEXT_TOKEN_NANO,
      7_146_630,
    );

    const five = estimateTransformUsd({
      duration: "5",
      audio: false,
      keyframes: true,
    });
    const ten = estimateTransformUsd({
      duration: "10",
      audio: true,
      keyframes: true,
    });
    assert.equal(KEYFRAME_OUTPUT_SECONDS, 51);
    assert.equal(five.seconds, 51);
    assert.equal(ten.seconds, 51);
    assert.equal(five.usd, ten.usd);
    assert.equal(five.lengthNote, KEYFRAME_LENGTH_NOTE);
    assert.match(KEYFRAME_LENGTH_NOTE, /51 seconds/);
    // Seventeen 3-second silent clips are $5.712. The sixteen stills, priced
    // from fal's 1K token rates and rounded up to the next cent, bring it to $6.56.
    assert.equal(five.usd, 6.56);
    assert.equal(formatUsd(five.usd), "about $6.56");
    const cents = Math.round(five.usd * 100);
    const nanoCents = Math.round(keyframeTotalNano() / 10_000_000);
    assert.ok(cents === nanoCents || cents === nanoCents + 1);

    const one = inbetweenNano(2, 16);
    // "in-between still" is 16 characters → 4 text tokens, matching the sample.
    const expected =
      4 * NANO_BANANA_INPUT_TOKEN_NANO +
      3_951_360 +
      7_146_630 +
      39_529_280;
    assert.equal(one, expected);
  });
});
