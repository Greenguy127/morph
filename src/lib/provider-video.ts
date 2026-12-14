import { createWriteStream } from "node:fs";
import { rm } from "node:fs/promises";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { MorphError } from "@/lib/errors";

const MAX_BYTES = 100 * 1024 * 1024;
const MAX_REDIRECTS = 3;

const EXACT_HOSTS = new Set([
  "fal.media",
  "fal.ai",
  "storage.googleapis.com",
]);

const HOST_SUFFIXES = [".fal.media", ".fal.ai", ".fal.run"];

export function assertAllowedVideoUrl(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new MorphError(
      "result",
      "The video link from the provider was not valid.",
    );
  }

  const host = url.hostname.toLowerCase();
  const allowed =
    url.protocol === "https:" &&
    !url.username &&
    !url.password &&
    (EXACT_HOSTS.has(host) || HOST_SUFFIXES.some((suffix) => host.endsWith(suffix)));

  if (!allowed) {
    throw new MorphError(
      "result",
      "The video link from the provider was not valid.",
    );
  }

  return url;
}

const IMAGE_MAX_BYTES = 20 * 1024 * 1024;

/**
 * Streams a provider file straight to `destPath` (never holding it in memory)
 * and returns the number of bytes written.
 */
async function downloadAllowed(
  rawUrl: string,
  destPath: string,
  fetchImpl: typeof fetch,
  maxBytes: number,
  noun: "video" | "image",
): Promise<number> {
  const failed = `The ${noun} finished, but it could not be downloaded. Try again.`;
  const tooLargeMessage = `The ${noun} finished, but it was too large to save.`;
  let current = rawUrl;

  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    const url = assertAllowedVideoUrl(current);
    const response = await fetchImpl(url, { redirect: "manual" });

    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel().catch(() => undefined);
      const location = response.headers.get("location");
      if (!location) throw new MorphError("result", failed);
      current = new URL(location, url).toString();
      continue;
    }

    if (!response.ok || !response.body) {
      await response.body?.cancel().catch(() => undefined);
      throw new MorphError("result", failed);
    }

    const lengthHeader = response.headers.get("content-length");
    if (lengthHeader && Number(lengthHeader) > maxBytes) {
      await response.body.cancel().catch(() => undefined);
      throw new MorphError("result", tooLargeMessage);
    }

    let written = 0;
    let tooLarge = false;
    const counter = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        written += chunk.length;
        if (written > maxBytes) {
          tooLarge = true;
          callback(new Error("too large"));
          return;
        }
        callback(null, chunk);
      },
    });

    try {
      await pipeline(
        Readable.fromWeb(response.body as import("node:stream/web").ReadableStream),
        counter,
        createWriteStream(destPath),
      );
    } catch {
      await rm(destPath, { force: true });
      throw new MorphError("result", tooLarge ? tooLargeMessage : failed);
    }

    if (written === 0) {
      await rm(destPath, { force: true });
      throw new MorphError("result", failed);
    }
    return written;
  }

  throw new MorphError("result", failed);
}

/**
 * Streams the provider video straight to `destPath` (never holding the clip in
 * memory) and returns the number of bytes written.
 */
export function downloadProviderVideo(
  rawUrl: string,
  destPath: string,
  fetchImpl: typeof fetch = fetch,
): Promise<number> {
  return downloadAllowed(rawUrl, destPath, fetchImpl, MAX_BYTES, "video");
}

/** Same host rules as the video download, with a smaller cap for stills. */
export function downloadProviderFile(
  rawUrl: string,
  destPath: string,
  fetchImpl: typeof fetch = fetch,
): Promise<number> {
  return downloadAllowed(rawUrl, destPath, fetchImpl, IMAGE_MAX_BYTES, "image");
}
