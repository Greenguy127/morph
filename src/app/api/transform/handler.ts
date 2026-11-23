import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { ImagePrepareError, logFailure, toClientMessage } from "@/lib/errors";
import type { ProgressUpdate } from "@/lib/morph";

const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;

export type TransformDeps = {
  hasKey: () => boolean;
  prepare: (input: Buffer) => Promise<Buffer>;
  run: (args: {
    start: Blob;
    end: Blob;
    onProgress: (update: ProgressUpdate) => void;
    signal: AbortSignal;
  }) => Promise<string>;
  /** Streams the provider video to `destPath`. */
  download: (url: string, destPath: string) => Promise<unknown>;
  /** Reads `inputPath`, burns the AI mark, writes `outputPath`. */
  watermark: (
    inputPath: string,
    outputPath: string,
    signal?: AbortSignal,
  ) => Promise<void>;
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

async function frameFile(
  file: File,
  name: string,
  prepare: TransformDeps["prepare"],
) {
  const frame = await prepare(Buffer.from(await file.arrayBuffer()));
  return new File([new Uint8Array(frame)], name, { type: "image/jpeg" });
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

  const image1 = form.get("image1");
  const image2 = form.get("image2");
  const problem = checkFile(image1, "1") ?? checkFile(image2, "2");
  if (problem) return jsonError(400, problem);
  if (!deps.hasKey()) {
    return jsonError(
      503,
      "The server is missing FAL_KEY. Add it to the environment and restart.",
    );
  }

  let startFrame: File;
  let endFrame: File;
  try {
    startFrame = await frameFile(image1 as File, "start.jpg", deps.prepare);
    endFrame = await frameFile(image2 as File, "end.jpg", deps.prepare);
  } catch (error) {
    if (error instanceof ImagePrepareError) return jsonError(400, error.message);
    logFailure(error);
    return jsonError(400, "Those photos could not be read. Try a JPEG or PNG.");
  }

  const encoder = new TextEncoder();
  let closed = false;
  const stream = new ReadableStream({
    async start(controller) {
      const send = (payload: unknown) => {
        if (closed) return;
        controller.enqueue(
          encoder.encode(`data: ${JSON.stringify(payload)}\n\n`),
        );
      };
      let workDir: string | undefined;
      let slot: Awaited<ReturnType<TransformDeps["reserve"]>> | undefined;
      const ping = setInterval(() => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(": ping\n\n"));
        } catch {
          /* The client hung up. */
        }
      }, 15000);

      try {
        send({
          type: "progress",
          message: "Uploading both photos",
          percent: 12,
        });
        const providerUrl = await deps.run({
          start: startFrame,
          end: endFrame,
          signal: request.signal,
          onProgress: (update) => send({ type: "progress", ...update }),
        });

        if (request.signal.aborted) return;

        send({ type: "progress", message: "Adding the AI mark", percent: 90 });
        workDir = await mkdtemp(path.join(tmpdir(), "morph-job-"));
        const rawPath = path.join(workDir, "provider.mp4");
        await deps.download(providerUrl, rawPath);
        slot = await deps.reserve();
        await deps.watermark(rawPath, slot.partPath, request.signal);
        await rm(rawPath, { force: true });
        if (request.signal.aborted) {
          await slot.abort();
          return;
        }
        await slot.commit();
        const id = slot.id;
        slot = undefined;
        send({
          type: "complete",
          videoUrl: `/api/videos/${id}`,
          downloadUrl: `/api/videos/${id}?download=1`,
        });
      } catch (error) {
        if (request.signal.aborted) return;
        logFailure(error);
        send({ type: "error", message: toClientMessage(error) });
      } finally {
        if (slot) await slot.abort().catch(() => undefined);
        if (workDir) {
          await rm(workDir, { recursive: true, force: true }).catch(
            () => undefined,
          );
        }
        clearInterval(ping);
        closed = true;
        try {
          controller.close();
        } catch {
          /* already closed */
        }
      }
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      "X-Accel-Buffering": "no",
    },
  });
}
