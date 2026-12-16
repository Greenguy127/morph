import { readFile, rm } from "node:fs/promises";
import path from "node:path";
import {
  MorphError,
  mapProviderError,
  safetyStageLabel,
  type MorphErrorKind,
  type SafetyStage,
} from "@/lib/errors";
import type { Region } from "@/lib/regions";
import {
  buildKeyframeClipInput,
  buildKeyframeImageInput,
  KEYFRAME_CLIP_COUNT,
  KEYFRAME_FRACTIONS,
  KEYFRAME_INBETWEEN_COUNT,
  type ImageEditInput,
  type ImageGateway,
} from "@/lib/keyframe-plan";
import {
  type FalGateway,
  type MorphInput,
  type ProgressUpdate,
  type QueueSnapshot,
} from "@/lib/morph";
import { joinKeyframeClips } from "@/lib/concat";

export type { ImageGateway };

const IMAGE_TIMEOUT_MS = 5 * 60 * 1000;
const CLIP_TIMEOUT_MS = 12 * 60 * 1000;
const DEFAULT_POLL_MS = 4000;

function sleep(ms: number) {
  return new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });
}

async function cancelQuietly(cancel: () => Promise<void>) {
  try {
    await cancel();
  } catch {
    /* The job may already be finished. */
  }
}

async function uploadJpeg(
  upload: (file: Blob) => Promise<string>,
  filePath: string,
): Promise<string> {
  const bytes = await readFile(filePath);
  return upload(new Blob([bytes], { type: "image/jpeg" }));
}

/**
 * Polls one fal queue job. Cancels it on abort or timeout so a dropped
 * client does not leave a paid job running.
 */
async function waitForQueue(options: {
  status: () => Promise<QueueSnapshot>;
  cancel: () => Promise<void>;
  signal?: AbortSignal;
  timeoutMs: number;
  pollMs: number;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
  stage: SafetyStage;
}): Promise<void> {
  const started = options.now();
  const stop = async (kind: MorphErrorKind, message: string): Promise<never> => {
    await cancelQuietly(options.cancel);
    throw new MorphError(kind, message, safetyStageLabel(options.stage));
  };
  while (true) {
    if (options.signal?.aborted) {
      await stop("aborted", "The transformation was cancelled.");
    }
    if (options.now() - started > options.timeoutMs) {
      await stop(
        "timeout",
        "The transformation took too long and was stopped. Try again.",
      );
    }
    let snapshot: QueueSnapshot;
    try {
      snapshot = await options.status();
    } catch (error) {
      await cancelQuietly(options.cancel);
      throw mapProviderError(error, options.stage);
    }
    if (snapshot.status === "COMPLETED") return;
    if (options.signal?.aborted) {
      await stop("aborted", "The transformation was cancelled.");
    }
    await options.sleep(options.pollMs);
  }
}

export type KeyframeRunOptions = {
  startPath: string;
  endPath: string;
  region: Region;
  workDir: string;
  upload: (file: Blob) => Promise<string>;
  images: ImageGateway;
  video: FalGateway;
  download: (url: string, destPath: string) => Promise<unknown>;
  join?: typeof joinKeyframeClips;
  onProgress: (update: ProgressUpdate) => void;
  /** Called with 1..KEYFRAME_INBETWEEN_COUNT once each generated still is on disk. */
  onKeyframe?: (index: number, filePath: string) => void | Promise<void>;
  /** Called with 1..KEYFRAME_CLIP_COUNT once each clip file is on disk. Not called for a clip that failed. */
  onClip?: (index: number, filePath: string) => void | Promise<void>;
  signal?: AbortSignal;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  timeoutImageMs?: number;
  timeoutClipMs?: number;
  pollMs?: number;
  hasKey?: () => boolean;
};

/**
 * Builds the in-between stills one at a time, then one silent Kling clip
 * between each pair of frames, then writes `joined.mp4` in `workDir`.
 * Downloads stream to disk. Only one provider call is in flight at a time.
 */

/** Progress inside a band, so a long run stays within 0–100. */
function stepPercent(start: number, end: number, step: number, total: number) {
  return Math.round(start + ((end - start) * step) / Math.max(1, total));
}
export async function runKeyframePipeline(
  options: KeyframeRunOptions,
): Promise<string> {
  const hasKey = options.hasKey ?? (() => Boolean(process.env.FAL_KEY?.trim()));
  if (!hasKey()) {
    throw new MorphError(
      "config",
      "The server is missing FAL_KEY. Add it to the environment and restart.",
    );
  }

  const pause = options.sleep ?? sleep;
  const now = options.now ?? Date.now;
  const pollMs = options.pollMs ?? DEFAULT_POLL_MS;
  const join = options.join ?? joinKeyframeClips;
  const imageTimeout = options.timeoutImageMs ?? IMAGE_TIMEOUT_MS;
  const clipTimeout = options.timeoutClipMs ?? CLIP_TIMEOUT_MS;

  options.onProgress({ message: "Uploading both photos", percent: 12 });
  const startUrl = await uploadJpeg(options.upload, options.startPath);
  const endUrl = await uploadJpeg(options.upload, options.endPath);
  if (options.signal?.aborted) {
    throw new MorphError("aborted", "The transformation was cancelled.");
  }

  const frameUrls: string[] = [startUrl];
  const framePaths: string[] = [options.startPath];
  let previousUrl: string | undefined;

  for (let index = 0; index < KEYFRAME_INBETWEEN_COUNT; index += 1) {
    const step = index + 1;
    options.onProgress({
      message: `Making keyframes ${step}/${KEYFRAME_INBETWEEN_COUNT}`,
      percent: stepPercent(14, 46, step, KEYFRAME_INBETWEEN_COUNT),
    });
    const input = buildKeyframeImageInput({
      startUrl,
      endUrl,
      previousUrl,
      fraction: KEYFRAME_FRACTIONS[index],
      region: options.region,
    });
    const imageUrl = await runImage(options, input, step, {
      pause,
      now,
      pollMs,
      timeoutMs: imageTimeout,
    });
    const filePath = path.join(options.workDir, `kf-${step}.jpg`);
    await options.download(imageUrl, filePath);
    if (options.signal?.aborted) {
      throw new MorphError("aborted", "The transformation was cancelled.");
    }
    await options.onKeyframe?.(step, filePath);
    previousUrl = await uploadJpeg(options.upload, filePath);
    frameUrls.push(previousUrl);
    framePaths.push(filePath);
  }

  frameUrls.push(endUrl);
  framePaths.push(options.endPath);

  const clipPaths: string[] = [];
  for (let index = 0; index < KEYFRAME_CLIP_COUNT; index += 1) {
    const step = index + 1;
    options.onProgress({
      message: `Clip ${step}/${KEYFRAME_CLIP_COUNT}`,
      percent: stepPercent(48, 90, step, KEYFRAME_CLIP_COUNT),
    });
    const input = buildKeyframeClipInput(
      frameUrls[index],
      frameUrls[index + 1],
      options.region,
    );
    const videoUrl = await runClip(options, input, step, {
      pause,
      now,
      pollMs,
      timeoutMs: clipTimeout,
    });
    const filePath = path.join(options.workDir, `clip-${index}.mp4`);
    await options.download(videoUrl, filePath);
    if (options.signal?.aborted) {
      throw new MorphError("aborted", "The transformation was cancelled.");
    }
    await options.onClip?.(step, filePath);
    clipPaths.push(filePath);
  }

  options.onProgress({ message: "Joining", percent: 92 });
  const joined = path.join(options.workDir, "joined.mp4");
  await join({
    clips: clipPaths,
    boundaries: framePaths,
    outputPath: joined,
    signal: options.signal,
  });
  await Promise.all(clipPaths.map((file) => rm(file, { force: true })));
  return joined;
}

async function runImage(
  options: KeyframeRunOptions,
  input: ImageEditInput,
  step: number,
  clock: {
    pause: (ms: number) => Promise<void>;
    now: () => number;
    pollMs: number;
    timeoutMs: number;
  },
): Promise<string> {
  const stage: SafetyStage = {
    type: "keyframe",
    index: step,
    total: KEYFRAME_INBETWEEN_COUNT,
  };
  let requestId = "";
  try {
    requestId = (await options.images.submitImage(input)).requestId;
  } catch (error) {
    throw mapProviderError(error, stage);
  }
  await waitForQueue({
    status: () => options.images.imageStatus(requestId),
    cancel: () => options.images.cancelImage(requestId),
    signal: options.signal,
    timeoutMs: clock.timeoutMs,
    pollMs: clock.pollMs,
    sleep: clock.pause,
    now: clock.now,
    stage,
  });
  try {
    const imageUrl = (await options.images.imageResult(requestId)).imageUrl;
    if (!imageUrl) {
      throw new MorphError(
        "result",
        "A keyframe finished without an image. Try again.",
      );
    }
    return imageUrl;
  } catch (error) {
    throw mapProviderError(error, stage);
  }
}

async function runClip(
  options: KeyframeRunOptions,
  input: MorphInput,
  step: number,
  clock: {
    pause: (ms: number) => Promise<void>;
    now: () => number;
    pollMs: number;
    timeoutMs: number;
  },
): Promise<string> {
  const stage: SafetyStage = {
    type: "clip",
    index: step,
    total: KEYFRAME_CLIP_COUNT,
  };
  let requestId = "";
  try {
    requestId = (await options.video.submit(input)).requestId;
  } catch (error) {
    throw mapProviderError(error, stage);
  }
  await waitForQueue({
    status: () => options.video.status(requestId),
    cancel: () => options.video.cancel(requestId),
    signal: options.signal,
    timeoutMs: clock.timeoutMs,
    pollMs: clock.pollMs,
    sleep: clock.pause,
    now: clock.now,
    stage,
  });
  try {
    const videoUrl = (await options.video.result(requestId)).videoUrl;
    if (!videoUrl) {
      throw new MorphError(
        "result",
        "The transformation finished without a video. Try again.",
      );
    }
    return videoUrl;
  } catch (error) {
    throw mapProviderError(error, stage);
  }
}
