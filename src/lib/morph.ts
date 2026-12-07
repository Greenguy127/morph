import {
  MorphError,
  mapProviderError,
  type MorphErrorKind,
} from "@/lib/errors";

/**
 * Kling 3.0 Pro image-to-video. Schema checked against fal on 2026-12-07:
 * start_image_url is the first frame, end_image_url is the last frame,
 * duration is a string enum ("3".."15"). Unlike Kling 4.0, this endpoint
 * accepts negative_prompt and cfg_scale (0 to 1, default 0.5), which let
 * the app push away from cover-and-reveal transitions.
 * It exposes enable_safety_checker (default true). The app never sends
 * that field, so the provider safety filter stays on. Do not add it.
 * generate_audio defaults to true and costs extra; the app sends false.
 */
export const FAL_ENDPOINT = "fal-ai/kling-video/v3/pro/image-to-video";

export const MORPH_DURATION_SECONDS = "10" as const;

/** Modestly above the 0.5 default so the model follows the morph prompt more closely. */
export const MORPH_CFG_SCALE = 0.7;

export const MORPH_PROMPT = [
  "Slow, continuous physical morph in one unbroken shot, camera nearly still.",
  "The subject's body proportions swell and shrink, the torso and limbs stretch and reshape, and the silhouette changes fluidly and gradually, second by second, from the opening frame into the closing frame.",
  "The subject stays fully visible and uncovered the entire time, gently swaying and jiggling.",
  "Finish on the closing frame.",
].join(" ");

export const MORPH_NEGATIVE_PROMPT = [
  "cuts, jump cuts, scene change, scene transition, fade, dissolve, crossfade, wipe, flash",
  "curtain, cloth falling, fabric dropping over the subject, clothing pulled open, jacket opening, outfit reveal",
  "occlusion, subject covered, subject hidden, instant swap, sudden replacement, multi-shot",
  "blur, distort, low quality",
].join(", ");

export type MorphInput = {
  prompt: string;
  negative_prompt: string;
  cfg_scale: number;
  start_image_url: string;
  end_image_url: string;
  duration: "10";
  generate_audio: false;
};

export function buildMorphInput(startUrl: string, endUrl: string): MorphInput {
  return {
    prompt: MORPH_PROMPT,
    negative_prompt: MORPH_NEGATIVE_PROMPT,
    cfg_scale: MORPH_CFG_SCALE,
    start_image_url: startUrl,
    end_image_url: endUrl,
    duration: MORPH_DURATION_SECONDS,
    generate_audio: false,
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
  end: Blob;
  gateway: FalGateway;
  onProgress: (update: ProgressUpdate) => void;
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

  options.onProgress({ message: "Uploading both photos", percent: 18 });
  const [startUrl, endUrl] = await Promise.all([
    options.gateway.upload(options.start),
    options.gateway.upload(options.end),
  ]);

  if (options.signal?.aborted) {
    throw new MorphError("aborted", "The transformation was cancelled.");
  }

  options.onProgress({ message: "Starting the transformation", percent: 32 });
  const { requestId } = await options.gateway.submit(
    buildMorphInput(startUrl, endUrl),
  );

  const started = now();

  const stop = async (kind: MorphErrorKind, message: string): Promise<never> => {
    await cancelQuietly(options.gateway, requestId);
    throw new MorphError(kind, message);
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
      throw mapProviderError(error);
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
        message: "Transforming the subject. This usually takes a few minutes.",
        percent: 72,
      });
    }

    await pause(pollMs);
  }

  let videoUrl = "";
  try {
    videoUrl = (await options.gateway.result(requestId)).videoUrl;
  } catch (error) {
    throw mapProviderError(error);
  }

  if (!videoUrl) {
    throw new MorphError(
      "result",
      "The transformation finished without a video. Try again.",
    );
  }

  return videoUrl;
}
