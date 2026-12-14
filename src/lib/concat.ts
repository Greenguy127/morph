import { spawn } from "node:child_process";
import { rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { MorphError } from "@/lib/errors";
import { withFfmpegLock } from "@/lib/ffmpeg-lock";

const ENCODE_THREADS = process.env.MORPH_FFMPEG_THREADS?.match(/^[1-4]$/)
  ? process.env.MORPH_FFMPEG_THREADS
  : "1";

/**
 * Joins keyframe clips into one silent video.
 *
 * Each clip is forced to the same size and frame rate, then its outgoing
 * boundary frame is replaced with the exact shared still (photo or generated
 * keyframe). Clips after the first drop their opening frame, which is the
 * same still the previous clip now ends on, so the join shows that frame
 * once and does not flash a second copy. The first frame of the whole video
 * is photo 1 and the last frame is photo 2.
 *
 * Encodes run one at a time with the same low-memory x264 settings as the
 * watermark, then the pieces are copied together (no second full decode).
 */
export function joinKeyframeClips(options: {
  clips: string[];
  boundaries: string[];
  outputPath: string;
  signal?: AbortSignal;
}): Promise<void> {
  return withFfmpegLock(() => joinUnlocked(options));
}

type Probe = {
  width: number;
  height: number;
  frames: number;
  fps: string;
};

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
      if (signal.aborted) onAbort();
      else signal.addEventListener("abort", onAbort, { once: true });
    }
    child.on("error", (error: NodeJS.ErrnoException) => {
      signal?.removeEventListener("abort", onAbort);
      if (error.code === "ENOENT") {
        reject(
          new MorphError(
            "result",
            "ffmpeg is not installed, so the clips could not be joined.",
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
      reject(new Error(stderr.slice(-500) || `${command} exited ${code}`));
    });
  });
}

function even(value: number) {
  const next = value - (value % 2);
  return next >= 2 ? next : 2;
}

async function probe(filePath: string, signal?: AbortSignal): Promise<Probe> {
  const read = async (countFrames: boolean) => {
    const { stdout } = await runProcess(
      "ffprobe",
      [
        "-v",
        "error",
        ...(countFrames ? ["-count_frames"] : []),
        "-select_streams",
        "v:0",
        "-show_entries",
        countFrames
          ? "stream=width,height,avg_frame_rate,nb_read_frames"
          : "stream=width,height,avg_frame_rate,nb_frames",
        "-of",
        "json",
        filePath,
      ],
      signal,
    );
    const parsed = JSON.parse(stdout) as {
      streams?: {
        width?: number;
        height?: number;
        avg_frame_rate?: string;
        nb_frames?: string;
        nb_read_frames?: string;
      }[];
    };
    return parsed.streams?.[0];
  };

  let stream = await read(false);
  let frames = Number(stream?.nb_frames);
  if (!Number.isFinite(frames) || frames < 1) {
    stream = await read(true);
    frames = Number(stream?.nb_read_frames);
  }
  const width = stream?.width ?? 0;
  const height = stream?.height ?? 0;
  const fps = stream?.avg_frame_rate ?? "";
  const [num, den] = fps.split("/").map(Number);
  if (
    !Number.isFinite(frames) ||
    frames < 1 ||
    width < 2 ||
    height < 2 ||
    !num || !den
  ) {
    throw new MorphError("result", "The clips could not be joined. Try again.");
  }
  return { width: even(width), height: even(height), frames, fps: `${num}/${den}` };
}

function encodeArgs(filter: string, outputPath: string, fps: string): string[] {
  return [
    "-filter_threads",
    "1",
    "-filter_complex",
    filter,
    "-map",
    "[out]",
    "-an",
    "-c:v",
    "libx264",
    "-threads",
    ENCODE_THREADS,
    "-preset",
    "veryfast",
    "-crf",
    "18",
    "-x264-params",
    "bframes=0:rc-lookahead=5:sync-lookahead=0",
    "-pix_fmt",
    "yuv420p",
    "-r",
    fps,
    "-video_track_timescale",
    "90000",
    "-movflags",
    "+faststart",
    outputPath,
  ];
}

async function joinUnlocked(options: {
  clips: string[];
  boundaries: string[];
  outputPath: string;
  signal?: AbortSignal;
}): Promise<void> {
  const { clips, boundaries, outputPath, signal } = options;
  if (clips.length < 2 || boundaries.length !== clips.length + 1) {
    throw new MorphError("result", "The clips could not be joined. Try again.");
  }

  const temps: string[] = [];
  const directory = path.dirname(outputPath);
  try {
    const first = await probe(clips[0], signal);
    const segments: string[] = [];

    for (let index = 0; index < clips.length; index += 1) {
      if (signal?.aborted) {
        throw new MorphError("aborted", "The transformation was cancelled.");
      }
      const normal = path.join(directory, `.norm-${index}.mp4`);
      temps.push(normal);
      const normalize = `[0:v]scale=${first.width}:${first.height}:flags=bilinear,setsar=1,fps=${first.fps},format=yuv420p[out]`;
      try {
        await runProcess(
          "ffmpeg",
          [
            "-y",
            "-nostdin",
            "-threads",
            "1",
            "-i",
            clips[index],
            ...encodeArgs(normalize, normal, first.fps),
          ],
          signal,
        );
      } catch (error) {
        if (error instanceof MorphError) throw error;
        throw new MorphError("result", "The clips could not be joined. Try again.");
      }

      const info = await probe(normal, signal);
      if (info.frames < 2 && index > 0) {
        throw new MorphError("result", "The clips could not be joined. Try again.");
      }
      const lastIndex = info.frames - 1;
      const segment = path.join(directory, `.seg-${index}.mp4`);
      temps.push(segment);
      const inputs = ["-y", "-nostdin", "-threads", "1", "-i", normal];
      let filter: string;
      if (index === 0) {
        inputs.push(
          "-threads",
          "1",
          "-i",
          boundaries[0],
          "-threads",
          "1",
          "-i",
          boundaries[1],
        );
        filter = [
          `[0:v]scale=${first.width}:${first.height}:flags=bilinear,setsar=1,format=yuv420p[base]`,
          `[1:v]scale=${first.width}:${first.height}:flags=bilinear,format=yuv420p[first]`,
          `[2:v]scale=${first.width}:${first.height}:flags=bilinear,format=yuv420p[last]`,
          `[base][first]overlay=enable='eq(n,0)'[withfirst]`,
          `[withfirst][last]overlay=enable='eq(n,${lastIndex})'[out]`,
        ].join(";");
      } else {
        inputs.push("-threads", "1", "-i", boundaries[index + 1]);
        filter = [
          `[0:v]scale=${first.width}:${first.height}:flags=bilinear,setsar=1,format=yuv420p[base]`,
          `[1:v]scale=${first.width}:${first.height}:flags=bilinear,format=yuv420p[last]`,
          `[base][last]overlay=enable='eq(n,${lastIndex})'[shown]`,
          `[shown]select=gte(n\\,1),setpts=PTS-STARTPTS[out]`,
        ].join(";");
      }
      try {
        await runProcess(
          "ffmpeg",
          [...inputs, ...encodeArgs(filter, segment, first.fps)],
          signal,
        );
      } catch (error) {
        if (error instanceof MorphError) throw error;
        throw new MorphError("result", "The clips could not be joined. Try again.");
      }
      segments.push(segment);
      await rm(normal, { force: true });
    }

    const listPath = path.join(directory, ".concat.txt");
    temps.push(listPath);
    const list = segments
      .map((file) => `file '${file.replace(/'/g, "'\\''")}'`)
      .join("\n");
    await writeFile(listPath, list);
    try {
      await runProcess(
        "ffmpeg",
        [
          "-y",
          "-nostdin",
          "-threads",
          "1",
          "-f",
          "concat",
          "-safe",
          "0",
          "-i",
          listPath,
          "-c",
          "copy",
          "-movflags",
          "+faststart",
          outputPath,
        ],
        signal,
      );
    } catch (error) {
      if (error instanceof MorphError) throw error;
      throw new MorphError("result", "The clips could not be joined. Try again.");
    }
  } finally {
    await Promise.all(temps.map((file) => rm(file, { force: true })));
  }
}
