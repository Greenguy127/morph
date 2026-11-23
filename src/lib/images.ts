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
