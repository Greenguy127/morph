import {
  MorphError,
  mapProviderError,
  type MorphErrorKind,
} from "@/lib/errors";

/**
 * Kling 4.0 image-to-video. Schema rechecked against fal on 2026-12-07:
 * start_image_url is the first frame, end_image_url is the last frame,
 * duration is an integer from 3 to 30. Supported fields are prompt,
 * start_image_url, middle_image_urls, end_image_url, multi_prompt,
 * duration, resolution, and hdr. This endpoint does not accept
 * negative_prompt or cfg_scale, so avoidance rules live in the prompt.
 * It also does not expose a safety-checker switch. Do not add one,
 * and do not send a disable flag.
 */
export const FAL_ENDPOINT = "kling/v4/image-to-video";

export const MORPH_DURATION_SECONDS = 10;

export const MORPH_RESOLUTION = "1080p" as const;

export const MORPH_PROMPT = [
  "The opening frame is the starting subject and the closing frame is the finished subject.",
  "This is one continuous, unbroken camera shot held nearly still for the full ten seconds.",
  "The subject in the opening frame smoothly and gradually transforms into the subject in the closing frame through growth and change of shape and size: it grows, shrinks, stretches, and reshapes so its proportions, size, and silhouette change fluidly and continuously until it becomes the finished subject.",
  "Face or features, body, skin or fur, clothing, pose, and the surrounding scene all change together as part of that same gradual bodily transformation, never by being covered up or swapped in all at once.",
  "Throughout the transformation the subject gently sways and jiggles, with a soft side-to-side drift and a slight bounce.",
  "It works the same when a person becomes another person, a person becomes a creature, or a creature becomes another creature.",
  "Do not use cuts, scene transitions, fades, dissolves, wipes, flashes, or instant swaps.",
  "Do not use a curtain, cloth, clothing, or fabric falling over, dropping down, or covering the subject to hide the change or reveal the next form.",
  "Do not occlude the subject to conceal a jump or a sudden replacement.",
  "No extra subjects and no on-screen text.",
  "Finish on the ending image.",
].join(" ");

export type MorphInput = {
  prompt: string;
  start_image_url: string;
  end_image_url: string;
  duration: number;
  resolution: "720p" | "1080p";
};

export function buildMorphInput(startUrl: string, endUrl: string): MorphInput {
  return {
    prompt: MORPH_PROMPT,
    start_image_url: startUrl,
    end_image_url: endUrl,
    duration: MORPH_DURATION_SECONDS,
    resolution: MORPH_RESOLUTION,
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
