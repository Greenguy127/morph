import {
  KEYFRAME_CLIP_COUNT,
  KEYFRAME_INBETWEEN_COUNT,
} from "@/lib/keyframe-plan";

export type ScrubStop = {
  at: number;
  label: string;
  /** Set when this still can be shown. User photos are as-is; generated stills are already watermarked. */
  image?: string;
  pending: string;
};

export type ScrubSegment = {
  start: number;
  end: number;
  /** Watermarked clip, when that stretch can be scrubbed. */
  video?: string;
  waiting: string;
  label: string;
};

export type ScrubTimeline = {
  stops: ScrubStop[];
  segments: ScrubSegment[];
};

export type ScrubView =
  | { kind: "image"; url: string; label: string }
  | { kind: "video"; url: string; ratio: number; label: string }
  | { kind: "placeholder"; label: string };

/** How close to a tick (as a fraction of the bar) still counts as that still. */
const SNAP = 0.012;

export function buildTimeline(input: {
  mode: "smooth" | "single" | "talk";
  photo1: string;
  photo2?: string;
  /** Watermarked keyframe URLs, index 0 = keyframe 1. */
  keyframes?: (string | null)[];
  /** Watermarked clip URLs, index 0 = clip 1. */
  clips?: (string | null)[];
}): ScrubTimeline {
  if (input.mode === "talk") {
    return {
      stops: [
        {
          at: 0,
          label: "Photo 1",
          image: input.photo1,
          pending: "Photo 1",
        },
      ],
      segments: [
        {
          start: 0,
          end: 1,
          video: input.clips?.[0] ?? undefined,
          waiting: "Clip 1 (waiting)",
          label: "Clip 1",
        },
      ],
    };
  }

  if (input.mode === "single") {
    return {
      stops: [
        {
          at: 0,
          label: "Photo 1",
          image: input.photo1,
          pending: "Photo 1",
        },
        {
          at: 1,
          label: "Photo 2",
          image: input.photo2,
          pending: "Photo 2",
        },
      ],
      segments: [
        {
          start: 0,
          end: 1,
          video: input.clips?.[0] ?? undefined,
          waiting: "Clip 1 (waiting)",
          label: "Clip 1",
        },
      ],
    };
  }

  const steps = KEYFRAME_INBETWEEN_COUNT + 1;
  const stops: ScrubStop[] = [
    { at: 0, label: "Photo 1", image: input.photo1, pending: "Photo 1" },
  ];
  for (let index = 0; index < KEYFRAME_INBETWEEN_COUNT; index += 1) {
    const image = input.keyframes?.[index] ?? undefined;
    stops.push({
      at: (index + 1) / steps,
      label: `Keyframe ${index + 1}`,
      image,
      pending: `Keyframe ${index + 1} (making...)`,
    });
  }
  stops.push({
    at: 1,
    label: "Photo 2",
    image: input.photo2,
    pending: "Photo 2",
  });

  const segments: ScrubSegment[] = [];
  for (let index = 0; index < KEYFRAME_CLIP_COUNT; index += 1) {
    segments.push({
      start: index / steps,
      end: (index + 1) / steps,
      video: input.clips?.[index] ?? undefined,
      waiting: `Clip ${index + 1} (waiting)`,
      label: `Clip ${index + 1}`,
    });
  }
  return { stops, segments };
}

export function viewAt(timeline: ScrubTimeline, position: number): ScrubView {
  const at = Math.min(1, Math.max(0, position));
  let nearest = timeline.stops[0];
  let best = Infinity;
  for (const stop of timeline.stops) {
    const distance = Math.abs(stop.at - at);
    if (distance < best) {
      best = distance;
      nearest = stop;
    }
  }
  if (nearest && best <= SNAP) {
    if (nearest.image) return { kind: "image", url: nearest.image, label: nearest.label };
    return { kind: "placeholder", label: nearest.pending };
  }

  const segment =
    timeline.segments.find((item) => at >= item.start && at <= item.end) ??
    timeline.segments[timeline.segments.length - 1];
  if (!segment) return { kind: "placeholder", label: "Clip 1 (waiting)" };
  if (!segment.video) return { kind: "placeholder", label: segment.waiting };
  const span = segment.end - segment.start;
  const ratio = span <= 0 ? 0 : (at - segment.start) / span;
  return {
    kind: "video",
    url: segment.video,
    ratio: Math.min(1, Math.max(0, ratio)),
    label: segment.label,
  };
}
