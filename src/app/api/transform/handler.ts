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
  download: (url: string) => Promise<Buffer>;
  watermark: (video: Buffer, signal?: AbortSignal) => Promise<Buffer>;
  save: (video: Buffer) => Promise<string>;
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

  let startBuffer: Buffer;
  let endBuffer: Buffer;
  try {
    startBuffer = await deps.prepare(
      Buffer.from(await (image1 as File).arrayBuffer()),
    );
    endBuffer = await deps.prepare(
      Buffer.from(await (image2 as File).arrayBuffer()),
    );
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
          start: new File([new Uint8Array(startBuffer)], "start.jpg", {
            type: "image/jpeg",
          }),
          end: new File([new Uint8Array(endBuffer)], "end.jpg", {
            type: "image/jpeg",
          }),
          signal: request.signal,
          onProgress: (update) => send({ type: "progress", ...update }),
        });

        if (request.signal.aborted) return;

        send({ type: "progress", message: "Adding the AI mark", percent: 90 });
        const raw = await deps.download(providerUrl);
        const marked = await deps.watermark(raw, request.signal);
        if (request.signal.aborted) return;
        const id = await deps.save(marked);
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
