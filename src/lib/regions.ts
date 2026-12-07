/**
 * Body-region crops. Shared by the phone UI (which draws the boxes) and the
 * server (which cuts them out with sharp), so both agree on the geometry.
 *
 * A crop is stored in normalized image coordinates (0..1 of the oriented
 * image's width and height). The crop's pixel aspect ratio is
 *   (w * imageWidth) / (h * imageHeight)
 * and both photos of a pair share one pixel aspect so Kling gets a matching
 * start and end frame.
 */

export const REGIONS = ["face", "torso", "hips"] as const;
export type Region = (typeof REGIONS)[number];

export const REGION_LABELS: Record<Region, string> = {
  face: "Face & Head",
  torso: "Torso & Arms",
  hips: "Hips & Legs",
};

export type NormCrop = { x: number; y: number; w: number; h: number };
export type Size = { width: number; height: number };

/** Starting vertical bands, as fractions of the image height. */
export const PRESET_BANDS: Record<Region, { top: number; bottom: number }> = {
  face: { top: 0, bottom: 0.3 },
  torso: { top: 0.24, bottom: 0.6 },
  hips: { top: 0.54, bottom: 1 },
};

/** Kling accepts frames with aspect ratio between 0.40 and 2.50. */
export const MIN_CROP_ASPECT = 0.4;
export const MAX_CROP_ASPECT = 2.5;
export const DEFAULT_CROP_ASPECT = 0.75;

export function isRegion(value: unknown): value is Region {
  return typeof value === "string" && (REGIONS as readonly string[]).includes(value);
}

export function clampAspect(aspect: number) {
  if (!Number.isFinite(aspect)) return DEFAULT_CROP_ASPECT;
  return Math.min(MAX_CROP_ASPECT, Math.max(MIN_CROP_ASPECT, aspect));
}

export function cropAspect(crop: NormCrop, image: Size) {
  return (crop.w * image.width) / (crop.h * image.height);
}

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}

/** Keeps a crop inside the image without changing its size (unless it is too big). */
export function clampCrop(crop: NormCrop): NormCrop {
  const w = clamp(crop.w, 0.02, 1);
  const h = clamp(crop.h, 0.02, 1);
  return {
    x: clamp(crop.x, 0, 1 - w),
    y: clamp(crop.y, 0, 1 - h),
    w,
    h,
  };
}

/**
 * Preset crop for a region: the band's height, centered horizontally, with
 * the requested pixel aspect. If the band is too tall for that aspect, the
 * crop shrinks vertically and stays centered in the band.
 */
export function presetCrop(region: Region, image: Size, aspect = DEFAULT_CROP_ASPECT): NormCrop {
  const band = PRESET_BANDS[region];
  const a = clampAspect(aspect);
  let hPx = (band.bottom - band.top) * image.height;
  let wPx = hPx * a;
  if (wPx > image.width) {
    wPx = image.width;
    hPx = wPx / a;
  }
  const bandCenterPx = ((band.top + band.bottom) / 2) * image.height;
  const yPx = clamp(bandCenterPx - hPx / 2, 0, image.height - hPx);
  const xPx = (image.width - wPx) / 2;
  return clampCrop({
    x: xPx / image.width,
    y: yPx / image.height,
    w: wPx / image.width,
    h: hPx / image.height,
  });
}

/**
 * Changes a crop to a new pixel aspect, keeping its center and its height
 * when possible (otherwise its width), and keeping it inside the image.
 */
export function withAspect(crop: NormCrop, image: Size, aspect: number): NormCrop {
  const a = clampAspect(aspect);
  const cx = crop.x + crop.w / 2;
  const cy = crop.y + crop.h / 2;
  let hPx = crop.h * image.height;
  let wPx = hPx * a;
  if (wPx > image.width) {
    wPx = image.width;
    hPx = wPx / a;
  }
  if (hPx > image.height) {
    hPx = image.height;
    wPx = hPx * a;
  }
  const w = wPx / image.width;
  const h = hPx / image.height;
  return clampCrop({ x: cx - w / 2, y: cy - h / 2, w, h });
}

export function moveCrop(crop: NormCrop, dx: number, dy: number): NormCrop {
  return clampCrop({ ...crop, x: crop.x + dx, y: crop.y + dy });
}

export type Corner = "nw" | "ne" | "sw" | "se";

/**
 * Resizes a crop by dragging one corner, keeping the opposite corner fixed
 * and keeping the crop's current pixel aspect ratio.
 * `px`/`py` are the pointer position in normalized image coordinates.
 */
export function resizeCrop(
  crop: NormCrop,
  corner: Corner,
  px: number,
  py: number,
  image: Size,
): NormCrop {
  const aspect = cropAspect(crop, image);
  const left = crop.x;
  const right = crop.x + crop.w;
  const top = crop.y;
  const bottom = crop.y + crop.h;

  const anchorX = corner === "nw" || corner === "sw" ? right : left;
  const anchorY = corner === "nw" || corner === "ne" ? bottom : top;
  const growsRight = corner === "ne" || corner === "se";
  const growsDown = corner === "sw" || corner === "se";

  // Pointer distance from the anchor, in pixels.
  const dxPx = Math.abs(px - anchorX) * image.width;
  const dyPx = Math.abs(py - anchorY) * image.height;
  // Use whichever axis the pointer moved further along, converted to width.
  let wPx = Math.max(dxPx, dyPx * aspect);

  // Largest width allowed before hitting an image edge.
  const maxWPx = (growsRight ? 1 - anchorX : anchorX) * image.width;
  const maxHPx = (growsDown ? 1 - anchorY : anchorY) * image.height;
  wPx = Math.min(wPx, maxWPx, maxHPx * aspect);
  const minWPx = Math.min(maxWPx, Math.max(24, 0.06 * image.width));
  wPx = Math.max(wPx, minWPx);
  const hPx = wPx / aspect;

  const w = wPx / image.width;
  const h = hPx / image.height;
  return clampCrop({
    x: growsRight ? anchorX : anchorX - w,
    y: growsDown ? anchorY : anchorY - h,
    w,
    h,
  });
}

/** Parses a crop sent by the browser as JSON. Returns null when invalid. */
export function parseCrop(raw: unknown): NormCrop | null {
  if (typeof raw !== "string" || raw.length > 200) return null;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!value || typeof value !== "object") return null;
  const { x, y, w, h } = value as Record<string, unknown>;
  const nums = [x, y, w, h];
  if (!nums.every((n) => typeof n === "number" && Number.isFinite(n))) return null;
  const crop = { x: x as number, y: y as number, w: w as number, h: h as number };
  if (crop.w <= 0.01 || crop.h <= 0.01) return null;
  if (crop.x < -0.01 || crop.y < -0.01) return null;
  if (crop.x + crop.w > 1.01 || crop.y + crop.h > 1.01) return null;
  return clampCrop(crop);
}
