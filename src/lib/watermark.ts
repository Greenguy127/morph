import { spawn } from "node:child_process";
import { access } from "node:fs/promises";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { MorphError } from "@/lib/errors";
import { withFfmpegLock } from "@/lib/ffmpeg-lock";

const FONT_CANDIDATES = [
  "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
  "/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf",
  "/usr/share/fonts/truetype/freefont/FreeSansBold.ttf",
  "/System/Library/Fonts/Supplemental/Arial Bold.ttf",
  "/Library/Fonts/Arial Bold.ttf",
  "/System/Library/Fonts/Supplemental/Arial.ttf",
  "C:\\Windows\\Fonts\\arialbd.ttf",
  "C:\\Windows\\Fonts\\arial.ttf",
];

const FFMPEG_ENCODE_THREADS = process.env.MORPH_FFMPEG_THREADS?.match(/^[1-4]$/)
  ? process.env.MORPH_FFMPEG_THREADS
  : "1";

function escapeFilterValue(value: string) {
  return value.replace(/\\/g, "\\\\").replace(/:/g, "\\:").replace(/'/g, "\\'");
}

async function findFont() {
  for (const candidate of FONT_CANDIDATES) {
    try {
      await access(candidate);
      return candidate;
    } catch {
      /* try the next face */
    }
  }
  throw new MorphError(
    "watermark",
    "A bold font was not found, so the AI mark could not be added.",
  );
}

function runProcess(
  command: string,
  args: string[],
  signal?: AbortSignal,
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    const take = (current: string, chunk: Buffer) =>
      (current + chunk.toString()).slice(-4000);

    child.stdout.on("data", (chunk: Buffer) => {
      stdout = take(stdout, chunk);
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr = take(stderr, chunk);
    });

    const onAbort = () => child.kill("SIGKILL");
    if (signal) {
      if (signal.aborted) {
        onAbort();
      } else {
        signal.addEventListener("abort", onAbort, { once: true });
      }
    }

    child.on("error", (error: NodeJS.ErrnoException) => {
      signal?.removeEventListener("abort", onAbort);
      if (error.code === "ENOENT") {
        reject(
          new MorphError(
            "watermark",
            "ffmpeg is not installed, so the AI mark could not be added.",
          ),
        );
        return;
      }
      reject(error);
    });

    child.on("close", (code) => {
      signal?.removeEventListener("abort", onAbort);
      if (signal?.aborted) {
        reject(new MorphError("aborted", "The transformation was cancelled."));
        return;
      }
      if (code === 0) {
        resolve({ stdout, stderr });
        return;
      }
      reject(
        new MorphError(
          "watermark",
          "The AI mark could not be added to the video.",
        ),
      );
    });
  });
}

async function probeHeight(filePath: string, signal?: AbortSignal) {
  const { stdout } = await runProcess(
    "ffprobe",
    [
      "-v",
      "error",
      "-select_streams",
      "v:0",
      "-show_entries",
      "stream=height",
      "-of",
      "csv=p=0",
      filePath,
    ],
    signal,
  );
  const height = Number.parseInt(stdout.trim(), 10);
  if (!Number.isFinite(height) || height < 16) {
    throw new MorphError(
      "watermark",
      "The AI mark could not be added to the video.",
    );
  }
  return height;
}

/**
 * Burns a small "AI" label into the top-right corner of every frame, reading
 * `inputPath` and writing `outputPath` (file to file, so the clip is never held
 * in Node's memory). ffmpeg is kept deliberately small: one decode thread, one
 * filter thread, one x264 thread, no B-frames and a short lookahead, so its peak
 * memory stays low enough for a 512 MB container. Only one ffmpeg runs at a
 * time; extra jobs wait their turn.
 */
export function burnAiWatermarkFile(
  inputPath: string,
  outputPath: string,
  signal?: AbortSignal,
): Promise<void> {
  return withFfmpegLock(() => encodeWithWatermark(inputPath, outputPath, signal));
}

async function aiMarkFilter(filePath: string, signal?: AbortSignal) {
  const height = await probeHeight(filePath, signal);
  const font = escapeFilterValue(await findFont());
  const fontSize = Math.max(22, Math.round(height / 18));
  const margin = Math.max(12, Math.round(height / 24));
  const pad = Math.max(6, Math.round(fontSize / 4));
  return [
    `drawtext=fontfile=${font}`,
    "text='AI'",
    "fontcolor=white",
    `fontsize=${fontSize}`,
    "box=1",
    "boxcolor=black@0.55",
    `boxborderw=${pad}`,
    `x=w-tw-${margin}`,
    `y=${margin}`,
  ].join(":");
}

/**
 * Burns the same AI mark onto one still. Used for keyframes that finished
 * before a later step failed. One ffmpeg, file to file.
 */
export function burnAiWatermarkImage(
  inputPath: string,
  outputPath: string,
  signal?: AbortSignal,
): Promise<void> {
  return withFfmpegLock(() => encodeImageWatermark(inputPath, outputPath, signal));
}

async function encodeImageWatermark(
  inputPath: string,
  outputPath: string,
  signal?: AbortSignal,
): Promise<void> {
  try {
    const filter = await aiMarkFilter(inputPath, signal);
    await runProcess(
      "ffmpeg",
      [
        "-y",
        "-nostdin",
        "-threads",
        "1",
        "-i",
        inputPath,
        "-filter_threads",
        "1",
        "-vf",
        filter,
        "-frames:v",
        "1",
        "-q:v",
        "3",
        outputPath,
      ],
      signal,
    );
  } catch (error) {
    await rm(outputPath, { force: true });
    if (error instanceof MorphError) throw error;
    throw new MorphError(
      "watermark",
      "The AI mark could not be added to the picture.",
    );
  }
}

async function encodeWithWatermark(
  inputPath: string,
  outputPath: string,
  signal?: AbortSignal,
): Promise<void> {
  try {
    const filter = await aiMarkFilter(inputPath, signal);

    await runProcess(
      "ffmpeg",
      [
        "-y",
        "-nostdin",
        "-threads",
        "1",
        "-i",
        inputPath,
        "-filter_threads",
        "1",
        "-vf",
        filter,
        "-map",
        "0:v:0",
        "-map",
        "0:a?",
        "-c:v",
        "libx264",
        "-threads",
        FFMPEG_ENCODE_THREADS,
        "-preset",
        "veryfast",
        "-crf",
        "18",
        "-x264-params",
        "bframes=0:rc-lookahead=5:sync-lookahead=0",
        "-pix_fmt",
        "yuv420p",
        "-c:a",
        "copy",
        "-movflags",
        "+faststart",
        "-f",
        "mp4",
        outputPath,
      ],
      signal,
    );
  } catch (error) {
    await rm(outputPath, { force: true });
    if (error instanceof MorphError) throw error;
    throw new MorphError(
      "watermark",
      "The AI mark could not be added to the video.",
    );
  }
}

/** Buffer convenience wrapper around {@link burnAiWatermarkFile} (tests, tools). */
export async function burnAiWatermark(
  input: Buffer,
  signal?: AbortSignal,
): Promise<Buffer> {
  const directory = await mkdtemp(path.join(tmpdir(), "morph-wm-"));
  const inputPath = path.join(directory, "in.mp4");
  const outputPath = path.join(directory, "out.mp4");
  try {
    await writeFile(inputPath, input);
    await burnAiWatermarkFile(inputPath, outputPath, signal);
    return await readFile(outputPath);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
