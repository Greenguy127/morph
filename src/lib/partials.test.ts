import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { describePartials } from "./partials";

describe("describePartials", () => {
  it("says which step blocked and what already finished", () => {
    assert.equal(
      describePartials({
        blocked: true,
        stage: "clip 3/17",
        keyframes: 16,
        clips: 2,
      }),
      "Blocked at clip 3 of 17. 2 clips and 16 keyframes finished:",
    );
    assert.equal(
      describePartials({
        blocked: true,
        stage: "keyframe 2/16",
        keyframes: 1,
        clips: 0,
      }),
      "Blocked at keyframe 2 of 16. 1 keyframe finished:",
    );
    assert.equal(
      describePartials({
        blocked: false,
        stage: "clip 3/17",
        keyframes: 16,
        clips: 2,
      }),
      "Stopped at clip 3 of 17. 2 clips and 16 keyframes finished:",
    );
  });

  it("returns nothing when no still or clip finished", () => {
    assert.equal(
      describePartials({
        blocked: true,
        stage: "video",
        keyframes: 0,
        clips: 0,
      }),
      null,
    );
    assert.equal(
      describePartials({ blocked: true, stage: "talk", keyframes: 0, clips: 0 }),
      null,
    );
  });
});
