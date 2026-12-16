import { mkdir, readFile, readdir, rename, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { MorphDuration, MorphMode, MorphVoice } from "@/lib/morph";
import type { Region } from "@/lib/regions";

export type PushSubscriptionRecord = {
  endpoint: string;
  keys: { p256dh: string; auth: string };
};

/** Provider ids and finished URLs. A step with a request id must not be submitted again. */
export type FrameLedger = {
  startUrl?: string;
  endUrl?: string;
  stillUrls: string[];
  pendingImage?: { index: number; requestId: string };
  pendingClip?: { index: number; requestId: string };
};

export type JobCheckpoint = FrameLedger & {
  version: 1;
  id: string;
  kind: "keyframes" | "clip";
  status: "running" | "complete" | "error";
  message: string;
  percent: number;
  region: Region;
  mode: MorphMode;
  duration: MorphDuration;
  voice: MorphVoice;
  framing: "asis" | "face";
  /** Set once a single clip or talk clip has been submitted. */
  requestId?: string;
  push?: PushSubscriptionRecord;
  videoId?: string;
  error?: string;
};

export function jobsRoot(): string {
  return path.join(tmpdir(), "morph-jobs");
}

export function checkpointPath(workDir: string): string {
  return path.join(workDir, "checkpoint.json");
}

export async function writeCheckpoint(
  workDir: string,
  checkpoint: JobCheckpoint,
): Promise<void> {
  await mkdir(workDir, { recursive: true });
  const file = checkpointPath(workDir);
  const tmp = `${file}.${process.pid}.tmp`;
  await writeFile(tmp, JSON.stringify(checkpoint));
  await rename(tmp, file);
}

export async function readCheckpoint(
  workDir: string,
): Promise<JobCheckpoint | null> {
  try {
    const parsed = JSON.parse(
      await readFile(checkpointPath(workDir), "utf8"),
    ) as JobCheckpoint;
    if (!parsed || parsed.version !== 1 || typeof parsed.id !== "string") {
      return null;
    }
    parsed.stillUrls ??= [];
    return parsed;
  } catch {
    return null;
  }
}

export async function listJobDirs(): Promise<string[]> {
  try {
    const names = await readdir(jobsRoot());
    return names.map((name) => path.join(jobsRoot(), name));
  } catch {
    return [];
  }
}

export function ledgerOf(checkpoint: JobCheckpoint): FrameLedger {
  return {
    startUrl: checkpoint.startUrl,
    endUrl: checkpoint.endUrl,
    stillUrls: checkpoint.stillUrls ?? [],
    pendingImage: checkpoint.pendingImage,
    pendingClip: checkpoint.pendingClip,
  };
}
