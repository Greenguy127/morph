import { access, readFile } from "node:fs/promises";
import path from "node:path";
import { joinKeyframeClips } from "@/lib/concat";
import {
  listJobDirs,
  readCheckpoint,
  writeCheckpoint,
  ledgerOf,
  type JobCheckpoint,
} from "@/lib/checkpoint";
import { createFalGateway } from "@/lib/fal-gateway";
import { enqueueJob } from "@/lib/job-queue";
import { createTransformJob, getTransformJob, type TransformJob } from "@/lib/jobs";
import { runKeyframePipeline } from "@/lib/keyframe-run";
import { runMorph } from "@/lib/morph";
import { downloadProviderFile } from "@/lib/provider-video";
import { reserveVideo } from "@/lib/video-store";
import { burnAiWatermarkFile } from "@/lib/watermark";
import { sendPush } from "@/lib/notify";
import { ImagePrepareError, MorphError, logFailure, toClientMessage } from "@/lib/errors";

let started = false;

async function fileExists(filePath: string) {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

async function notify(checkpoint: JobCheckpoint) {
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

/**
 * Continues jobs that were already submitted before this process started.
 * A saved provider request id is polled. It is not submitted again.
 */
export async function resumeSavedJobs(): Promise<void> {
  if (started) return;
  started = true;
  const dirs = await listJobDirs();
  for (const directory of dirs) {
    const saved = await readCheckpoint(directory);
    if (!saved || saved.status !== "running") continue;
    if (getTransformJob(saved.id)) continue;
    const job = createTransformJob(directory, saved.id);
    if (saved.push) job.setPush(saved.push);
    void enqueueJob(async () => {
      try {
        if (saved.kind === "keyframes") await resumeKeyframes(job, directory, saved);
        else await resumeClip(job, directory, saved);
      } catch (error) {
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
        saved.status = "error";
        saved.error = message;
        await writeCheckpoint(directory, saved).catch(() => undefined);
        job.fail(message);
        await notify(saved);
      }
    });
  }
}

async function resumeClip(job: TransformJob, directory: string, saved: JobCheckpoint) {
  const gateway = createFalGateway();
  const startPath = path.join(directory, "start.jpg");
  const endPath = path.join(directory, "end.jpg");
  if (!saved.requestId && !(await fileExists(startPath))) {
    throw new MorphError(
      "result",
      "The transformation was interrupted before it could resume. Try again.",
    );
  }
  const start = saved.requestId
    ? new Blob()
    : new Blob([new Uint8Array(await readFile(startPath))]);
  const end =
    saved.mode === "talk" || saved.requestId
      ? undefined
      : new Blob([new Uint8Array(await readFile(endPath))]);
  const providerUrl = await runMorph({
    start,
    end,
    gateway,
    mode: saved.mode,
    region: saved.region,
    duration: saved.duration,
    voice: saved.voice,
    resumeRequestId: saved.requestId,
    signal: job.signal,
    onProgress: (update) => job.update(update.message, update.percent),
    onSubmitted: async (requestId) => {
      saved.requestId = requestId;
      await writeCheckpoint(directory, saved);
    },
  });
  if (job.signal.aborted || job.status !== "running") return;
  const videoId = await storeDownloaded(providerUrl, directory, job);
  saved.status = "complete";
  saved.videoId = videoId;
  saved.message = "Ready";
  saved.percent = 100;
  await writeCheckpoint(directory, saved);
  job.complete(videoId);
  await notify(saved);
}

async function resumeKeyframes(
  job: TransformJob,
  directory: string,
  saved: JobCheckpoint,
) {
  const gateway = createFalGateway();
  const startPath = path.join(directory, "start.jpg");
  const endPath = path.join(directory, "end.jpg");
  if (saved.startUrl && !(await fileExists(startPath))) {
    await downloadProviderFile(saved.startUrl, startPath);
  }
  if (saved.endUrl && !(await fileExists(endPath))) {
    await downloadProviderFile(saved.endUrl, endPath);
  }
  if (!(await fileExists(startPath)) || !(await fileExists(endPath))) {
    throw new MorphError(
      "result",
      "The transformation was interrupted before it could resume. Try again.",
    );
  }
  const joined = await runKeyframePipeline({
    startPath,
    endPath,
    region: saved.region,
    workDir: directory,
    upload: (file) => gateway.upload(file),
    images: gateway,
    video: gateway,
    download: downloadProviderFile,
    join: joinKeyframeClips,
    signal: job.signal,
    recall: ledgerOf(saved),
    saveRecall: async (ledger) => {
      saved.startUrl = ledger.startUrl;
      saved.endUrl = ledger.endUrl;
      saved.stillUrls = ledger.stillUrls;
      saved.pendingImage = ledger.pendingImage;
      saved.pendingClip = ledger.pendingClip;
      await writeCheckpoint(directory, saved);
    },
    onProgress: (update) => job.update(update.message, update.percent),
    onKeyframe: (index, filePath) => job.addFrame(index, filePath),
  });
  if (job.signal.aborted || job.status !== "running") return;
  job.update("Adding the AI mark", 96);
  const slot = await reserveVideo();
  try {
    await burnAiWatermarkFile(joined, slot.partPath, job.signal);
    if (job.signal.aborted || job.status !== "running") {
      await slot.abort();
      return;
    }
    await slot.commit();
  } catch (error) {
    await slot.abort().catch(() => undefined);
    throw error;
  }
  saved.status = "complete";
  saved.videoId = slot.id;
  saved.message = "Ready";
  saved.percent = 100;
  await writeCheckpoint(directory, saved);
  job.complete(slot.id);
  await notify(saved);
}

async function storeDownloaded(
  providerUrl: string,
  directory: string,
  job: TransformJob,
) {
  job.update("Adding the AI mark", 90);
  const rawPath = path.join(directory, "provider.mp4");
  await downloadProviderFile(providerUrl, rawPath);
  const slot = await reserveVideo();
  try {
    await burnAiWatermarkFile(rawPath, slot.partPath, job.signal);
    if (job.signal.aborted || job.status !== "running") {
      await slot.abort();
      throw new MorphError("aborted", "The transformation was cancelled.");
    }
    await slot.commit();
    return slot.id;
  } catch (error) {
    await slot.abort().catch(() => undefined);
    throw error;
  }
}
