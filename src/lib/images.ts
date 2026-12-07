import sharp from "sharp";
import { ImagePrepareError } from "@/lib/errors";

// Keep libvips small: one worker thread and no operation cache.
sharp.concurrency(1);
sharp.cache(false);

const MIN_EDGE = 300;
const MAX_EDGE = 1920;
const MIN_ASPECT = 0.4;
const MAX_ASPECT = 2.5;

/**
 * Kling 4 accepts frames from 300px, aspect ratio 0.40–2.50, up to 30MB.
 * Phone photos are resized and, only when the aspect is outside that range,
 * padded so the subject is not cropped.
 */
export async function prepareFrame(input: Buffer): Promise<Buffer> {
  try {
    const oriented = sharp(input, { failOn: "none", animated: false }).rotate();
    const meta = await oriented.metadata();
    if (!meta.width || !meta.height) {
      throw new ImagePrepareError(
        "That photo could not be read. Try a JPEG or PNG.",
      );
    }

    let width = meta.width;
    let height = meta.height;
    const scaleUp = Math.max(1, MIN_EDGE / Math.min(width, height));
    width = Math.round(width * scaleUp);
    height = Math.round(height * scaleUp);

    const scaleDown = Math.min(1, MAX_EDGE / Math.max(width, height));
    width = Math.max(1, Math.round(width * scaleDown));
    height = Math.max(1, Math.round(height * scaleDown));

    if (Math.min(width, height) < MIN_EDGE) {
      const scale = MIN_EDGE / Math.min(width, height);
      width = Math.round(width * scale);
      height = Math.round(height * scale);
    }

    let padLeft = 0;
    let padRight = 0;
    let padTop = 0;
    let padBottom = 0;
    const aspect = width / height;
    if (aspect < MIN_ASPECT) {
      const targetWidth = Math.ceil(height * MIN_ASPECT);
      const extra = targetWidth - width;
      padLeft = Math.floor(extra / 2);
      padRight = extra - padLeft;
    } else if (aspect > MAX_ASPECT) {
      const targetHeight = Math.ceil(width / MAX_ASPECT);
      const extra = targetHeight - height;
      padTop = Math.floor(extra / 2);
      padBottom = extra - padTop;
    }

    let pipeline = sharp(input, { failOn: "none", animated: false })
      .rotate()
      .resize(width, height, { fit: "fill" });

    if (padLeft || padRight || padTop || padBottom) {
      pipeline = pipeline.extend({
        top: padTop,
        bottom: padBottom,
        left: padLeft,
        right: padRight,
        background: { r: 0, g: 0, b: 0 },
      });
    }

    return await pipeline.jpeg({ quality: 90, mozjpeg: true }).toBuffer();
  } catch (error) {
    if (error instanceof ImagePrepareError) throw error;
    throw new ImagePrepareError(
      "That photo could not be read. Try a JPEG or PNG.",
    );
  }
}

export type OrientedImage = { data: Buffer; width: number; height: number };

/**
 * Decodes a photo once with its EXIF orientation applied, so normalized crop
 * coordinates line up with what the phone displays.
 */
export async function orientImage(input: Buffer): Promise<OrientedImage> {
  try {
    const { data, info } = await sharp(input, { failOn: "none", animated: false })
      .rotate()
      .toBuffer({ resolveWithObject: true });
    if (!info.width || !info.height) {
      throw new ImagePrepareError("That photo could not be read. Try a JPEG or PNG.");
    }
    return { data, width: info.width, height: info.height };
  } catch (error) {
    if (error instanceof ImagePrepareError) throw error;
    throw new ImagePrepareError("That photo could not be read. Try a JPEG or PNG.");
  }
}

export type PixelRect = { left: number; top: number; width: number; height: number };

/** Converts a normalized crop to whole pixels inside the image. */
export function cropToPixels(
  crop: { x: number; y: number; w: number; h: number },
  image: { width: number; height: number },
): PixelRect {
  const left = Math.max(0, Math.min(image.width - 1, Math.round(crop.x * image.width)));
  const top = Math.max(0, Math.min(image.height - 1, Math.round(crop.y * image.height)));
  const width = Math.max(1, Math.min(image.width - left, Math.round(crop.w * image.width)));
  const height = Math.max(1, Math.min(image.height - top, Math.round(crop.h * image.height)));
  return { left, top, width, height };
}

/**
 * Makes two pixel crops the same shape by trimming the wider one (relative to
 * its height) symmetrically, or the taller one if it is taller. Only pixels
 * are removed, never added, so neither crop leaves its photo.
 */
export function matchRectAspects(a: PixelRect, b: PixelRect): [PixelRect, PixelRect] {
  const aspectA = a.width / a.height;
  const aspectB = b.width / b.height;
  if (Math.abs(aspectA - aspectB) < 0.005) return [a, b];
  const target = Math.min(aspectA, aspectB);
  const fit = (rect: PixelRect): PixelRect => {
    const aspect = rect.width / rect.height;
    if (Math.abs(aspect - target) < 0.005) return rect;
    if (aspect > target) {
      const width = Math.max(1, Math.round(rect.height * target));
      return { ...rect, left: rect.left + Math.floor((rect.width - width) / 2), width };
    }
    const height = Math.max(1, Math.round(rect.width / target));
    return { ...rect, top: rect.top + Math.floor((rect.height - height) / 2), height };
  };
  return [fit(a), fit(b)];
}

/**
 * Cuts a crop out of an oriented photo and resizes it so the short side is at
 * least 300px (Kling's minimum) and the long side at most 1920px.
 */
export async function extractCrop(image: OrientedImage, rect: PixelRect): Promise<Buffer> {
  const short = Math.min(rect.width, rect.height);
  const long = Math.max(rect.width, rect.height);
  let scale = Math.max(1, MIN_EDGE / short);
  if (long * scale > MAX_EDGE) scale = MAX_EDGE / long;
  if (Math.min(rect.width, rect.height) * scale < MIN_EDGE) {
    scale = MIN_EDGE / Math.min(rect.width, rect.height);
  }
  const width = Math.max(1, Math.round(rect.width * scale));
  const height = Math.max(1, Math.round(rect.height * scale));
  try {
    return await sharp(image.data, { failOn: "none" })
      .extract(rect)
      .resize(width, height, { fit: "fill", kernel: "lanczos3" })
      .jpeg({ quality: 92, mozjpeg: true })
      .toBuffer();
  } catch {
    throw new ImagePrepareError("That crop could not be cut out. Adjust the box and try again.");
  }
}
