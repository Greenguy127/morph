import { rm } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import type { PartialAsset } from "@/lib/partials";

/**
 * A phone can lock during a long smooth run. Progress updates refresh this
 * clock. It is longer than one Kling clip's 12-minute timeout, so a locked
 * screen does not cancel a step that is still running.
 */
const STALE_MS = 15 * 60 * 1000;
const KEEP_MS = 2 * 60 * 60 * 1000;

export type JobStatus = "running" | "complete" | "error";

export type TransformJob = {
  id: string;
  workDir: string;
  status: JobStatus;
  message: string;
  percent: number;
  videoUrl?: string;
  downloadUrl?: string;
  error?: string;
  partialSummary?: string;
  partials: PartialAsset[];
  /** Watermarked clip playback URLs, index 0 = clip 1. */
  clipUrls: (string | undefined)[];
  frames: Map<number, string>;
  signal: AbortSignal;
  touch: () => void;
  update: (message: string, percent: number) => void;
  addFrame: (index: number, filePath: string) => void;
  addClip: (index: number, url: string) => void;
  complete: (videoId: string) => void;
  fail: (
    message: string,
    extras?: { summary?: string; partials?: PartialAsset[]; keepFiles?: boolean },
  ) => void;
};

type Entry = {
  job: TransformJob;
  abort: AbortController;
  lastSeen: number;
  doneAt?: number;
  timer: ReturnType<typeof setInterval>;
};

const jobs = new Map<string, Entry>();

function clearTimer(entry: Entry) {
  clearInterval(entry.timer);
}

function sweep() {
  const cutoff = Date.now() - KEEP_MS;
  for (const [id, entry] of jobs) {
    if (entry.doneAt != null && entry.doneAt < cutoff) {
      clearTimer(entry);
      jobs.delete(id);
      void rm(entry.job.workDir, { recursive: true, force: true });
    }
  }
}

export function createTransformJob(workDir: string): TransformJob {
  sweep();
  const abort = new AbortController();
  const entry: Entry = {
    job: undefined as unknown as TransformJob,
    abort,
    lastSeen: Date.now(),
    timer: undefined as unknown as ReturnType<typeof setInterval>,
  };

  const job: TransformJob = {
    id: randomUUID(),
    workDir,
    status: "running",
    message: "Cropping both photos to the chosen area",
    percent: 8,
    partials: [],
    clipUrls: [],
    frames: new Map(),
    signal: abort.signal,
    touch() {
      entry.lastSeen = Date.now();
    },
    update(message, percent) {
      if (job.status !== "running") return;
      job.message = message;
      job.percent = percent;
      entry.lastSeen = Date.now();
    },
    addFrame(index, filePath) {
      job.frames.set(index, filePath);
      entry.lastSeen = Date.now();
    },
    addClip(index, url) {
      job.clipUrls[index - 1] = url;
      entry.lastSeen = Date.now();
    },
    complete(videoId) {
      if (job.status !== "running") return;
      job.status = "complete";
      job.message = "Ready";
      job.percent = 100;
      job.videoUrl = `/api/videos/${videoId}`;
      job.downloadUrl = `/api/videos/${videoId}?download=1`;
      entry.doneAt = Date.now();
      clearTimer(entry);
    },
    fail(message, extras) {
      if (job.status !== "running") return;
      job.status = "error";
      job.error = message;
      job.message = message;
      job.partialSummary = extras?.summary;
      job.partials = extras?.partials ?? [];
      entry.doneAt = Date.now();
      clearTimer(entry);
      abort.abort();
      if (!extras?.keepFiles) {
        void rm(workDir, { recursive: true, force: true });
      }
    },
  };
  entry.job = job;
  entry.timer = setInterval(() => {
    if (job.status !== "running") return;
    if (Date.now() - entry.lastSeen > STALE_MS) {
      job.fail("The transformation was cancelled.");
    }
  }, 15_000);
  entry.timer.unref?.();
  jobs.set(job.id, entry);
  return job;
}

export function getTransformJob(id: string): TransformJob | undefined {
  sweep();
  return jobs.get(id)?.job;
}

export function jobFramePath(id: string, index: number): string | undefined {
  const entry = jobs.get(id);
  if (!entry) return undefined;
  entry.job.touch();
  return entry.job.frames.get(index);
}

export function jobSnapshot(job: TransformJob) {
  job.touch();
  const previews = [...job.frames.keys()]
    .sort((a, b) => a - b)
    .map((index) => `/api/transform/jobs/${job.id}/frame/${index}`);
  return {
    status: job.status,
    message: job.message,
    percent: job.percent,
    previews,
    clips: job.clipUrls.map((url) => url ?? null),
    videoUrl: job.videoUrl,
    downloadUrl: job.downloadUrl,
    error: job.error,
    partialSummary: job.partialSummary,
    partials: job.partials,
  };
}

/** Test helper. Stops timers and drops in-memory jobs. */
export function disposeTransformJobsForTests() {
  for (const entry of jobs.values()) {
    clearTimer(entry);
    entry.abort.abort();
  }
  jobs.clear();
}
