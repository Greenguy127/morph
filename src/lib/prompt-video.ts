import {
  CLOTHING_KEPT_PROMPT,
  CLOTHING_NEGATIVE_TERMS,
  type MorphDuration,
} from "@/lib/morph";

/**
 * Kling 4.0 reference-to-video. Schema checked on fal on 2026-12-21.
 * It takes a text prompt plus reference videos. Each person is sent as a
 * video element (3-8 seconds). A voice cloned with
 * `fal-ai/kling-video/create-voice` can be bound to that element.
 * The schema has no enable_safety_checker and no negative_prompt field.
 * The app never adds a safety switch. Clothing rules are appended to the prompt,
 * and the avoid-list is appended too because this endpoint has no negative prompt.
 */
export const PROMPT_VIDEO_ENDPOINT = "kling/v4/reference-to-video";
export const PROMPT_VOICE_ENDPOINT = "fal-ai/kling-video/create-voice";

export const PROMPT_VIDEO_RESOLUTION = "720p" as const;
export const PROMPT_MAX_CHARS = 1000;
export const PROMPT_VIDEO_MAX_BYTES = 40 * 1024 * 1024;
export const PROMPT_VIDEO_MAX_SOURCE_SECONDS = 45;
export const PROMPT_ELEMENT_MIN_SECONDS = 3;
export const PROMPT_ELEMENT_MAX_SECONDS = 8;
export const PROMPT_VOICE_MIN_SECONDS = 5;

export type PromptVideoElement = {
  video_url: string;
  voice_id?: string;
};

export type PromptVideoInput = {
  prompt: string;
  duration: number;
  resolution: typeof PROMPT_VIDEO_RESOLUTION;
  aspect_ratio: "auto";
  hdr: false;
  keep_audio: false;
  elements?: PromptVideoElement[];
};

export function normalizePrompt(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

export function peopleLabel(videoCount: number): string {
  if (videoCount <= 0) return "People: described in your prompt";
  if (videoCount === 1) return "People: 1 (one per video)";
  return `People: ${videoCount} (one per video)`;
}

export function buildPromptVideoPrompt(options: {
  prompt: string;
  videoCount: number;
  voiced: boolean[];
}): string {
  const user = normalizePrompt(options.prompt);
  const parts = [user];
  if (options.videoCount > 0) {
    const names = Array.from(
      { length: options.videoCount },
      (_, index) => `@Element${index + 1}`,
    );
    const who =
      names.length === 1 ? names[0] : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
    parts.push(
      `The video shows exactly ${options.videoCount} ${options.videoCount === 1 ? "person" : "people"}: ${who}. Keep each person's face, body, and clothing the same as in their reference video.`,
    );
    options.voiced.forEach((voiced, index) => {
      if (!voiced) return;
      parts.push(
        `@Element${index + 1} speaks with the voice @Voice${index + 1} cloned from that person's video.`,
      );
    });
  } else {
    parts.push(
      "Generate natural sound and speech that fit the prompt. Voices are created from the prompt.",
    );
  }
  parts.push(CLOTHING_KEPT_PROMPT);
  parts.push(`Avoid: ${CLOTHING_NEGATIVE_TERMS}.`);
  return parts.join(" ");
}

export function buildPromptVideoInput(options: {
  prompt: string;
  duration: MorphDuration;
  elements: PromptVideoElement[];
}): PromptVideoInput {
  const voiced = options.elements.map((element) => Boolean(element.voice_id));
  const input: PromptVideoInput = {
    prompt: buildPromptVideoPrompt({
      prompt: options.prompt,
      videoCount: options.elements.length,
      voiced,
    }),
    duration: Number(options.duration),
    resolution: PROMPT_VIDEO_RESOLUTION,
    aspect_ratio: "auto",
    hdr: false,
    keep_audio: false,
  };
  if (options.elements.length > 0) input.elements = options.elements;
  return input;
}
