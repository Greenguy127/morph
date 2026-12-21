import { spawn } from "node:child_process";
import { MorphError } from "@/lib/errors";
import { withFfmpegLock } from "@/lib/ffmpeg-lock";
import {
  PROMPT_ELEMENT_MAX_SECONDS,
  PROMPT_ELEMENT_MIN_SECONDS,
  PROMPT_VIDEO_MAX_SOURCE_SECONDS,
  PROMPT_VOICE_MIN_SECONDS,
} from "@/lib/prompt-video";

export type PreparedReference = {
  clipPath: string;
  seconds: number;
  canCloneVoice: boolean;
};

type Probe = {
  duration: number;
  width: number;
  height: number;
  fps: number;
  hasAudio: boolean;
};

function run(
  command: string,
  args: string[],
  signal?: AbortSignal,
): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => {
      stdout = (stdout + chunk.toString()).slice(-8000);
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr = (stderr + chunk.toString()).slice(-2000);
    });
    const onAbort = () => child.kill("SIGKILL");
    if (signal) {
      if (signal.aborted) onAbort();
      else signal.addEventListener("abort", onAbort, { once: true });
    }
    child.on("error", (error: NodeJS.ErrnoException) => {
      signal?.removeEventListener("abort", onAbort);
      if (error.code === "ENOENT") {
        reject(
          new MorphError(
            "provider",
            "ffmpeg is not installed, so the reference video could not be prepared.",
          ),
        );
        return;
      }
      reject(error);
    });
    child.on("close", (code) => {
      signal?.removeEventListener("abort", onAbort);
      if (signal?.aborted) {
        reject(new MorphError("aborted", "The video was cancelled."));
        return;
      }
      if (code === 0) {
        resolve(stdout);
        return;
      }
      reject(
        new MorphError(
          "provider",
          "That reference video could not be read. Try a different clip.",
        ),
      );
    });
  });
}

function parseFps(raw: string | undefined): number {
  if (!raw || raw === "0/0") return 0;
  const [num, den] = raw.split("/").map(Number);
  if (!den) return Number.isFinite(num) ? num : 0;
  return num / den;
}

export async function probeReferenceVideo(
  filePath: string,
  signal?: AbortSignal,
): Promise<Probe> {
  const stdout = await run(
    "ffprobe",
    [
      "-v",
      "error",
      "-show_entries",
      "format=duration:stream=codec_type,width,height,avg_frame_rate",
      "-of",
      "json",
      filePath,
    ],
    signal,
  );
  let parsed: {
    format?: { duration?: string };
    streams?: {
      codec_type?: string;
      width?: number;
      height?: number;
      avg_frame_rate?: string;
    }[];
  };
  try {
    parsed = JSON.parse(stdout) as typeof parsed;
  } catch {
    throw new MorphError(
      "provider",
      "That reference video could not be read. Try a different clip.",
    );
  }
  const video = parsed.streams?.find((stream) => stream.codec_type === "video");
  const duration = Number(parsed.format?.duration);
  if (!video?.width || !video.height || !Number.isFinite(duration)) {
    throw new MorphError(
      "provider",
      "That file is not a video Morph can use. Try an MP4 or MOV clip.",
    );
  }
  return {
    duration,
    width: video.width,
    height: video.height,
    fps: parseFps(video.avg_frame_rate),
    hasAudio: Boolean(
      parsed.streams?.some((stream) => stream.codec_type === "audio"),
    ),
  };
}

/** Scale so both sides are at least 700px and the long side stays at most 1280px. */
export function referenceScaleFilter(width: number, height: number): string {
  const minSide = Math.min(width, height);
  const maxSide = Math.max(width, height);
  let scale = 1;
  if (minSide < 700) scale = 700 / minSide;
  if (maxSide * scale > 1280) scale = 1280 / maxSide;
  if (Math.min(width, height) * scale < 700) scale = 700 / Math.min(width, height);
  const even = (value: number) => Math.max(2, Math.round(value / 2) * 2);
  const nextW = even(width * scale);
  const nextH = even(height * scale);
  return `scale=${nextW}:${nextH}`;
}

export async function prepareReferenceVideo(options: {
  inputPath: string;
  outputPath: string;
  label: string;
  signal?: AbortSignal;
}): Promise<PreparedReference> {
  return withFfmpegLock(async () => {
    const probe = await probeReferenceVideo(options.inputPath, options.signal);
    if (probe.duration + 0.05 < PROMPT_ELEMENT_MIN_SECONDS) {
      throw new MorphError(
        "provider",
        `${options.label} needs to be at least 3 seconds long.`,
      );
    }
    if (probe.duration > PROMPT_VIDEO_MAX_SOURCE_SECONDS) {
      throw new MorphError(
        "provider",
        `${options.label} needs to be ${PROMPT_VIDEO_MAX_SOURCE_SECONDS} seconds or shorter.`,
      );
    }
    const seconds = Math.min(PROMPT_ELEMENT_MAX_SECONDS, probe.duration);
    const fps = probe.fps >= 23.9 && probe.fps <= 60.05 ? null : "30";
    const args = [
      "-y",
      "-nostdin",
      "-threads",
      "1",
      "-i",
      options.inputPath,
      "-t",
      seconds.toFixed(3),
      "-vf",
      referenceScaleFilter(probe.width, probe.height),
      "-c:v",
      "libx264",
      "-preset",
      "veryfast",
      "-crf",
      "23",
      "-pix_fmt",
      "yuv420p",
      "-movflags",
      "+faststart",
    ];
    if (fps) args.push("-r", fps);
    if (probe.hasAudio) {
      args.push("-c:a", "aac", "-ac", "1", "-ar", "44100");
    } else {
      args.push("-an");
    }
    args.push(options.outputPath);
    await run("ffmpeg", args, options.signal);
    const prepared = await probeReferenceVideo(options.outputPath, options.signal);
    return {
      clipPath: options.outputPath,
      seconds: prepared.duration,
      canCloneVoice:
        prepared.hasAudio && prepared.duration + 0.05 >= PROMPT_VOICE_MIN_SECONDS,
    };
  });
}
