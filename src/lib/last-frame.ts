import type { PartialAsset } from "@/lib/partials";

/**
 * The furthest still a partial run can offer.
 * A finished clip is further along than a keyframe, so its last frame wins.
 * The joined "Download what finished" file is the same point, not a later one.
 */
export function lastFinishedStill(assets: PartialAsset[]): PartialAsset | null {
  let clip: PartialAsset | null = null;
  let clipIndex = -1;
  let frame: PartialAsset | null = null;
  let frameIndex = -1;
  for (const asset of assets) {
    const clipMatch = /^Clip (\d+) of \d+$/.exec(asset.label);
    if (asset.kind === "video" && clipMatch) {
      const index = Number(clipMatch[1]);
      if (index > clipIndex) {
        clipIndex = index;
        clip = asset;
      }
    }
    const frameMatch = /^Keyframe (\d+) of \d+$/.exec(asset.label);
    if (asset.kind === "image" && frameMatch) {
      const index = Number(frameMatch[1]);
      if (index > frameIndex) {
        frameIndex = index;
        frame = asset;
      }
    }
  }
  return clip ?? frame;
}

/**
 * A moment just before the end. Seeking to the exact duration paints a blank
 * frame on mobile Safari.
 */
export function seekTimeForLastFrame(durationSeconds: number): number {
  if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) return 0;
  const epsilon = Math.min(0.05, durationSeconds / 2);
  return Math.max(0, durationSeconds - epsilon);
}

function once(target: HTMLVideoElement, event: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const onError = () => {
      cleanup();
      reject(new Error("frame"));
    };
    const onEvent = () => {
      cleanup();
      resolve();
    };
    const cleanup = () => {
      target.removeEventListener(event, onEvent);
      target.removeEventListener("error", onError);
    };
    target.addEventListener(event, onEvent, { once: true });
    target.addEventListener("error", onError, { once: true });
  });
}

/**
 * Draws the last frame of an already-watermarked video into a JPEG blob.
 * The element is attached to the document so mobile Safari will decode it.
 */
export async function captureVideoLastFrame(url: string): Promise<Blob> {
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  video.setAttribute("playsinline", "");
  video.preload = "auto";
  video.crossOrigin = "anonymous";
  video.style.position = "fixed";
  video.style.left = "0";
  video.style.top = "0";
  video.style.width = "1px";
  video.style.height = "1px";
  video.style.opacity = "0";
  video.style.pointerEvents = "none";
  const ready = once(video, "loadeddata");
  video.src = url;
  document.body.appendChild(video);
  try {
    await ready;
    const time = seekTimeForLastFrame(video.duration);
    if (Math.abs(video.currentTime - time) > 0.001) {
      const seeked = once(video, "seeked");
      video.currentTime = time;
      await seeked;
    }
    await new Promise<void>((resolve) => {
      const withFrame = video as HTMLVideoElement & {
        requestVideoFrameCallback?: (callback: () => void) => number;
      };
      if (withFrame.requestVideoFrameCallback) {
        withFrame.requestVideoFrameCallback(() => resolve());
        return;
      }
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
    });
    const width = video.videoWidth;
    const height = video.videoHeight;
    if (width < 2 || height < 2) throw new Error("frame");
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("frame");
    context.drawImage(video, 0, 0, width, height);
    const blob = await new Promise<Blob | null>((resolve) => {
      canvas.toBlob((value) => resolve(value), "image/jpeg", 0.92);
    });
    if (!blob) throw new Error("frame");
    return blob;
  } finally {
    video.pause();
    video.removeAttribute("src");
    video.load();
    video.remove();
  }
}

export function saveBlob(blob: Blob, filename: string) {
  const objectUrl = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = objectUrl;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(objectUrl);
}
