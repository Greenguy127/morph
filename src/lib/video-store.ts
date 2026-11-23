import { createReadStream } from "node:fs";
import { mkdir, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { randomUUID } from "node:crypto";

const DIRECTORY = path.join(tmpdir(), "morph-videos");
const MAX_AGE_MS = 6 * 60 * 60 * 1000;
const ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function videoFilePath(id: string) {
  if (!ID_PATTERN.test(id)) return null;
  const filePath = path.resolve(DIRECTORY, `${id}.mp4`);
  if (path.dirname(filePath) !== path.resolve(DIRECTORY)) return null;
  return filePath;
}

async function prune() {
  let names: string[] = [];
  try {
    names = await readdir(DIRECTORY);
  } catch {
    return;
  }
  const cutoff = Date.now() - MAX_AGE_MS;
  await Promise.all(
    names.map(async (name) => {
      const filePath = path.join(DIRECTORY, name);
      try {
        const info = await stat(filePath);
        if (info.mtimeMs < cutoff) await rm(filePath, { force: true });
      } catch {
        /* already gone */
      }
    }),
  );
}

export async function saveVideo(bytes: Buffer) {
  await mkdir(DIRECTORY, { recursive: true });
  const id = randomUUID();
  await writeFile(path.join(DIRECTORY, `${id}.mp4`), bytes);
  await prune();
  return id;
}

export type VideoSlot = {
  id: string;
  /** Write the finished video here; it is not served until {@link commit}. */
  partPath: string;
  commit: () => Promise<void>;
  abort: () => Promise<void>;
};

/**
 * Reserves a place on disk for a new video so it can be written file to file
 * without ever holding the whole clip in memory.
 */
export async function reserveVideo(): Promise<VideoSlot> {
  await mkdir(DIRECTORY, { recursive: true });
  const id = randomUUID();
  const finalPath = path.join(DIRECTORY, `${id}.mp4`);
  const partPath = path.join(DIRECTORY, `${id}.part`);
  return {
    id,
    partPath,
    async commit() {
      await rename(partPath, finalPath);
      await prune();
    },
    async abort() {
      await rm(partPath, { force: true });
    },
  };
}

function webStream(filePath: string, start?: number, end?: number) {
  return Readable.toWeb(
    createReadStream(filePath, { start, end }),
  ) as ReadableStream;
}

export async function videoResponse(id: string, request: Request) {
  const url = new URL(request.url);
  const download = url.searchParams.get("download") === "1";
  const filePath = videoFilePath(id);
  if (!filePath) {
    return Response.json(
      { error: "That video is no longer available. Transform again." },
      { status: 404 },
    );
  }

  let info;
  try {
    info = await stat(filePath);
  } catch {
    return Response.json(
      { error: "That video is no longer available. Transform again." },
      { status: 404 },
    );
  }

  const disposition = `${download ? "attachment" : "inline"}; filename="morph.mp4"`;
  const sharedHeaders = {
    "Content-Type": "video/mp4",
    "Accept-Ranges": "bytes",
    "Cache-Control": "private, max-age=3600",
    "Content-Disposition": disposition,
  };

  const range = download ? null : request.headers.get("range");
  if (range) {
    const match = /^bytes=(\d+)-(\d*)$/.exec(range);
    if (!match) {
      return new Response(null, {
        status: 416,
        headers: { "Content-Range": `bytes */${info.size}` },
      });
    }
    const start = Number(match[1]);
    const end = match[2] ? Number(match[2]) : info.size - 1;
    if (
      !Number.isFinite(start) ||
      !Number.isFinite(end) ||
      start < 0 ||
      end >= info.size ||
      start > end
    ) {
      return new Response(null, {
        status: 416,
        headers: { "Content-Range": `bytes */${info.size}` },
      });
    }
    return new Response(webStream(filePath, start, end), {
      status: 206,
      headers: {
        ...sharedHeaders,
        "Content-Length": String(end - start + 1),
        "Content-Range": `bytes ${start}-${end}/${info.size}`,
      },
    });
  }

  return new Response(webStream(filePath), {
    status: 200,
    headers: {
      ...sharedHeaders,
      "Content-Length": String(info.size),
    },
  });
}
