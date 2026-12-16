import type { Region } from "@/lib/regions";
import {
  CLOTHING_KEPT_PROMPT,
  CLOTHING_NEGATIVE_TERMS,
  FACE_CFG_SCALE,
  FACE_NEGATIVE_PROMPT,
  MORPH_CFG_SCALE,
  MORPH_NEGATIVE_PROMPT,
  type MorphInput,
  type QueueSnapshot,
} from "@/lib/morph";

/**
 * In-between stills. google/nano-banana-2.1/edit is fal's current default
 * multi-reference editor (up to 14 images). Each still is conditioned on
 * photo 1, photo 2, and — after the first — the previous still, so the step
 * stays on the path between the two photos and continuous with the frame
 * before it. Resolution stays 1K JPEG to keep memory and cost down.
 *
 * This model has no enable_safety_checker switch. safety_tolerance is the
 * filter: "1" is strictest, "6" is least strict, and "4" is the provider
 * default. The app always sends "4" and never offers a way to change it.
 * Checked against the fal schema on 2026-12-14.
 */
export const KEYFRAME_IMAGE_ENDPOINT = "google/nano-banana-2.1/edit";

export const KEYFRAME_CLIP_DURATION = "3" as const;
export const KEYFRAME_CLIP_SECONDS = 3;
export const KEYFRAME_CLIP_COUNT = 5;
export const KEYFRAME_INBETWEEN_COUNT = 4;
/** Photo 1 + four generated stills + photo 2. */
export const KEYFRAME_TOTAL = 6;
export const KEYFRAME_OUTPUT_SECONDS =
  KEYFRAME_CLIP_SECONDS * KEYFRAME_CLIP_COUNT;

/** Evenly spaced stops between photo 1 (0) and photo 2 (1). */
export const KEYFRAME_FRACTIONS = [0.2, 0.4, 0.6, 0.8] as const;

export type ImageGateway = {
  submitImage(input: ImageEditInput): Promise<{ requestId: string }>;
  imageStatus(requestId: string): Promise<QueueSnapshot>;
  imageResult(requestId: string): Promise<{ imageUrl: string }>;
  cancelImage(requestId: string): Promise<void>;
};

export type ImageEditInput = {
  prompt: string;
  image_urls: string[];
  num_images: 1;
  output_format: "jpeg";
  resolution: "1K";
  aspect_ratio: "auto";
  /** Provider default. Never "5" or "6", which would relax the filter. */
  safety_tolerance: "4";
};

const REGION_CHANGE: Record<Region, string> = {
  face: "Change the face shape, nose, eyes, lips, jaw, and hair.",
  torso: "Change the chest, waist, shoulders, and arms.",
  hips: "Change the hips, thighs, and legs.",
};

const CLIP_CHANGE: Record<Region, string> = {
  face: "The face shape, nose, eyes, lips, jaw, and hair change only a small step.",
  torso: "The chest, waist, shoulders, and arms change size and shape only a small step.",
  hips: "The hips, thighs, and legs change size and shape only a small step.",
};

/**
 * Positive prompt only. Words for a cover-and-reveal are left out on purpose;
 * naming them can make an image model draw them, and this endpoint has no
 * negative prompt to put them in.
 */
export function keyframeImagePrompt(
  region: Region,
  fraction: number,
  hasPrevious: boolean,
): string {
  const percent = Math.round(fraction * 100);
  const parts = [
    "Image 1 is the starting photograph. Image 2 is the target photograph.",
    hasPrevious
      ? "Image 3 is the previous step. Stay continuous with image 3, and do not jump ahead of it."
      : "",
    `Make one photorealistic photograph that is exactly ${percent} percent of the way from image 1 to image 2.`,
    REGION_CHANGE[region],
    "Shape and size move only that far, evenly.",
    "Keep the same pose, the same camera, the same framing, and the same background as image 1.",
    "The subject stays fully visible and uncovered the whole time.",
    CLOTHING_KEPT_PROMPT,
    `Avoid: ${CLOTHING_NEGATIVE_TERMS}.`,
    "One person, one still photo, no text, no extra limbs.",
  ];
  return parts.filter(Boolean).join(" ");
}

export function buildKeyframeImageInput(options: {
  startUrl: string;
  endUrl: string;
  previousUrl?: string;
  fraction: number;
  region: Region;
}): ImageEditInput {
  const previous = options.previousUrl;
  return {
    prompt: keyframeImagePrompt(options.region, options.fraction, Boolean(previous)),
    image_urls: previous
      ? [options.startUrl, options.endUrl, previous]
      : [options.startUrl, options.endUrl],
    num_images: 1,
    output_format: "jpeg",
    resolution: "1K",
    aspect_ratio: "auto",
    safety_tolerance: "4",
  };
}

/** A short step from one keyframe to the next. Silent: voice is not used in this mode. */
export function keyframeClipPrompt(region: Region): string {
  const tail =
    region === "face"
      ? "The head stays still and keeps facing the same direction."
      : "The subject gently sways.";
  return [
    "Slow, continuous morph over three seconds from the opening frame to the closing frame.",
    CLIP_CHANGE[region],
    "Same pose, locked camera, same framing, same background.",
    "The subject stays fully visible and uncovered the entire time.",
    CLOTHING_KEPT_PROMPT,
    tail,
    "No sudden snap. Finish on the closing frame.",
  ].join(" ");
}

export function buildKeyframeClipInput(
  startUrl: string,
  endUrl: string,
  region: Region,
): MorphInput {
  return {
    prompt: keyframeClipPrompt(region),
    negative_prompt:
      region === "face" ? FACE_NEGATIVE_PROMPT : MORPH_NEGATIVE_PROMPT,
    cfg_scale: region === "face" ? FACE_CFG_SCALE : MORPH_CFG_SCALE,
    start_image_url: startUrl,
    end_image_url: endUrl,
    duration: KEYFRAME_CLIP_DURATION,
    generate_audio: false,
  };
}
