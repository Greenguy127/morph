import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { describePartials } from "./partials";

describe("describePartials", () => {
  it("says which step blocked and what already finished", () => {
    assert.equal(
      describePartials({
        blocked: true,
        stage: "clip 3/5",
        keyframes: 4,
        clips: 2,
      }),
      "Blocked at clip 3 of 5. 2 clips and 4 keyframes finished:",
    );
    assert.equal(
      describePartials({
        blocked: true,
        stage: "keyframe 2/4",
        keyframes: 1,
        clips: 0,
      }),
      "Blocked at keyframe 2 of 4. 1 keyframe finished:",
    );
    assert.equal(
      describePartials({
        blocked: false,
        stage: "clip 3/5",
        keyframes: 4,
        clips: 2,
      }),
      "Stopped at clip 3 of 5. 2 clips and 4 keyframes finished:",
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
