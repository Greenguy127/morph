export type PartialAsset = {
  kind: "image" | "video";
  label: string;
  url: string;
  downloadUrl: string;
};

/**
 * Sentence under the error when earlier steps already succeeded.
 * Returns null when nothing finished, so the screen shows only the step error.
 */
export function describePartials(options: {
  /** True when a safety filter stopped the run. */
  blocked: boolean;
  /** Log label such as `clip 3/17` or `keyframe 2/16`, when the failing step is known. */
  stage?: string;
  keyframes: number;
  clips: number;
}): string | null {
  const { blocked, stage, keyframes, clips } = options;
  if (keyframes === 0 && clips === 0) return null;

  const where = stepPhrase(stage);
  const lead = where
    ? `${blocked ? "Blocked" : "Stopped"} at ${where}. `
    : "";
  const counts: string[] = [];
  if (clips > 0) counts.push(countNoun(clips, "clip"));
  if (keyframes > 0) counts.push(countNoun(keyframes, "keyframe"));
  return `${lead}${counts.join(" and ")} finished:`;
}

function countNoun(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? "" : "s"}`;
}

function stepPhrase(stage: string | undefined): string | null {
  if (!stage) return null;
  const keyframe = /^keyframe (\d+)\/(\d+)$/.exec(stage);
  if (keyframe) return `keyframe ${keyframe[1]} of ${keyframe[2]}`;
  const clip = /^clip (\d+)\/(\d+)$/.exec(stage);
  if (clip) return `clip ${clip[1]} of ${clip[2]}`;
  return null;
}
