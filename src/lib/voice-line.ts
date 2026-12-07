import type { MorphDuration } from "@/lib/morph";

/**
 * Optional spoken line for the clip. Kling 3.0 Pro has no dialogue field: with
 * generate_audio on, a quoted line in the prompt, tagged with the speaker and a
 * voice tone, is spoken with lip sync (fal's Kling 3.0 prompting guide).
 */
export const VOICE_LINE_LIMITS: Record<MorphDuration, number> = {
  "5": 100,
  "10": 200,
};

export const VOICE_OPTIONS = [
  { value: "auto", label: "Auto", tone: "natural voice" },
  { value: "female", label: "Female", tone: "female voice" },
  { value: "male", label: "Male", tone: "male voice" },
  { value: "deep", label: "Deep", tone: "deep, low voice" },
  { value: "soft", label: "Soft", tone: "soft, gentle voice" },
] as const;

export type VoiceOption = (typeof VOICE_OPTIONS)[number]["value"];
export const DEFAULT_VOICE: VoiceOption = "auto";

export function isVoiceOption(value: unknown): value is VoiceOption {
  return (
    typeof value === "string" && VOICE_OPTIONS.some((option) => option.value === value)
  );
}

export type VoiceLine = {
  text: string;
  voice: VoiceOption;
};

/** Trims and collapses whitespace and line breaks into single spaces. */
export function normalizeVoiceLine(raw: string): string {
  return raw.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
}

export function voiceLineLength(text: string): number {
  return Array.from(text).length;
}

export function voiceLineLimit(duration: MorphDuration): number {
  return VOICE_LINE_LIMITS[duration];
}

/**
 * Makes the user's line safe to place inside the quoted dialogue in the prompt:
 * no quote marks that could end the quote, and no brackets that could open a
 * new speaker tag or instruction.
 */
export function sanitizeForPrompt(text: string): string {
  return normalizeVoiceLine(text)
    .replace(/["“”„«»]/g, "'")
    .replace(/[\[\]{}<>]/g, "")
    .replace(/\\/g, "")
    .trim();
}

/** The sentence appended to the region prompt so the character speaks the line. */
export function voicePromptSuffix(line: VoiceLine): string {
  const tone =
    VOICE_OPTIONS.find((option) => option.value === line.voice)?.tone ?? "natural voice";
  const spoken = sanitizeForPrompt(line.text).toLowerCase();
  return [
    "If a face is visible, the person speaks aloud, clearly and at a natural pace, with the lips moving in sync with each word; otherwise the line is heard as a voiceover.",
    `[Character A: the person in the frame, ${tone}]: "${spoken}"`,
    "Only this one person speaks, and they say exactly these words.",
  ].join(" ");
}
