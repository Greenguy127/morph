import { randomUUID } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  ImagePrepareError,
  MorphError,
  logFailure,
  safetyError,
  toClientMessage,
} from "@/lib/errors";
import {
  cropToPixels,
  extractCrop,
  matchRectAspects,
  orientImage,
  prepareFrame,
} from "@/lib/images";
import {
  DEFAULT_MORPH_DURATION,
  DEFAULT_MORPH_MODE,
  isMorphDuration,
  isMorphMode,
  type MorphMode,
  type MorphDuration,
  type MorphVoice,
  type ProgressUpdate,
} from "@/lib/morph";
import {
  DEFAULT_VOICE,
  isVoiceOption,
  normalizeVoiceLine,
  voiceLineLength,
  voiceLineLimit,
} from "@/lib/voice-line";
import { checkVoiceLine } from "@/lib/voice-moderation";
import { isRegion, parseCrop, presetCrop, type Region } from "@/lib/regions";
import {
  jobsRoot,
  ledgerOf,
  writeCheckpoint,
  type FrameLedger,
  type JobCheckpoint,
} from "@/lib/checkpoint";
import { createTransformJob } from "@/lib/jobs";
import { sendPush } from "@/lib/notify";
import { describePartials, type PartialAsset } from "@/lib/partials";
import {
  KEYFRAME_CLIP_COUNT,
  KEYFRAME_INBETWEEN_COUNT,
} from "@/lib/keyframe-plan";
import { enqueueJob } from "@/lib/job-queue";

const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;

export type TransformDeps = {
  hasKey: () => boolean;
  run: (args: {
    start: Blob;
    /** Omitted in Talk only mode. */
    end?: Blob;
    mode: MorphMode;
    region: Region;
    duration: MorphDuration;
    voice: MorphVoice;
    onProgress: (update: ProgressUpdate) => void;
    signal: AbortSignal;
    resumeRequestId?: string;
    onSubmitted?: (requestId: string) => Promise<void> | void;
  }) => Promise<string>;
  /** Streams the provider video to `destPath`. */
  download: (url: string, destPath: string) => Promise<unknown>;
  /** Reads `inputPath`, burns the AI mark, writes `outputPath`. */
  watermark: (
    inputPath: string,
    outputPath: string,
    signal?: AbortSignal,
  ) => Promise<void>;
  /** Burns the same AI mark onto one finished keyframe still. */
  watermarkImage?: (
    inputPath: string,
    outputPath: string,
    signal?: AbortSignal,
  ) => Promise<void>;
  /** Joins consecutive finished clips. Same function as a full smooth video. */
  join?: (args: {
    clips: string[];
    boundaries: string[];
    outputPath: string;
    signal?: AbortSignal;
  }) => Promise<void>;
  /**
   * Smooth keyframes: in-between stills, one clip between each pair, one joined file.
   * Returns the path of the joined mp4 inside `workDir`.
   */
  runKeyframes?: (args: {
    startPath: string;
    endPath: string;
    region: Region;
    workDir: string;
    signal: AbortSignal;
    onProgress: (update: ProgressUpdate) => void;
    onKeyframe: (index: number, filePath: string) => void | Promise<void>;
    onClip: (index: number, filePath: string) => void | Promise<void>;
    recall?: FrameLedger;
    saveRecall?: (ledger: FrameLedger) => Promise<void>;
  }) => Promise<string>;
  /** Reserves the on-disk slot for the finished video. */
  reserve: () => Promise<{
    id: string;
    partPath: string;
    commit: () => Promise<void>;
    abort: () => Promise<void>;
  }>;
};

function jsonError(status: number, error: string) {
  return Response.json({ error }, { status });
}

function checkFile(file: FormDataEntryValue | null, label: "1" | "2") {
  if (!(file instanceof File) || file.size === 0) {
    return `Choose a photo for box ${label}.`;
  }
  if (file.size > MAX_UPLOAD_BYTES) {
    return "Each photo needs to be under 20 MB.";
  }
  if (file.type.startsWith("video/")) {
    return "Choose a still photo, not a video.";
  }
  if (
    file.type &&
    !file.type.startsWith("image/") &&
    file.type !== "application/octet-stream"
  ) {
    return "Choose a photo.";
  }
  return null;
}

export async function handleTransform(
  request: Request,
  deps: TransformDeps,
): Promise<Response> {
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return jsonError(400, "Could not read those photos. Try again.");
  }

  const modeValue = form.get("mode");
  if (modeValue !== null && !isMorphMode(modeValue)) {
    return jsonError(400, "Choose Transform or Talk only.");
  }
  const mode: MorphMode = modeValue === null ? DEFAULT_MORPH_MODE : modeValue;
  const talk = mode === "talk";

  const image1 = form.get("image1");
  const image2 = form.get("image2");
  let problem: string | null;
  if (talk) {
    problem = checkFile(image1, "1");
    if (
      !problem &&
      image2 !== null &&
      !(typeof image2 === "string" && image2 === "")
    ) {
      problem = "Talk only uses one photo. Remove the second photo.";
    }
  } else {
    problem = checkFile(image1, "1") ?? checkFile(image2, "2");
  }
  if (problem) return jsonError(400, problem);
  if (!deps.hasKey()) {
    return jsonError(
      503,
      "The server is missing FAL_KEY. Add it to the environment and restart.",
    );
  }

  const regionValue = form.get("region");
  if (!talk && !isRegion(regionValue)) {
    return jsonError(400, "Choose Face & Head, Torso & Arms, or Hips & Legs.");
  }
  const region: Region = isRegion(regionValue) ? regionValue : "face";

  const framingValue = form.get("framing");
  if (
    framingValue !== null &&
    framingValue !== "asis" &&
    framingValue !== "face"
  ) {
    return jsonError(400, "Choose As is or Face close-up for the framing.");
  }
  const framing: "asis" | "face" = framingValue === "face" ? "face" : "asis";

  const durationValue = form.get("duration");
  if (durationValue !== null && !isMorphDuration(durationValue)) {
    return jsonError(400, "Choose a 5 second or 10 second video.");
  }
  const duration: MorphDuration =
    durationValue === null ? DEFAULT_MORPH_DURATION : durationValue;

  const keyframesValue = form.get("keyframes");
  if (
    keyframesValue !== null &&
    keyframesValue !== "0" &&
    keyframesValue !== "1"
  ) {
    return jsonError(400, "Choose smooth keyframes or a single clip.");
  }
  // Absent means a single clip, so older clients keep working. The page sends "1" by default.
  const keyframes = !talk && keyframesValue === "1";

  const voiceLineValue = form.get("voiceLine");
  if (voiceLineValue !== null && typeof voiceLineValue !== "string") {
    return jsonError(400, "The voice line needs to be text.");
  }
  const voiceText = normalizeVoiceLine(voiceLineValue ?? "");
  const voiceValue = form.get("voice");
  if (voiceValue !== null && !isVoiceOption(voiceValue)) {
    return jsonError(
      400,
      "Choose Auto, Female, Male, Deep, or Soft for the voice.",
    );
  }
  let voice: MorphVoice = null;
  // Smooth mode stays silent. A voice line would be repeated or split across every clip.
  if (keyframes) {
    voice = null;
  } else if (talk && !voiceText) {
    return jsonError(400, "Add a voice line for Talk only.");
  } else if (voiceText) {
    const limit = voiceLineLimit(duration);
    if (voiceLineLength(voiceText) > limit) {
      return jsonError(
        400,
        `That voice line is too long for a ${duration} second video. Keep it to ${limit} characters.`,
      );
    }
    if (checkVoiceLine(voiceText)) {
      const blocked = safetyError({ type: "voice" });
      logFailure(blocked);
      return jsonError(400, blocked.message);
    }
    voice = { text: voiceText, voice: voiceValue ?? DEFAULT_VOICE };
  }

  if (keyframes) {
    return startKeyframeJob({
      image1: image1 as File,
      image2: image2 as File,
      region,
      crop1: form.get("crop1"),
      crop2: form.get("crop2"),
      deps,
    });
  }

  return startClipJob({
    image1: image1 as File,
    image2: talk ? undefined : (image2 as File),
    mode,
    region,
    framing,
    duration,
    voice,
    crop1: form.get("crop1"),
    crop2: form.get("crop2"),
    deps,
  });
}

/**
 * Single clip and Talk only. Returns immediately. Closing the tab does not
 * abort the provider request.
 */
async function startClipJob(options: {
  image1: File;
  image2?: File;
  mode: MorphMode;
  region: Region;
  framing: "asis" | "face";
  duration: MorphDuration;
  voice: MorphVoice;
  crop1: FormDataEntryValue | null;
  crop2: FormDataEntryValue | null;
  deps: TransformDeps;
}): Promise<Response> {
  const { image1, image2, mode, region, framing, duration, voice, crop1, crop2, deps } =
    options;
  const talk = mode === "talk";
  const id = randomUUID();
  const workDir = path.join(jobsRoot(), id);
  try {
    await mkdir(workDir, { recursive: true });
    await writeFile(
      path.join(workDir, "upload-1"),
      Buffer.from(await image1.arrayBuffer()),
    );
    if (image2) {
      await writeFile(
        path.join(workDir, "upload-2"),
        Buffer.from(await image2.arrayBuffer()),
      );
    }
  } catch {
    await rm(workDir, { recursive: true, force: true }).catch(() => undefined);
    return jsonError(400, "Could not read those photos. Try again.");
  }

  const checkpoint: JobCheckpoint = {
    version: 1,
    id,
    kind: "clip",
    status: "running",
    message: talk ? "Preparing the photo" : "Cropping both photos to the chosen area",
    percent: 8,
    region,
    mode,
    duration,
    voice,
    framing,
    stillUrls: [],
  };
  await writeCheckpoint(workDir, checkpoint);
  const job = createTransformJob(workDir, id);

  void enqueueJob(async () => {
    let slot: Awaited<ReturnType<TransformDeps["reserve"]>> | undefined;
    try {
      job.update(checkpoint.message, 10);
      let startFrame: File;
      let endFrame: File | undefined;
      if (talk && framing === "asis") {
        const whole = await prepareFrame(
          await readFile(path.join(workDir, "upload-1")),
        );
        startFrame = new File([new Uint8Array(whole)], "start.jpg", {
          type: "image/jpeg",
        });
      } else if (talk) {
        const startImage = await orientImage(
          await readFile(path.join(workDir, "upload-1")),
        );
        const startCrop = parseCrop(crop1) ?? presetCrop("face", startImage);
        const startCut = await extractCrop(
          startImage,
          cropToPixels(startCrop, startImage),
        );
        startFrame = new File([new Uint8Array(startCut)], "start.jpg", {
          type: "image/jpeg",
        });
      } else {
        const frames = await regionFrames(
          await readFile(path.join(workDir, "upload-1")),
          await readFile(path.join(workDir, "upload-2")),
          region,
          crop1,
          crop2,
        );
        startFrame = new File([new Uint8Array(frames.start)], "start.jpg", {
          type: "image/jpeg",
        });
        endFrame = new File([new Uint8Array(frames.end)], "end.jpg", {
          type: "image/jpeg",
        });
      }
      await writeFile(path.join(workDir, "start.jpg"), Buffer.from(await startFrame.arrayBuffer()));
      if (endFrame) {
        await writeFile(path.join(workDir, "end.jpg"), Buffer.from(await endFrame.arrayBuffer()));
      }

      const providerUrl = await deps.run({
        start: startFrame,
        end: endFrame,
        mode,
        region,
        duration,
        voice,
        signal: job.signal,
        onProgress: (update) => job.update(update.message, update.percent),
        onSubmitted: async (requestId) => {
          checkpoint.requestId = requestId;
          await writeCheckpoint(workDir, checkpoint);
        },
      });
      if (job.signal.aborted || job.status !== "running") return;

      job.update("Adding the AI mark", 90);
      const rawPath = path.join(workDir, "provider.mp4");
      await deps.download(providerUrl, rawPath);
      slot = await deps.reserve();
      await deps.watermark(rawPath, slot.partPath, job.signal);
      await rm(rawPath, { force: true });
      if (job.signal.aborted || job.status !== "running") {
        await slot.abort();
        slot = undefined;
        return;
      }
      await slot.commit();
      const videoId = slot.id;
      slot = undefined;
      checkpoint.status = "complete";
      checkpoint.videoId = videoId;
      checkpoint.message = "Ready";
      checkpoint.percent = 100;
      await writeCheckpoint(workDir, checkpoint);
      job.complete(videoId);
      await notifyCheckpoint(checkpoint);
    } catch (error) {
      if (slot) await slot.abort().catch(() => undefined);
      if (job.status !== "running") return;
      if (!(error instanceof MorphError) || error.kind !== "aborted") {
        logFailure(error);
      }
      const message =
        error instanceof ImagePrepareError
          ? error.message
          : error instanceof MorphError
            ? error.message
            : toClientMessage(error);
      checkpoint.status = "error";
      checkpoint.error = message;
      await writeCheckpoint(workDir, checkpoint).catch(() => undefined);
      job.fail(message);
      await notifyCheckpoint(checkpoint);
    }
  });

  return Response.json(
    { jobId: id },
    { status: 202, headers: { "Cache-Control": "no-store" } },
  );
}

async function notifyCheckpoint(checkpoint: JobCheckpoint) {
  if (!checkpoint.push) return;
  const ready = checkpoint.status === "complete";
  try {
    await sendPush(checkpoint.push, {
      title: ready ? "Morph is ready" : "Morph stopped",
      body: ready
        ? "Your video is ready. Open Morph to watch it."
        : checkpoint.error || "The transformation stopped. Open Morph for details.",
      url: "/",
    });
  } catch (error) {
    logFailure(error);
  }
}

/** Decode each photo once, one after the other, then cut the shared crop. */
async function regionFrames(
  firstBytes: Buffer,
  secondBytes: Buffer,
  region: Region,
  crop1: FormDataEntryValue | null,
  crop2: FormDataEntryValue | null,
): Promise<{ start: Buffer; end: Buffer }> {
  const startImage = await orientImage(firstBytes);
  const endImage = await orientImage(secondBytes);
  const startCrop = parseCrop(crop1) ?? presetCrop(region, startImage);
  const endCrop = parseCrop(crop2) ?? presetCrop(region, endImage);
  const [startRect, endRect] = matchRectAspects(
    cropToPixels(startCrop, startImage),
    cropToPixels(endCrop, endImage),
  );
  const start = await extractCrop(startImage, startRect);
  const end = await extractCrop(endImage, endRect);
  return { start, end };
}

/**
 * Saves the uploads, returns a job id immediately, and keeps working after
 * the response. Closing the page does not stop the job. The request's own
 * abort signal is not used: it fires when this response finishes.
 */
async function startKeyframeJob(options: {
  image1: File;
  image2: File;
  region: Region;
  crop1: FormDataEntryValue | null;
  crop2: FormDataEntryValue | null;
  deps: TransformDeps;
}): Promise<Response> {
  const { image1, image2, region, crop1, crop2, deps } = options;
  if (!deps.runKeyframes) {
    return jsonError(500, "The transformation failed. Try again in a moment.");
  }

  const id = randomUUID();
  const workDir = path.join(jobsRoot(), id);
  try {
    await mkdir(workDir, { recursive: true });
    await writeFile(
      path.join(workDir, "upload-1"),
      Buffer.from(await image1.arrayBuffer()),
    );
    await writeFile(
      path.join(workDir, "upload-2"),
      Buffer.from(await image2.arrayBuffer()),
    );
  } catch {
    await rm(workDir, { recursive: true, force: true }).catch(() => undefined);
    return jsonError(400, "Could not read those photos. Try again.");
  }

  const checkpoint: JobCheckpoint = {
    version: 1,
    id,
    kind: "keyframes",
    status: "running",
    message: "Cropping both photos to the chosen area",
    percent: 8,
    region,
    mode: "transform",
    duration: "10",
    voice: null,
    framing: "asis",
    stillUrls: [],
  };
  await writeCheckpoint(workDir, checkpoint);
  const job = createTransformJob(workDir, id);
  const directory = workDir;
  void enqueueJob(async () => {
    let slot: Awaited<ReturnType<TransformDeps["reserve"]>> | undefined;
    const keyframePaths: string[] = [];
    const clipPaths: string[] = [];
    const readyClipUrls: (string | undefined)[] = [];
    const markedKeyframes = new Set<number>();
    let startPath = "";
    try {
      job.update("Cropping both photos to the chosen area", 10);
      const frames = await regionFrames(
        await readFile(path.join(directory, "upload-1")),
        await readFile(path.join(directory, "upload-2")),
        region,
        crop1,
        crop2,
      );
      await rm(path.join(directory, "upload-1"), { force: true });
      await rm(path.join(directory, "upload-2"), { force: true });
      startPath = path.join(directory, "start.jpg");
      const endPath = path.join(directory, "end.jpg");
      await writeFile(startPath, frames.start);
      await writeFile(endPath, frames.end);

      const joined = await deps.runKeyframes!({
        startPath,
        endPath,
        region,
        workDir: directory,
        signal: job.signal,
        recall: ledgerOf(checkpoint),
        saveRecall: async (ledger) => {
          checkpoint.startUrl = ledger.startUrl;
          checkpoint.endUrl = ledger.endUrl;
          checkpoint.stillUrls = ledger.stillUrls;
          checkpoint.pendingImage = ledger.pendingImage;
          checkpoint.pendingClip = ledger.pendingClip;
          await writeCheckpoint(directory, checkpoint);
        },
        onProgress: (update) => job.update(update.message, update.percent),
        onKeyframe: async (index, filePath) => {
          keyframePaths[index - 1] = filePath;
          if (!deps.watermarkImage) {
            job.addFrame(index, filePath);
            return;
          }
          const marked = path.join(directory, `kf-${index}-marked.jpg`);
          await deps.watermarkImage(filePath, marked);
          job.addFrame(index, marked);
          markedKeyframes.add(index);
        },
        onClip: async (index, filePath) => {
          clipPaths[index - 1] = filePath;
          try {
            const slot = await deps.reserve();
            await deps.watermark(filePath, slot.partPath);
            await slot.commit();
            const url = `/api/videos/${slot.id}`;
            readyClipUrls[index - 1] = url;
            job.addClip(index, url);
          } catch {
            /* The raw clip stays for a later mark. The provider is not called again. */
          }
        },
      });
      if (job.signal.aborted || job.status !== "running") return;

      job.update("Adding the AI mark", 96);
      slot = await deps.reserve();
      await deps.watermark(joined, slot.partPath, job.signal);
      await rm(joined, { force: true });
      await rm(startPath, { force: true });
      await rm(endPath, { force: true });
      if (job.signal.aborted || job.status !== "running") {
        await slot.abort();
        slot = undefined;
        return;
      }
      await slot.commit();
      const videoId = slot.id;
      slot = undefined;
      checkpoint.status = "complete";
      checkpoint.videoId = videoId;
      checkpoint.message = "Ready";
      checkpoint.percent = 100;
      await writeCheckpoint(directory, checkpoint);
      job.complete(videoId);
      await notifyCheckpoint(checkpoint);
    } catch (error) {
      if (slot) await slot.abort().catch(() => undefined);
      if (job.status !== "running") return;
      if (error instanceof ImagePrepareError) {
        job.fail(error.message);
        return;
      }
      if (!(error instanceof MorphError) || error.kind !== "aborted") {
        logFailure(error);
      }
      const message =
        error instanceof MorphError ? error.message : toClientMessage(error);
      const finishedKeyframes = keyframePaths.filter((file) => file.length > 0);
      const finishedClips = clipPaths.filter((file) => file.length > 0);
      let partials: PartialAsset[] = [];
      if (job.status === "running" && (finishedKeyframes.length > 0 || finishedClips.length > 0)) {
        job.update("Saving what finished", 94);
        try {
          partials = await saveFinishedParts({
            deps,
            jobId: job.id,
            directory,
            startPath,
            keyframes: finishedKeyframes,
            clips: finishedClips,
            readyClipUrls,
            markedKeyframes,
            addFrame: (index, filePath) => job.addFrame(index, filePath),
          });
        } catch {
          partials = [];
        }
      }
      if (job.status !== "running") return;
      const summary = describePartials({
        blocked: error instanceof MorphError && error.kind === "safety",
        stage: error instanceof MorphError ? error.stage : undefined,
        keyframes: partials.filter((item) => item.kind === "image").length,
        clips: partials.filter(
          (item) => item.kind === "video" && item.label.startsWith("Clip "),
        ).length,
      });
      checkpoint.status = "error";
      checkpoint.error = message;
      await writeCheckpoint(directory, checkpoint).catch(() => undefined);
      job.fail(message, {
        summary: summary ?? undefined,
        partials,
        keepFiles: partials.some((item) => item.kind === "image"),
      });
      await notifyCheckpoint(checkpoint);
    }
  });

  return Response.json(
    { jobId: job.id },
    { status: 202, headers: { "Cache-Control": "no-store" } },
  );
}

/**
 * Watermarks pieces that already exist on disk. Does not call fal again.
 * Join runs on the raw clips first, then each clip and still is marked on its own.
 */
async function saveFinishedParts(options: {
  deps: TransformDeps;
  jobId: string;
  directory: string;
  startPath: string;
  keyframes: string[];
  clips: string[];
  readyClipUrls?: (string | undefined)[];
  markedKeyframes?: Set<number>;
  addFrame: (index: number, filePath: string) => void;
}): Promise<PartialAsset[]> {
  const { deps, clips, keyframes, startPath, directory, jobId, addFrame } = options;
  const readyClipUrls = options.readyClipUrls ?? [];
  const markedKeyframes = options.markedKeyframes ?? new Set<number>();
  const assets: PartialAsset[] = [];

  if (clips.length >= 2 && deps.join && startPath) {
    const boundaries = [startPath, ...keyframes.slice(0, clips.length)];
    const joined = path.join(directory, "partial-join.mp4");
    if (boundaries.length === clips.length + 1 && boundaries.every((file) => file)) {
      try {
        await deps.join({
          clips,
          boundaries,
          outputPath: joined,
        });
        const slot = await deps.reserve();
        try {
          await deps.watermark(joined, slot.partPath);
          await slot.commit();
          assets.push({
            kind: "video",
            label: "Download what finished",
            url: `/api/videos/${slot.id}`,
            downloadUrl: `/api/videos/${slot.id}?download=1`,
          });
        } catch (error) {
          await slot.abort().catch(() => undefined);
          throw error;
        }
      } catch {
        /* The separate clips can still be saved. */
      } finally {
        await rm(joined, { force: true }).catch(() => undefined);
      }
    }
  }

  for (let index = 0; index < clips.length; index += 1) {
    const source = clips[index];
    if (!source) continue;
    const ready = readyClipUrls[index];
    if (ready) {
      assets.push({
        kind: "video",
        label: `Clip ${index + 1} of ${KEYFRAME_CLIP_COUNT}`,
        url: ready,
        downloadUrl: `${ready}?download=1`,
      });
      await rm(source, { force: true }).catch(() => undefined);
      continue;
    }
    try {
      const slot = await deps.reserve();
      try {
        await deps.watermark(source, slot.partPath);
        await slot.commit();
        assets.push({
          kind: "video",
          label: `Clip ${index + 1} of ${KEYFRAME_CLIP_COUNT}`,
          url: `/api/videos/${slot.id}`,
          downloadUrl: `/api/videos/${slot.id}?download=1`,
        });
      } catch (error) {
        await slot.abort().catch(() => undefined);
        throw error;
      }
    } catch {
      /* Skip a clip that could not be marked. Never offer the unmarked file. */
    } finally {
      await rm(source, { force: true }).catch(() => undefined);
    }
  }

  if (deps.watermarkImage) {
    for (let index = 0; index < keyframes.length; index += 1) {
      const source = keyframes[index];
      if (!source) continue;
      if (markedKeyframes.has(index + 1)) {
        assets.push({
          kind: "image",
          label: `Keyframe ${index + 1} of ${KEYFRAME_INBETWEEN_COUNT}`,
          url: `/api/transform/jobs/${jobId}/frame/${index + 1}`,
          downloadUrl: `/api/transform/jobs/${jobId}/frame/${index + 1}`,
        });
        await rm(source, { force: true }).catch(() => undefined);
        continue;
      }
      const marked = path.join(directory, `kf-${index + 1}-marked.jpg`);
      try {
        await deps.watermarkImage(source, marked);
        addFrame(index + 1, marked);
        assets.push({
          kind: "image",
          label: `Keyframe ${index + 1} of ${KEYFRAME_INBETWEEN_COUNT}`,
          url: `/api/transform/jobs/${jobId}/frame/${index + 1}`,
          downloadUrl: `/api/transform/jobs/${jobId}/frame/${index + 1}`,
        });
        await rm(source, { force: true }).catch(() => undefined);
      } catch {
        await rm(marked, { force: true }).catch(() => undefined);
      }
    }
  }

  return assets;
}
