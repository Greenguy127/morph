export const SHARE_TOO_LARGE_MESSAGE =
  "That file is too large to share. It was downloaded instead.";

/** Local time, like morph-2026-12-15-1912.mp4 */
export function morphFileName(extension: "mp4" | "jpg", now = new Date()): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  const day = [now.getFullYear(), pad(now.getMonth() + 1), pad(now.getDate())].join("-");
  const clock = `${pad(now.getHours())}${pad(now.getMinutes())}`;
  return `morph-${day}-${clock}.${extension}`;
}

export function fileForShare(blob: Blob, filename: string): File {
  const type = filename.endsWith(".mp4") ? "video/mp4" : "image/jpeg";
  return new File([blob], filename, { type: blob.type || type });
}

export type ShareResult = "shared" | "downloaded" | "cancelled" | "too-large";

/**
 * Opens the phone share sheet with the file when the browser allows it.
 * Otherwise, or if sharing fails, the file is downloaded. Cancelling the
 * sheet does not also download.
 */
export async function shareOrDownload(options: {
  blob: Blob;
  filename: string;
  canShare?: (data: { files: File[] }) => boolean;
  share?: (data: { files: File[] }) => Promise<void>;
  download?: (blob: Blob, filename: string) => void;
}): Promise<ShareResult> {
  const file = fileForShare(options.blob, options.filename);
  const data = { files: [file] };
  const download = options.download ?? (() => undefined);
  let allowed = false;
  try {
    allowed = Boolean(options.share) && Boolean(options.canShare?.(data));
  } catch {
    allowed = false;
  }
  if (!allowed) {
    download(options.blob, options.filename);
    return "downloaded";
  }
  try {
    await options.share!(data);
    return "shared";
  } catch (error) {
    if (isShareCancel(error)) return "cancelled";
    download(options.blob, options.filename);
    return "too-large";
  }
}

export const APP_SHARE_TITLE = "Morph";
export const APP_SHARE_TEXT = "Open Morph";
export const LINK_COPIED_MESSAGE = "Link copied";

/** The public site only. Path, query, and hash are dropped, so a passcode cannot ride along. */
export function appShareData(origin: string): {
  title: typeof APP_SHARE_TITLE;
  text: typeof APP_SHARE_TEXT;
  url: string;
} {
  const url = new URL(origin).origin;
  return { title: APP_SHARE_TITLE, text: APP_SHARE_TEXT, url };
}

export async function shareApp(options: {
  origin: string;
  share?: (data: {
    title: string;
    text: string;
    url: string;
  }) => Promise<void>;
  copy?: (url: string) => Promise<void>;
}): Promise<"shared" | "copied" | "cancelled"> {
  const data = appShareData(options.origin);
  if (options.share) {
    try {
      await options.share(data);
      return "shared";
    } catch (error) {
      if (isShareCancel(error)) return "cancelled";
    }
  }
  await options.copy?.(data.url);
  return "copied";
}

function isShareCancel(error: unknown): boolean {
  return (
    (typeof DOMException !== "undefined" &&
      error instanceof DOMException &&
      error.name === "AbortError") ||
    (error instanceof Error && error.name === "AbortError")
  );
}
