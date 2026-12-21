import { readFile } from "node:fs/promises";
import {
  MorphError,
  mapProviderError,
  type SafetyStage,
} from "@/lib/errors";
import type { MorphDuration, QueueSnapshot } from "@/lib/morph";
import {
  PROMPT_VIDEO_ENDPOINT,
  PROMPT_VOICE_ENDPOINT,
  buildPromptVideoInput,
  type PromptVideoElement,
  type PromptVideoInput,
} from "@/lib/prompt-video";
import {
  prepareReferenceVideo,
  type PreparedReference,
} from "@/lib/prompt-video-media";

export type PromptVideoGateway = {
  upload(file: Blob): Promise<string>;
  createVoice(voiceUrl: string): Promise<string>;
  submit(input: PromptVideoInput): Promise<{ requestId: string }>;
  status(requestId: string): Promise<QueueSnapshot>;
  result(requestId: string): Promise<{ videoUrl: string }>;
  cancel(requestId: string): Promise<void>;
};

const TIMEOUT_MS = 12 * 60 * 1000;
const POLL_MS = 4000;

function sleep(ms: number) {
  return new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });
}

async function waitFor(
  gateway: Pick<PromptVideoGateway, "status" | "cancel">,
  requestId: string,
  stage: SafetyStage,
  signal: AbortSignal | undefined,
  onQueue: (position?: number) => void,
  sleepFn: (ms: number) => Promise<void>,
  now: () => number,
) {
  const started = now();
  while (true) {
    if (signal?.aborted) {
      await gateway.cancel(requestId).catch(() => undefined);
      throw new MorphError("aborted", "The video was cancelled.");
    }
    if (now() - started > TIMEOUT_MS) {
      await gateway.cancel(requestId).catch(() => undefined);
      throw new MorphError(
        "timeout",
        "The video took too long and was stopped. Try again.",
      );
    }
    let snapshot: QueueSnapshot;
    try {
      snapshot = await gateway.status(requestId);
    } catch (error) {
      throw mapProviderError(error, stage);
    }
    if (snapshot.status === "COMPLETED") return;
    if (snapshot.status === "IN_QUEUE") onQueue(snapshot.queuePosition);
    await sleepFn(POLL_MS);
  }
}

export async function runPromptVideo(options: {
  prompt: string;
  duration: MorphDuration;
  videos: { path: string; label: string }[];
  workDir: string;
  gateway: PromptVideoGateway;
  download: (url: string, destPath: string) => Promise<unknown>;
  signal?: AbortSignal;
  onProgress: (update: { message: string; percent: number }) => void;
  prepare?: typeof prepareReferenceVideo;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  hasKey?: () => boolean;
}): Promise<string> {
  const hasKey = options.hasKey ?? (() => Boolean(process.env.FAL_KEY?.trim()));
  if (!hasKey()) {
    throw new MorphError(
      "config",
      "The server is missing FAL_KEY. Add it to the environment and restart.",
    );
  }
  const prepare = options.prepare ?? prepareReferenceVideo;
  const pause = options.sleep ?? sleep;
  const now = options.now ?? Date.now;
  const elements: PromptVideoElement[] = [];

  for (const [index, video] of options.videos.entries()) {
    options.onProgress({
      message: `Preparing video ${index + 1} of ${options.videos.length}`,
      percent: 12 + index * 8,
    });
    const clipPath = `${options.workDir}/ref-${index + 1}.mp4`;
    let prepared: PreparedReference;
    try {
      prepared = await prepare({
        inputPath: video.path,
        outputPath: clipPath,
        label: video.label,
        signal: options.signal,
      });
    } catch (error) {
      if (error instanceof MorphError) throw error;
      throw new MorphError(
        "provider",
        `${video.label} could not be prepared. Try a different clip.`,
      );
    }
    const bytes = await readFile(prepared.clipPath);
    const file = new File([new Uint8Array(bytes)], `ref-${index + 1}.mp4`, {
      type: "video/mp4",
    });
    const videoUrl = await options.gateway.upload(file);
    const element: PromptVideoElement = { video_url: videoUrl };
    if (prepared.canCloneVoice) {
      options.onProgress({
        message: `Cloning the voice from video ${index + 1}`,
        percent: 28 + index * 6,
      });
      const stage: SafetyStage = {
        type: "clone",
        index: index + 1,
        total: options.videos.length,
      };
      try {
        element.voice_id = await options.gateway.createVoice(videoUrl);
      } catch (error) {
        const mapped = mapProviderError(error, stage);
        if (mapped.kind === "safety" || mapped.kind === "credits") throw mapped;
        // A clip without clean single-speaker audio still guides appearance.
      }
    }
    elements.push(element);
  }

  options.onProgress({ message: "Starting the video", percent: 42 });
  const input = buildPromptVideoInput({
    prompt: options.prompt,
    duration: options.duration,
    elements,
  });
  const stage: SafetyStage = { type: "prompt-video" };
  let requestId = "";
  try {
    requestId = (await options.gateway.submit(input)).requestId;
  } catch (error) {
    throw mapProviderError(error, stage);
  }

  await waitFor(
    options.gateway,
    requestId,
    stage,
    options.signal,
    (position) => {
      options.onProgress({
        message:
          position != null && position > 0
            ? `Waiting in queue, position ${position}`
            : "Waiting in queue",
        percent: 55,
      });
    },
    pause,
    now,
  );
  options.onProgress({
    message: "Making the video. This usually takes a few minutes.",
    percent: 78,
  });

  let videoUrl = "";
  try {
    videoUrl = (await options.gateway.result(requestId)).videoUrl;
  } catch (error) {
    throw mapProviderError(error, stage);
  }
  if (!videoUrl) {
    throw new MorphError(
      "result",
      "The video finished without a file. Try again.",
    );
  }
  const rawPath = `${options.workDir}/prompt-raw.mp4`;
  await options.download(videoUrl, rawPath);
  return rawPath;
}

export { PROMPT_VIDEO_ENDPOINT, PROMPT_VOICE_ENDPOINT };
