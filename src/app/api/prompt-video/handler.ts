import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { MorphError, logFailure, safetyError, toClientMessage } from "@/lib/errors";
import { createTransformJob } from "@/lib/jobs";
import { enqueueJob } from "@/lib/job-queue";
import { sendPush } from "@/lib/notify";
import {
  DEFAULT_MORPH_DURATION,
  isMorphDuration,
  type MorphDuration,
} from "@/lib/morph";
import {
  PROMPT_MAX_CHARS,
  PROMPT_VIDEO_MAX_BYTES,
  normalizePrompt,
} from "@/lib/prompt-video";
import { checkVoiceLine } from "@/lib/voice-moderation";

export type PromptVideoDeps = {
  hasKey: () => boolean;
  run: (args: {
    prompt: string;
    duration: MorphDuration;
    videos: { path: string; label: string }[];
    workDir: string;
    signal: AbortSignal;
    onProgress: (update: { message: string; percent: number }) => void;
  }) => Promise<string>;
  watermark: (
    inputPath: string,
    outputPath: string,
    signal?: AbortSignal,
  ) => Promise<void>;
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

async function notifyJob(
  job: { push?: { endpoint: string; keys: { p256dh: string; auth: string } } },
  ready: boolean,
  error?: string,
) {
  if (!job.push) return;
  try {
    await sendPush(job.push, {
      title: ready ? "Morph is ready" : "Morph stopped",
      body: ready
        ? "Your video is ready. Open Morph to watch it."
        : error || "The video stopped. Open Morph for details.",
      url: "/",
    });
  } catch (notifyError) {
    logFailure(notifyError);
  }
}

function videoProblem(file: FormDataEntryValue | null, label: string): string | null {
  if (file === null || (typeof file === "string" && file === "")) return null;
  if (!(file instanceof File) || file.size === 0) {
    return `${label} could not be read. Try again.`;
  }
  if (file.size > PROMPT_VIDEO_MAX_BYTES) {
    return "Each video needs to be under 40 MB.";
  }
  if (file.type && !file.type.startsWith("video/") && file.type !== "application/octet-stream") {
    return "Attach a video, not a photo.";
  }
  return null;
}

export async function handlePromptVideo(
  request: Request,
  deps: PromptVideoDeps,
): Promise<Response> {
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return jsonError(400, "Could not read that prompt. Try again.");
  }

  const promptValue = form.get("prompt");
  if (typeof promptValue !== "string") {
    return jsonError(400, "Type a prompt for the video.");
  }
  const prompt = normalizePrompt(promptValue);
  if (!prompt) return jsonError(400, "Type a prompt for the video.");
  if (prompt.length > PROMPT_MAX_CHARS) {
    return jsonError(400, `Keep the prompt to ${PROMPT_MAX_CHARS} characters.`);
  }
  if (checkVoiceLine(prompt)) {
    const blocked = safetyError({ type: "prompt" });
    logFailure(blocked);
    return jsonError(400, blocked.message);
  }

  const durationValue = form.get("duration");
  if (durationValue !== null && !isMorphDuration(durationValue)) {
    return jsonError(400, "Choose a 5 second or 10 second video.");
  }
  const duration: MorphDuration =
    durationValue === null ? DEFAULT_MORPH_DURATION : durationValue;

  const first = form.get("video1");
  const second = form.get("video2");
  const third = form.get("video3");
  if (third !== null && !(typeof third === "string" && third === "")) {
    return jsonError(400, "Attach at most two videos.");
  }
  const problem = videoProblem(first, "Video 1") ?? videoProblem(second, "Video 2");
  if (problem) return jsonError(400, problem);

  const videos = [first, second].filter(
    (item): item is File => item instanceof File && item.size > 0,
  );
  if (videos.length > 0 && form.get("permission") !== "1") {
    return jsonError(
      400,
      "Confirm that you have permission from the people in these videos.",
    );
  }
  if (!deps.hasKey()) {
    return jsonError(
      503,
      "The server is missing FAL_KEY. Add it to the environment and restart.",
    );
  }

  let workDir: string | undefined;
  try {
    workDir = await mkdtemp(path.join(tmpdir(), "morph-prompt-"));
    for (const [index, file] of videos.entries()) {
      await writeFile(
        path.join(workDir, `upload-${index + 1}`),
        Buffer.from(await file.arrayBuffer()),
      );
    }
  } catch {
    if (workDir) await rm(workDir, { recursive: true, force: true }).catch(() => undefined);
    return jsonError(400, "Could not read those videos. Try again.");
  }

  const job = createTransformJob(workDir);
  const directory = workDir;
  void enqueueJob(async () => {
    let slot: Awaited<ReturnType<PromptVideoDeps["reserve"]>> | undefined;
    try {
      job.update(
        videos.length > 0 ? "Preparing the reference videos" : "Starting the video",
        8,
      );
      const rawPath = await deps.run({
        prompt,
        duration,
        videos: videos.map((_, index) => ({
          path: path.join(directory, `upload-${index + 1}`),
          label: `Video ${index + 1}`,
        })),
        workDir: directory,
        signal: job.signal,
        onProgress: (update) => job.update(update.message, update.percent),
      });
      if (job.signal.aborted || job.status !== "running") return;
      job.update("Adding the AI mark", 96);
      slot = await deps.reserve();
      await deps.watermark(rawPath, slot.partPath, job.signal);
      if (job.signal.aborted || job.status !== "running") {
        await slot.abort();
        slot = undefined;
        return;
      }
      await slot.commit();
      const videoId = slot.id;
      slot = undefined;
      job.complete(videoId);
      await notifyJob(job, true);
    } catch (error) {
      if (slot) await slot.abort().catch(() => undefined);
      if (job.status !== "running") return;
      if (!(error instanceof MorphError) || error.kind !== "aborted") {
        logFailure(error);
      }
      const message =
        error instanceof MorphError ? error.message : toClientMessage(error);
      job.fail(message);
      await notifyJob(job, false, message);
    }
  });

  return Response.json(
    { jobId: job.id },
    { status: 202, headers: { "Cache-Control": "no-store" } },
  );
}
