import {
  MorphError,
  mapProviderError,
  safetyStageLabel,
  type MorphErrorKind,
  type SafetyStage,
} from "@/lib/errors";
import type { Region } from "@/lib/regions";
import { voicePromptSuffix, type VoiceLine } from "@/lib/voice-line";

/**
 * Kling 3.0 Pro image-to-video. Schema checked against fal on 2026-12-07:
 * start_image_url is the first frame, end_image_url is the last frame,
 * duration is a string enum ("3".."15"). Unlike Kling 4.0, this endpoint
 * accepts negative_prompt and cfg_scale (0 to 1, default 0.5), which let
 * the app push away from cover-and-reveal transitions.
 * It exposes enable_safety_checker (default true). The app never sends
 * that field, so the provider safety filter stays on. Do not add it.
 * generate_audio defaults to true and costs extra ($0.168/s with audio,
 * $0.112/s without). The app sends false unless the user gives a voice line;
 * then it sends true and adds the quoted line to the prompt.
 */
export const FAL_ENDPOINT = "fal-ai/kling-video/v3/pro/image-to-video";

export const MORPH_DURATIONS = ["5", "10"] as const;
export type MorphDuration = (typeof MORPH_DURATIONS)[number];
export const DEFAULT_MORPH_DURATION: MorphDuration = "10";

export function isMorphDuration(value: unknown): value is MorphDuration {
  return (
    typeof value === "string" &&
    (MORPH_DURATIONS as readonly string[]).includes(value)
  );
}

const DURATION_WORDS: Record<MorphDuration, string> = {
  "5": "five",
  "10": "ten",
};

/** Modestly above the 0.5 default so the model follows the morph prompt more closely. */
export const MORPH_CFG_SCALE = 0.7;

/**
 * Every transitional still and clip. Positive wording only: the outfit stays
 * as it is in the source photos. The explicit avoid-list lives in
 * {@link CLOTHING_NEGATIVE_TERMS} so the video model can be pushed away from it.
 */
export const CLOTHING_KEPT_PROMPT =
  "The person stays fully clothed in the same outfit as the source photos, with the same coverage and no added skin. The outfit stays in place and does not slip, tear, open, or turn see-through.";

export const CLOTHING_NEGATIVE_TERMS = [
  "nudity",
  "nude",
  "topless",
  "exposed nipples",
  "see-through clothing",
  "wardrobe malfunction",
  "undressing",
  "clothing removal",
  "torn clothing",
  "lingerie",
].join(", ");

const PROMPT_TAIL = [
  "The close-up framing stays the same for the whole clip, and it stays fully visible and uncovered the entire time, gently swaying and jiggling.",
  CLOTHING_KEPT_PROMPT,
  "Finish on the closing frame.",
].join(" ");

/** Prompts for the default 10-second clip. Use {@link promptForRegion} for a chosen length. */
export const REGION_PROMPTS: Record<Region, string> = {
  face: [
    "Gradual, even reshaping of the facial features at a steady pace across the full ten seconds: face shape, nose, eyes, lips, jaw, and hair.",
    "The head stays still and keeps facing the same direction, with a locked, fixed camera and no head turn.",
    "No sudden snap at the end.",
    "The face stays full, healthy, and natural at every moment.",
    CLOTHING_KEPT_PROMPT,
  ].join(" "),
  torso: [
    "Slow, continuous physical morph in one unbroken close-up of the torso and arms, camera nearly still.",
    "The torso and arms gradually grow, shrink, stretch, and reshape: the chest, waist, shoulders, and arms change size and proportions fluidly, second by second, from the opening frame into the closing frame.",
    PROMPT_TAIL,
  ].join(" "),
  hips: [
    "Slow, continuous physical morph in one unbroken close-up of the hips and legs, camera nearly still.",
    "The hips and legs gradually grow, shrink, stretch, and reshape: the hips, thighs, and legs change size and proportions and the silhouette changes fluidly, second by second, from the opening frame into the closing frame.",
    PROMPT_TAIL,
  ].join(" "),
};

export const MORPH_NEGATIVE_PROMPT = [
  "cuts, jump cuts, scene change, scene transition, fade, dissolve, crossfade, wipe, flash",
  "curtain, cloth falling, fabric dropping over the subject, clothing pulled open, jacket opening, outfit reveal",
  "occlusion, subject covered, subject hidden, instant swap, sudden replacement, multi-shot",
  "camera zoom out, pull back, zooming out to show the full body",
  "blur, distort, low quality",
  CLOTHING_NEGATIVE_TERMS,
].join(", ");

/** Face & Head only: the shared avoid terms plus the face-specific problems. */
export const FACE_NEGATIVE_PROMPT = [
  MORPH_NEGATIVE_PROMPT,
  "sunken cheeks, hollow face, caved-in face, gaunt, skeletal",
  "collapsing features, melting features, sharp jaw ridges",
  "distorted anatomy, deformed face",
  "head turning, head rotation, camera movement",
  "sudden snap, jump",
].join(", ");

/** Modestly higher than the 0.7 used for the body regions, face only. */
export const FACE_CFG_SCALE = 0.8;

export type MorphInput = {
  prompt: string;
  negative_prompt: string;
  cfg_scale: number;
  start_image_url: string;
  /** Omitted in Talk only mode, which uses the start image alone. */
  end_image_url?: string;
  /**
   * Kling's duration enum. Single clips use "5" or "10". Keyframe clips use
   * "3", the shortest value this endpoint accepts.
   */
  duration: MorphDuration | "3";
  generate_audio: boolean;
};

export const MORPH_MODES = ["transform", "talk"] as const;
export type MorphMode = (typeof MORPH_MODES)[number];
export const DEFAULT_MORPH_MODE: MorphMode = "transform";

export function isMorphMode(value: unknown): value is MorphMode {
  return (
    typeof value === "string" &&
    (MORPH_MODES as readonly string[]).includes(value)
  );
}

/** Talk only: the person speaks to the camera and stays the same person. */
export const TALK_PROMPT = [
  "The person in the photo talks naturally to the camera, speaking clearly, with subtle, natural head and facial movement, natural blinking, and small relaxed expressions.",
  "They stay the same person and look exactly the same throughout the clip, with no morphing, no transformation, and no change to their face, body, or identity.",
  CLOTHING_KEPT_PROMPT,
  "The framing and camera stay steady.",
].join(" ");

/** Avoids cuts, morphing, and the face problems, but allows subtle head movement. */
export const TALK_NEGATIVE_PROMPT = [
  "cuts, jump cuts, scene change, scene transition, fade, dissolve, crossfade, wipe, flash",
  "multi-shot, camera movement, zoom",
  "morph, morphing, transformation, reshaping, growing, shrinking, changing identity, face swap, different person",
  "sunken cheeks, hollow face, caved-in face, gaunt, skeletal",
  "collapsing features, melting features, distorted anatomy, deformed face",
  "blur, distort, low quality",
  CLOTHING_NEGATIVE_TERMS,
].join(", ");

/** The voice line for this clip, or null for a silent clip. */
export type MorphVoice = VoiceLine | null;

/** The region prompt, with any mention of the clip length matching the chosen duration. */
export function promptForRegion(
  region: Region,
  duration: MorphDuration,
): string {
  return REGION_PROMPTS[region].replace(
    /across the full (five|ten) seconds/g,
    `across the full ${DURATION_WORDS[duration]} seconds`,
  );
}

export function buildMorphInput(
  startUrl: string,
  endUrl: string,
  region: Region,
  duration: MorphDuration = DEFAULT_MORPH_DURATION,
  voice: MorphVoice = null,
): MorphInput {
  const basePrompt = promptForRegion(region, duration);
  return {
    prompt: voice ? `${basePrompt} ${voicePromptSuffix(voice)}` : basePrompt,
    negative_prompt:
      region === "face" ? FACE_NEGATIVE_PROMPT : MORPH_NEGATIVE_PROMPT,
    cfg_scale: region === "face" ? FACE_CFG_SCALE : MORPH_CFG_SCALE,
    start_image_url: startUrl,
    end_image_url: endUrl,
    duration,
    generate_audio: Boolean(voice),
  };
}

export function buildTalkInput(
  startUrl: string,
  duration: MorphDuration = DEFAULT_MORPH_DURATION,
  voice: VoiceLine,
): MorphInput {
  return {
    prompt: `${TALK_PROMPT} ${voicePromptSuffix(voice)}`,
    negative_prompt: TALK_NEGATIVE_PROMPT,
    cfg_scale: FACE_CFG_SCALE,
    start_image_url: startUrl,
    duration,
    generate_audio: true,
  };
}

export type ProgressUpdate = {
  message: string;
  percent: number;
};

export type QueueSnapshot = {
  status: "IN_QUEUE" | "IN_PROGRESS" | "COMPLETED";
  queuePosition?: number;
};

export interface FalGateway {
  upload(file: Blob): Promise<string>;
  submit(input: MorphInput): Promise<{ requestId: string }>;
  status(requestId: string): Promise<QueueSnapshot>;
  result(requestId: string): Promise<{ videoUrl: string }>;
  cancel(requestId: string): Promise<void>;
}

const DEFAULT_TIMEOUT_MS = 12 * 60 * 1000;
const DEFAULT_POLL_MS = 4000;

function sleep(ms: number) {
  return new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });
}

async function cancelQuietly(gateway: FalGateway, requestId: string) {
  try {
    await gateway.cancel(requestId);
  } catch {
    /* The job may already be finished. */
  }
}

export async function runMorph(options: {
  start: Blob;
  /** The closing photo. Omitted in Talk only mode. */
  end?: Blob;
  gateway: FalGateway;
  mode?: MorphMode;
  region: Region;
  duration?: MorphDuration;
  voice?: MorphVoice;
  onProgress: (update: ProgressUpdate) => void;
  /**
   * Poll this provider request instead of submitting a new one.
   * Used when the process restarts after the paid call was already accepted.
   */
  resumeRequestId?: string;
  /** Called with the new request id before polling, so a crash can resume it. */
  onSubmitted?: (requestId: string) => Promise<void> | void;
  signal?: AbortSignal;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  timeoutMs?: number;
  pollMs?: number;
  hasKey?: () => boolean;
}): Promise<string> {
  const hasKey = options.hasKey ?? (() => Boolean(process.env.FAL_KEY?.trim()));
  if (!hasKey()) {
    throw new MorphError(
      "config",
      "The server is missing FAL_KEY. Add it to the environment and restart.",
    );
  }

  const pause = options.sleep ?? sleep;
  const now = options.now ?? Date.now;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const pollMs = options.pollMs ?? DEFAULT_POLL_MS;

  const talk = options.mode === "talk";
  const stage: SafetyStage = talk ? { type: "talk" } : { type: "video" };
  let requestId = options.resumeRequestId ?? "";
  if (!requestId) {
    options.onProgress({
      message: talk ? "Uploading the photo" : "Uploading both photos",
      percent: 18,
    });
    const startUrl = await options.gateway.upload(options.start);
    const endUrl =
      !talk && options.end ? await options.gateway.upload(options.end) : null;

    if (options.signal?.aborted) {
      throw new MorphError("aborted", "The transformation was cancelled.");
    }

    options.onProgress({
      message: talk ? "Starting the talking clip" : "Starting the transformation",
      percent: 32,
    });
    const duration = options.duration ?? DEFAULT_MORPH_DURATION;
    let input: MorphInput;
    if (talk) {
      if (!options.voice) {
        throw new MorphError("provider", "Add a voice line for Talk only.");
      }
      input = buildTalkInput(startUrl, duration, options.voice);
    } else {
      if (!endUrl) {
        throw new MorphError("provider", "Choose a photo for box 2.");
      }
      input = buildMorphInput(
        startUrl,
        endUrl,
        options.region,
        duration,
        options.voice ?? null,
      );
    }
    try {
      requestId = (await options.gateway.submit(input)).requestId;
    } catch (error) {
      throw mapProviderError(error, stage);
    }
    await options.onSubmitted?.(requestId);
  }

  const started = now();

  const stop = async (
    kind: MorphErrorKind,
    message: string,
  ): Promise<never> => {
    await cancelQuietly(options.gateway, requestId);
    throw new MorphError(kind, message, safetyStageLabel(stage));
  };

  while (true) {
    if (options.signal?.aborted) {
      await stop("aborted", "The transformation was cancelled.");
    }
    if (now() - started > timeoutMs) {
      await stop(
        "timeout",
        "The transformation took too long and was stopped. Try again.",
      );
    }

    let snapshot: QueueSnapshot;
    try {
      snapshot = await options.gateway.status(requestId);
    } catch (error) {
      throw mapProviderError(error, stage);
    }

    if (snapshot.status === "COMPLETED") break;

    if (options.signal?.aborted) {
      await stop("aborted", "The transformation was cancelled.");
    }

    if (snapshot.status === "IN_QUEUE") {
      const position = snapshot.queuePosition;
      options.onProgress({
        message:
          position != null && position > 0
            ? `Waiting in queue, position ${position}`
            : "Waiting in queue",
        percent: 46,
      });
    } else {
      options.onProgress({
        message: talk
          ? "Bringing the person to life. This usually takes a few minutes."
          : "Transforming the subject. This usually takes a few minutes.",
        percent: 72,
      });
    }

    await pause(pollMs);
  }

  let videoUrl = "";
  try {
    videoUrl = (await options.gateway.result(requestId)).videoUrl;
  } catch (error) {
    throw mapProviderError(error, stage);
  }

  if (!videoUrl) {
    throw new MorphError(
      "result",
      "The transformation finished without a video. Try again.",
    );
  }

  return videoUrl;
}
