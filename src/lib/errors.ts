export type MorphErrorKind =
  | "config"
  | "safety"
  | "credits"
  | "timeout"
  | "aborted"
  | "provider"
  | "watermark"
  | "result";

/**
 * Which step a safety block happened on. The label is what the server log
 * prints after `stage=`. It never includes photo bytes, prompts, or secrets.
 */
export type SafetyStage =
  | { type: "keyframe"; index: number; total: number }
  | { type: "clip"; index: number; total: number }
  | { type: "video" }
  | { type: "talk" }
  | { type: "voice" }
  | { type: "prompt" }
  | { type: "prompt-video" }
  | { type: "clone"; index: number; total: number }
  | { type: "other"; name: string };

export class MorphError extends Error {
  readonly kind: MorphErrorKind;
  /** Log label such as `keyframe 2/16`. Set on safety blocks. */
  readonly stage?: string;

  constructor(kind: MorphErrorKind, message: string, stage?: string) {
    super(message);
    this.name = "MorphError";
    this.kind = kind;
    this.stage = stage;
  }
}

export class ImagePrepareError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ImagePrepareError";
  }
}

/** Where the fal account that pays for Kling and the stills is topped up. */
export const FAL_BILLING_URL = "https://fal.ai/dashboard/billing";

export const CREDITS_MESSAGE =
  "Video generation is paused because your fal account is out of credits. Add credits at fal.ai, then try again.";

const GENERIC_FAILURE = "The transformation failed.";

const SAFETY_PATTERN =
  /safety|content[_\s-]?policy|nsfw|moderation|flagged|sensitive content|policy violation/i;

const CREDITS_PATTERN = /exhausted balance|user is locked|out of credits|insufficient (balance|credits)/i;

const MAX_REASON_LENGTH = 160;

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

export function isCreditsBlock(error: unknown): boolean {
  return CREDITS_PATTERN.test(errorText(error));
}

function redactSecrets(text: string): string {
  let out = text;
  for (const name of ["FAL_KEY", "MORPH_PASSCODE"]) {
    const secret = process.env[name]?.trim();
    if (secret && secret.length >= 4) out = out.split(secret).join("[redacted]");
  }
  return out
    .replace(
      /\b(authorization|key|bearer|token|secret|passcode|password)\b\s*[:=]?\s*(?:(?:key|bearer|token)\s+)?["']?[^\s"',}]+/gi,
      "$1 [redacted]",
    )
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}:[A-Za-z0-9_-]{8,}\b/gi, "[redacted]")
    .replace(/\b[A-Za-z0-9_-]{40,}\b/g, "[redacted]")
    .replace(/https?:\/\/\S*[?&](key|token|signature|sig)=\S*/gi, "[redacted url]");
}

function detailText(detail: unknown): string {
  if (typeof detail === "string") return detail;
  if (Array.isArray(detail)) {
    return detail
      .map((item) => {
        if (typeof item === "string") return item;
        if (item && typeof item === "object") {
          const record = item as { msg?: unknown; loc?: unknown };
          const msg = typeof record.msg === "string" ? record.msg : "";
          const loc = Array.isArray(record.loc) ? record.loc.join(".") : "";
          return loc && msg ? `${loc}: ${msg}` : msg;
        }
        return "";
      })
      .filter(Boolean)
      .join("; ");
  }
  return "";
}

/** A short, redacted description of an unexpected error, safe to show on screen. */
export function safeReason(error: unknown): string {
  let reason = "";
  if (error && typeof error === "object" && "body" in error) {
    const body = (error as { body?: unknown }).body;
    if (body && typeof body === "object") {
      const record = body as { detail?: unknown; error?: unknown; message?: unknown };
      reason =
        detailText(record.detail) ||
        (typeof record.message === "string" ? record.message : "") ||
        detailText(record.error);
    } else if (typeof body === "string") {
      reason = body;
    }
  }
  if (!reason && error instanceof Error) reason = error.message;
  if (!reason && typeof error === "string") reason = error;

  reason = redactSecrets(reason)
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  if (error && typeof error === "object" && "status" in error) {
    const status = (error as { status?: unknown }).status;
    if (typeof status === "number" && status >= 400) {
      reason = reason ? `${status}: ${reason}` : `HTTP ${status}`;
    }
  }

  if (reason.length > MAX_REASON_LENGTH) {
    reason = `${reason.slice(0, MAX_REASON_LENGTH - 1).trimEnd()}…`;
  }
  return reason;
}

function unmappedMessage(error: unknown): string {
  const reason = safeReason(error);
  return reason ? `${GENERIC_FAILURE} Reason: ${reason}` : `${GENERIC_FAILURE} Try again later.`;
}

export const VOICE_BLOCKED_MESSAGE =
  "The voice line was blocked by moderation. Try different wording.";

export const PROMPT_BLOCKED_MESSAGE =
  "That prompt was blocked by moderation. Try different wording.";

/** Plain text for the screen. The stage is the only thing that changes. */
export function safetyMessage(stage: SafetyStage): string {
  switch (stage.type) {
    case "keyframe":
      return `Blocked by the image safety filter while making keyframe ${stage.index} of ${stage.total}. Try turning Smooth off or using different photos.`;
    case "clip":
      return `Blocked by the video safety filter (clip ${stage.index} of ${stage.total}). Try different photos.`;
    case "video":
      return "Blocked by the video safety filter. Try different photos.";
    case "talk":
      return "Blocked by the video safety filter during Talk only. Try different photos.";
    case "voice":
      return VOICE_BLOCKED_MESSAGE;
    case "prompt":
      return PROMPT_BLOCKED_MESSAGE;
    case "prompt-video":
      return "Blocked by the video safety filter. Try a different prompt or different videos.";
    case "clone":
      return `Blocked by the safety filter while cloning the voice from video ${stage.index} of ${stage.total}. Try a different video.`;
    case "other":
      return `Blocked by the safety filter during ${stage.name}. Try different photos.`;
  }
}

/** Short label for the log: `keyframe 2/16`, `clip 3/17`, `video`, `talk`, `voice`. */
export function safetyStageLabel(stage: SafetyStage): string {
  switch (stage.type) {
    case "keyframe":
      return `keyframe ${stage.index}/${stage.total}`;
    case "clip":
      return `clip ${stage.index}/${stage.total}`;
    case "video":
      return "video";
    case "talk":
      return "talk";
    case "voice":
      return "voice";
    case "prompt":
      return "prompt";
    case "prompt-video":
      return "prompt-video";
    case "clone":
      return `clone ${stage.index}/${stage.total}`;
    case "other":
      return stage.name;
  }
}

export function safetyError(stage: SafetyStage): MorphError {
  return new MorphError("safety", safetyMessage(stage), safetyStageLabel(stage));
}

export function mapProviderError(error: unknown, stage?: SafetyStage): MorphError {
  if (error instanceof MorphError) return error;
  if (isSafetyBlock(error)) {
    return safetyError(stage ?? { type: "other", name: "this step" });
  }
  if (isCreditsBlock(error)) {
    return new MorphError("credits", CREDITS_MESSAGE);
  }
  return new MorphError("provider", unmappedMessage(error));
}

export function toClientMessage(error: unknown): string {
  if (error instanceof MorphError) return error.message;
  if (isSafetyBlock(error)) {
    return safetyMessage({ type: "other", name: "this step" });
  }
  if (isCreditsBlock(error)) return CREDITS_MESSAGE;
  return unmappedMessage(error);
}

function logBody(error: unknown): string {
  const secret = process.env.FAL_KEY?.trim();
  let text = error instanceof MorphError ? `${error.name} ${error.message}` : errorText(error);
  if (secret) text = text.split(secret).join("[redacted]");
  return redactSecrets(text)
    .replace(/data:[^\s]+/gi, "[data]")
    .replace(/https?:\/\/\S+/gi, "[url]");
}

export function logFailure(error: unknown) {
  const stage = error instanceof MorphError ? error.stage : undefined;
  const kind = error instanceof MorphError ? error.kind : "";
  const text = logBody(error);
  const line = stage
    ? `morph failed: stage=${stage}${kind ? ` ${kind}` : ""} ${text}`
    : `morph failed: ${text}`;
  console.error(line.slice(0, 600));
}
