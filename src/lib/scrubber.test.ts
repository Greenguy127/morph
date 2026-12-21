import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildTimeline, viewAt } from "./scrubber";

describe("smooth scrubber", () => {
  const keyframes = Array.from({ length: 16 }, (_, index) =>
    index === 0 ? "k1" : index === 2 ? "k3" : null,
  );
  const clips = Array.from({ length: 17 }, (_, index) => (index === 0 ? "c1" : null));
  const timeline = buildTimeline({
    mode: "smooth",
    photo1: "p1",
    photo2: "p2",
    keyframes,
    clips,
  });

  it("spaces photo 1, sixteen keyframes, and photo 2 across the bar", () => {
    assert.equal(timeline.stops.length, 18);
    assert.equal(timeline.segments.length, 17);
    assert.equal(timeline.stops[0]?.label, "Photo 1");
    assert.equal(timeline.stops[1]?.at, 1 / 17);
    assert.equal(timeline.stops[1]?.label, "Keyframe 1");
    assert.equal(timeline.stops[16]?.at, 16 / 17);
    assert.equal(timeline.stops[16]?.label, "Keyframe 16");
    assert.equal(timeline.stops[17]?.label, "Photo 2");
    assert.equal(timeline.stops[2]?.pending, "Keyframe 2 (making...)");
    assert.equal(timeline.segments[1]?.waiting, "Clip 2 (waiting)");
  });

  it("shows a ready still on its tick and a placeholder while it is still being made", () => {
    assert.deepEqual(viewAt(timeline, 0), {
      kind: "image",
      url: "p1",
      label: "Photo 1",
    });
    assert.deepEqual(viewAt(timeline, 1 / 17), {
      kind: "image",
      url: "k1",
      label: "Keyframe 1",
    });
    assert.deepEqual(viewAt(timeline, 2 / 17), {
      kind: "placeholder",
      label: "Keyframe 2 (making...)",
    });
    assert.deepEqual(viewAt(timeline, 1), {
      kind: "image",
      url: "p2",
      label: "Photo 2",
    });
  });

  it("scrubs a finished clip and marks later clips as waiting", () => {
    const middle = viewAt(timeline, 1 / 34);
    assert.equal(middle.kind, "video");
    if (middle.kind !== "video") return;
    assert.equal(middle.url, "c1");
    assert.ok(Math.abs(middle.ratio - 0.5) < 0.001);
    assert.deepEqual(viewAt(timeline, 1.5 / 17), {
      kind: "placeholder",
      label: "Clip 2 (waiting)",
    });
  });
});

describe("single clip and talk scrubber", () => {
  it("holds photo 1 and photo 2 until the single clip arrives", () => {
    const waiting = buildTimeline({
      mode: "single",
      photo1: "p1",
      photo2: "p2",
      clips: [null],
    });
    assert.equal(viewAt(waiting, 0).kind, "image");
    assert.deepEqual(viewAt(waiting, 0.5), {
      kind: "placeholder",
      label: "Clip 1 (waiting)",
    });
    const ready = buildTimeline({
      mode: "single",
      photo1: "p1",
      photo2: "p2",
      clips: ["film"],
    });
    const frame = viewAt(ready, 0.5);
    assert.equal(frame.kind, "video");
    if (frame.kind === "video") assert.equal(frame.url, "film");
  });

  it("uses only photo 1 for Talk only, then the clip", () => {
    const waiting = buildTimeline({ mode: "talk", photo1: "p1" });
    assert.equal(waiting.stops.length, 1);
    assert.deepEqual(viewAt(waiting, 0.4), {
      kind: "placeholder",
      label: "Clip 1 (waiting)",
    });
    const ready = buildTimeline({
      mode: "talk",
      photo1: "p1",
      clips: ["talk"],
    });
    const frame = viewAt(ready, 0.4);
    assert.equal(frame.kind, "video");
    if (frame.kind === "video") assert.equal(frame.url, "talk");
  });
});
