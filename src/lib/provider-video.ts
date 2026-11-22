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

export async function downloadProviderVideo(
  rawUrl: string,
  fetchImpl: typeof fetch = fetch,
): Promise<Buffer> {
  let current = rawUrl;

  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    const url = assertAllowedVideoUrl(current);
    const response = await fetchImpl(url, { redirect: "manual" });

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location");
      if (!location) {
        throw new MorphError(
          "result",
          "The video finished, but it could not be downloaded. Try again.",
        );
      }
      current = new URL(location, url).toString();
      continue;
    }

    if (!response.ok) {
      throw new MorphError(
        "result",
        "The video finished, but it could not be downloaded. Try again.",
      );
    }

    const lengthHeader = response.headers.get("content-length");
    if (lengthHeader && Number(lengthHeader) > MAX_BYTES) {
      throw new MorphError(
        "result",
        "The video finished, but it was too large to save.",
      );
    }

    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length === 0 || bytes.length > MAX_BYTES) {
      throw new MorphError(
        "result",
        "The video finished, but it could not be downloaded. Try again.",
      );
    }
    return bytes;
  }

  throw new MorphError(
    "result",
    "The video finished, but it could not be downloaded. Try again.",
  );
}
