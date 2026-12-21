import {
  KEYFRAME_CLIP_COUNT,
  KEYFRAME_CLIP_SECONDS,
  KEYFRAME_FRACTIONS,
  KEYFRAME_OUTPUT_SECONDS,
  keyframeImagePrompt,
} from "@/lib/keyframe-plan";
import type { MorphDuration } from "@/lib/morph";
import { REGIONS, type Region } from "@/lib/regions";

/**
 * Kling 3.0 Pro image-to-video, fal estimate_cost on 2026-12-14 (confidence
 * exact): $0.112 per second with generate_audio false, $0.168 per second with
 * generate_audio true. The catalog's single $0.14/s unit price is not the
 * billed rate. Amounts are integer nanodollars so the cent math stays exact.
 */
export const KLING_SILENT_NANO_PER_SECOND = 112_000_000;
export const KLING_AUDIO_NANO_PER_SECOND = 168_000_000;

/**
 * google/nano-banana-2.1/edit token rates from the same estimate_cost call,
 * for a 1K JPEG. Output image tokens were 1120 ($0.03952928). Each input
 * image was 1120 tokens ($0.00197568). Output text used 810 tokens
 * ($0.00714663) on that sample; real replies vary, so this is a ceiling
 * allowance, not a meter reading. Input text is estimated at 4 characters
 * per token, which matched that sample.
 */
export const NANO_BANANA_INPUT_TOKEN_NANO = 1_764;
export const NANO_BANANA_OUTPUT_TEXT_TOKEN_NANO = 8_823;
export const NANO_BANANA_OUTPUT_IMAGE_TOKEN_NANO = 35_294;
export const NANO_BANANA_IMAGE_TOKENS = 1_120;
export const NANO_BANANA_OUTPUT_TEXT_TOKENS = 810;

const NANO_PER_CENT = 10_000_000;

export const KEYFRAME_LENGTH_NOTE = `Kling's shortest clip is ${KEYFRAME_CLIP_SECONDS} seconds, and smooth mode joins ${KEYFRAME_CLIP_COUNT} clips, so the video is ${KEYFRAME_OUTPUT_SECONDS} seconds whether you pick 5 or 10.`;

export type CostEstimate = {
  usd: number;
  seconds: number;
  /** Present when the 5s or 10s choice cannot be produced as chosen. */
  lengthNote?: string;
};

function nanoToCentsUp(nano: number): number {
  const n = Math.round(nano);
  const whole = Math.floor(n / NANO_PER_CENT);
  return n % NANO_PER_CENT === 0 ? whole : whole + 1;
}

function centsToUsd(cents: number): number {
  return cents / 100;
}

function promptTokens(chars: number): number {
  return Math.max(1, Math.ceil(chars / 4));
}

/** Nanodollars for one 1K in-between, from the rates above. */
export function inbetweenNano(referenceCount: number, promptChars: number): number {
  return (
    promptTokens(promptChars) * NANO_BANANA_INPUT_TOKEN_NANO +
    referenceCount * NANO_BANANA_IMAGE_TOKENS * NANO_BANANA_INPUT_TOKEN_NANO +
    NANO_BANANA_OUTPUT_TEXT_TOKENS * NANO_BANANA_OUTPUT_TEXT_TOKEN_NANO +
    NANO_BANANA_IMAGE_TOKENS * NANO_BANANA_OUTPUT_IMAGE_TOKEN_NANO
  );
}

function imagesNano(region: Region): number {
  let total = 0;
  KEYFRAME_FRACTIONS.forEach((fraction, index) => {
    const prompt = keyframeImagePrompt(region, fraction, index > 0);
    total += inbetweenNano(index === 0 ? 2 : 3, prompt.length);
  });
  return total;
}

/** Video plus the dearest region's stills, so the shown price is not under the charge. */
export function keyframeTotalNano(): number {
  const video =
    KEYFRAME_CLIP_COUNT * KEYFRAME_CLIP_SECONDS * KLING_SILENT_NANO_PER_SECOND;
  let images = 0;
  for (const region of REGIONS) images = Math.max(images, imagesNano(region));
  return video + images;
}

export function estimateTransformUsd(options: {
  duration: MorphDuration;
  audio: boolean;
  keyframes: boolean;
}): CostEstimate {
  if (options.keyframes) {
    return {
      usd: centsToUsd(nanoToCentsUp(keyframeTotalNano())),
      seconds: KEYFRAME_OUTPUT_SECONDS,
      lengthNote: KEYFRAME_LENGTH_NOTE,
    };
  }
  const seconds = Number(options.duration);
  const rate = options.audio
    ? KLING_AUDIO_NANO_PER_SECOND
    : KLING_SILENT_NANO_PER_SECOND;
  return {
    usd: centsToUsd(nanoToCentsUp(seconds * rate)),
    seconds,
  };
}

/**
 * Kling 4.0 reference-to-video at 720p, fal estimate_cost on 2026-12-21.
 * With no reference video: $0.157 per output second.
 * With a reference video: $0.094 per output second and $0.094 per input second.
 * The page prices each attached clip at the 8 second element maximum.
 * Voice cloning is $0.007 per voice (catalog price; request estimates are unavailable).
 */
export const PROMPT_VIDEO_PLAIN_NANO_PER_SECOND = 157_000_000;
export const PROMPT_VIDEO_REF_NANO_PER_SECOND = 94_000_000;
export const PROMPT_VOICE_NANO = 7_000_000;
export const PROMPT_VIDEO_REF_SECONDS = 8;

export function estimatePromptVideoUsd(options: {
  duration: MorphDuration;
  videoCount: number;
}): CostEstimate {
  const seconds = Number(options.duration);
  const videos = Math.max(0, Math.min(2, options.videoCount));
  const nano =
    videos === 0
      ? seconds * PROMPT_VIDEO_PLAIN_NANO_PER_SECOND
      : seconds * PROMPT_VIDEO_REF_NANO_PER_SECOND +
        videos * PROMPT_VIDEO_REF_SECONDS * PROMPT_VIDEO_REF_NANO_PER_SECOND +
        videos * PROMPT_VOICE_NANO;
  return {
    usd: centsToUsd(nanoToCentsUp(nano)),
    seconds,
    lengthNote:
      videos > 0
        ? "Up to 8 seconds from each attached video, plus voice cloning when the clip has enough speech."
        : undefined,
  };
}

export function formatUsd(amount: number): string {
  return `about $${amount.toFixed(2)}`;
}

export { KEYFRAME_OUTPUT_SECONDS };
