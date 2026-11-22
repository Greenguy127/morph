export type MorphErrorKind =
  | "config"
  | "safety"
  | "timeout"
  | "aborted"
  | "provider"
  | "watermark"
  | "result";

export class MorphError extends Error {
  readonly kind: MorphErrorKind;

  constructor(kind: MorphErrorKind, message: string) {
    super(message);
    this.name = "MorphError";
    this.kind = kind;
  }
}

export class ImagePrepareError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ImagePrepareError";
  }
}

const SAFETY_PATTERN =
  /safety|content[_\s-]?policy|nsfw|moderation|flagged|sensitive content|policy violation/i;

export function errorText(error: unknown): string {
  if (!error) return "";
  if (typeof error === "string") return error;
  if (error instanceof Error) {
    const body =
      "body" in error && (error as { body?: unknown }).body != null
        ? JSON.stringify((error as { body?: unknown }).body)
        : "";
    return `${error.name} ${error.message} ${body}`;
  }
  try {
    return JSON.stringify(error);
  } catch {
    return String(error);
  }
}

export function isSafetyBlock(error: unknown): boolean {
  return SAFETY_PATTERN.test(errorText(error));
}

export function mapProviderError(error: unknown): MorphError {
  if (error instanceof MorphError) return error;
  if (isSafetyBlock(error)) {
    return new MorphError(
      "safety",
      "This transformation was blocked by the safety filter. Try different photos.",
    );
  }
  return new MorphError(
    "provider",
    "The transformation failed. Try again in a moment.",
  );
}

export function toClientMessage(error: unknown): string {
  if (error instanceof MorphError) return error.message;
  if (isSafetyBlock(error)) {
    return "This transformation was blocked by the safety filter. Try different photos.";
  }
  return "The transformation failed. Try again in a moment.";
}

export function logFailure(error: unknown) {
  const secret = process.env.FAL_KEY?.trim();
  let text = errorText(error);
  if (secret) text = text.split(secret).join("[redacted]");
  console.error("morph failed:", text.slice(0, 600));
}
