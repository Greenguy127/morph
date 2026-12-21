import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { CLOTHING_KEPT_PROMPT, CLOTHING_NEGATIVE_TERMS } from "./morph";
import {
  buildPromptVideoInput,
  peopleLabel,
} from "./prompt-video";

describe("prompt video input", () => {
  it("sends a 720p prompt with clothing rules and no safety switch", () => {
    const input = buildPromptVideoInput({
      prompt: "Two friends share a quiet lunch.",
      duration: "5",
      elements: [],
    });
    assert.equal(input.duration, 5);
    assert.equal(input.resolution, "720p");
    assert.equal(input.hdr, false);
    assert.match(input.prompt, /Two friends share a quiet lunch/);
    assert.match(input.prompt, new RegExp(CLOTHING_KEPT_PROMPT.slice(0, 24)));
    assert.match(input.prompt, new RegExp(CLOTHING_NEGATIVE_TERMS.slice(0, 12)));
    assert.equal("enable_safety_checker" in input, false);
    assert.equal("elements" in input, false);
  });

  it("binds one element and voice per attached video", () => {
    const input = buildPromptVideoInput({
      prompt: "They wave at the camera.",
      duration: "10",
      elements: [
        { video_url: "https://example.com/a.mp4", voice_id: "voice-a" },
        { video_url: "https://example.com/b.mp4" },
      ],
    });
    assert.equal(input.elements?.length, 2);
    assert.equal(input.elements?.[0]?.voice_id, "voice-a");
    assert.equal(input.elements?.[1]?.voice_id, undefined);
    assert.match(input.prompt, /exactly 2 people/);
    assert.match(input.prompt, /@Element1/);
    assert.match(input.prompt, /@Voice1/);
    assert.doesNotMatch(input.prompt, /@Voice2/);
    assert.equal("enable_safety_checker" in input, false);
    assert.equal(peopleLabel(2), "People: 2 (one per video)");
    assert.equal(peopleLabel(0), "People: described in your prompt");
  });
});
