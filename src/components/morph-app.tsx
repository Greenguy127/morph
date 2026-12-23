"use client";

import { useEffect, useRef, useState } from "react";
import { Button, buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { CREDITS_MESSAGE, FAL_BILLING_URL } from "@/lib/errors";
import {
  isNoResponseNetworkError,
  reachServerMessage,
  waitForHealth,
} from "@/lib/wake-server";
import { CropPhoto } from "@/components/crop-photo";
import { ScrubBar } from "@/components/scrub-bar";
import {
  REGIONS,
  REGION_LABELS,
  cropAspect,
  presetCrop,
  withAspect,
  type NormCrop,
  type Region,
  type Size,
} from "@/lib/regions";
import {
  DEFAULT_MORPH_DURATION,
  DEFAULT_MORPH_MODE,
  isMorphDuration,
  isMorphMode,
  type MorphDuration,
  type MorphMode,
} from "@/lib/morph";
import {
  KEYFRAME_LENGTH_NOTE,
  estimatePromptVideoUsd,
  estimateTransformUsd,
  formatUsd,
} from "@/lib/cost";
import { PROMPT_MAX_CHARS, peopleLabel } from "@/lib/prompt-video";
import {
  KEYFRAME_CLIP_COUNT,
  KEYFRAME_INBETWEEN_COUNT,
  KEYFRAME_OUTPUT_SECONDS,
  KEYFRAME_TOTAL,
} from "@/lib/keyframe-plan";
import type { PartialAsset } from "@/lib/partials";
import { buildTimeline } from "@/lib/scrubber";
import {
  captureVideoLastFrame,
  lastFinishedStill,
  saveBlob,
} from "@/lib/last-frame";
import {
  LINK_COPIED_MESSAGE,
  SHARE_TOO_LARGE_MESSAGE,
  morphFileName,
  shareApp,
  shareOrDownload,
} from "@/lib/share-file";
import {
  DEFAULT_VOICE,
  VOICE_LINE_LIMITS,
  VOICE_OPTIONS,
  isVoiceOption,
  normalizeVoiceLine,
  voiceLineLength,
  type VoiceOption,
} from "@/lib/voice-line";

const PASSCODE_KEY = "morph-passcode";
const JOB_STORAGE = "morph-active-job";
const BLANK_PIXEL =
  "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==";
const DURATION_KEY = "morph-duration";
const SMOOTH_KEY = "morph-smooth";

const VOICE_KEY = "morph-voice";
const MODE_KEY = "morph-mode";
const FRAMING_KEY = "morph-talk-framing";

type AppMode = MorphMode | "prompt";

const MODE_OPTIONS: { value: AppMode; label: string }[] = [
  { value: "transform", label: "Transform" },
  { value: "talk", label: "Talk only" },
  { value: "prompt", label: "Prompt video" },
];

type VideoSlot = {
  file: File;
  previewUrl: string;
};

type TalkFraming = "asis" | "face";
const FRAMING_OPTIONS: { value: TalkFraming; label: string }[] = [
  { value: "asis", label: "As is" },
  { value: "face", label: "Face close-up" },
];

/** Length choices for a single clip. Prices come from {@link estimateTransformUsd}. */
const DURATION_OPTIONS: { value: MorphDuration }[] = [
  { value: "5" },
  { value: "10" },
];

type Slot = {
  file: File;
  previewUrl: string;
};

type Progress = {
  message: string;
  percent: number;
};

type SsePayload =
  | { type: "progress"; message: string; percent: number }
  | { type: "complete"; videoUrl: string; downloadUrl: string }
  | { type: "error"; message: string };

type JobPayload = {
  status: "running" | "complete" | "error";
  message: string;
  percent: number;
  previews?: string[];
  videoUrl?: string;
  downloadUrl?: string;
  error?: string;
  partialSummary?: string;
  partials?: PartialAsset[];
  clips?: (string | null)[];
};

type ScrubModel = {
  mode: "smooth" | "single" | "talk";
  photo1: string;
  photo2?: string;
  keyframes: (string | null)[];
  clips: (string | null)[];
};

type ShownPartial = PartialAsset & { previewUrl?: string };

async function loadPartialPreviews(
  assets: PartialAsset[],
  headers: { "X-Morph-Passcode": string } | undefined,
  blobs: { current: string[] },
): Promise<ShownPartial[]> {
  const shown: ShownPartial[] = [];
  for (const asset of assets) {
    if (asset.kind !== "image") {
      shown.push(asset);
      continue;
    }
    try {
      const response = await fetch(asset.url, { cache: "no-store", headers });
      if (!response.ok) {
        shown.push(asset);
        continue;
      }
      const previewUrl = URL.createObjectURL(await response.blob());
      blobs.current.push(previewUrl);
      shown.push({ ...asset, previewUrl });
    } catch {
      shown.push(asset);
    }
  }
  return shown;
}

async function savePartial(
  asset: PartialAsset,
  passcode: string | null,
) {
  const response = await fetch(asset.downloadUrl, {
    cache: "no-store",
    headers: passcode ? { "X-Morph-Passcode": passcode } : undefined,
  });
  if (!response.ok) return;
  const objectUrl = URL.createObjectURL(await response.blob());
  const link = document.createElement("a");
  link.href = objectUrl;
  link.download = `${asset.label.replace(/\s+/g, "-").toLowerCase()}.jpg`;
  link.click();
  URL.revokeObjectURL(objectUrl);
}

function urlBase64ToUint8Array(value: string) {
  const padded = value + "=".repeat((4 - (value.length % 4)) % 4);
  const base64 = padded.replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(base64);
  const bytes = new Uint8Array(raw.length);
  for (let index = 0; index < raw.length; index += 1) bytes[index] = raw.charCodeAt(index);
  return bytes;
}

function pendingSlots(count: number): null[] {
  return Array.from({ length: count }, () => null);
}

function ErrorLine({ message }: { message: string }) {
  return (
    <p className="text-sm text-red-300" role="alert">
      {message}
      {message === CREDITS_MESSAGE ? (
        <>
          {" "}
          <a
            href={FAL_BILLING_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="underline"
          >
            Open billing
          </a>
        </>
      ) : null}
    </p>
  );
}

function AddCreditsLink({ className }: { className?: string }) {
  return (
    <a
      href={FAL_BILLING_URL}
      target="_blank"
      rel="noopener noreferrer"
      className={
        className ??
        "mt-3 flex h-12 w-full items-center justify-center border border-white text-base"
      }
    >
      Add credits
    </a>
  );
}

function AppHeader({
  note,
  onShare,
}: {
  note: string | null;
  onShare: () => void;
}) {
  return (
    <div>
      <div className="flex items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold tracking-tight">Morph</h1>
        <button
          type="button"
          onClick={onShare}
          className="h-11 shrink-0 border border-white px-3 text-sm"
        >
          Share app
        </button>
      </div>
      <AddCreditsLink />
      {note ? (
        <p className="mt-2 text-sm text-white/80" role="status">
          {note}
        </p>
      ) : null}
    </div>
  );
}

function takeEvents(buffer: string, onEvent: (payload: SsePayload) => void) {
  const chunks = buffer.split("\n\n");
  const rest = chunks.pop() ?? "";
  for (const chunk of chunks) {
    const line = chunk
      .split("\n")
      .map((item) => item.trim())
      .find((item) => item.startsWith("data:"));
    if (!line) continue;
    onEvent(JSON.parse(line.slice(5).trim()) as SsePayload);
  }
  return rest;
}

export function MorphApp() {
  const [passcode, setPasscode] = useState<string | null>(null);
  const [codeInput, setCodeInput] = useState("");
  const [first, setFirst] = useState<Slot | null>(null);
  const [second, setSecond] = useState<Slot | null>(null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<Progress | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [videoUrl, setVideoUrl] = useState<string | null>(null);
  const [downloadUrl, setDownloadUrl] = useState<string | null>(null);
  const [region, setRegion] = useState<Region | null>(null);
  const [duration, setDuration] = useState<MorphDuration>(
    DEFAULT_MORPH_DURATION,
  );
  const [voiceLine, setVoiceLine] = useState("");
  const [voice, setVoice] = useState<VoiceOption>(DEFAULT_VOICE);
  const [mode, setMode] = useState<AppMode>(DEFAULT_MORPH_MODE);
  const [promptText, setPromptText] = useState("");
  const [promptVideos, setPromptVideos] = useState<(VideoSlot | null)[]>([
    null,
    null,
  ]);
  const [permission, setPermission] = useState(false);
  const [framing, setFraming] = useState<TalkFraming>("asis");
  const [smooth, setSmooth] = useState(true);
  const [scrub, setScrub] = useState<ScrubModel | null>(null);
  const previewBlobs = useRef<string[]>([]);
  const [partials, setPartials] = useState<ShownPartial[]>([]);
  const [partialSummary, setPartialSummary] = useState<string | null>(null);
  const partialBlobs = useRef<string[]>([]);
  const [frameBusy, setFrameBusy] = useState(false);
  const [frameError, setFrameError] = useState<string | null>(null);
  const [shareNote, setShareNote] = useState<string | null>(null);
  const [notifyNote, setNotifyNote] = useState<string | null>(null);
  const resumeCancel = useRef<(() => void) | null>(null);
  const [linkNote, setLinkNote] = useState<string | null>(null);
  const [firstSize, setFirstSize] = useState<Size | null>(null);
  const [secondSize, setSecondSize] = useState<Size | null>(null);
  const [firstCrop, setFirstCrop] = useState<NormCrop | null>(null);
  const [secondCrop, setSecondCrop] = useState<NormCrop | null>(null);
  const latest = useRef({ first, second });

  useEffect(() => {
    setPasscode(localStorage.getItem(PASSCODE_KEY) ?? "");
    const savedDuration = localStorage.getItem(DURATION_KEY);
    if (isMorphDuration(savedDuration)) setDuration(savedDuration);
    const savedVoice = localStorage.getItem(VOICE_KEY);
    if (isVoiceOption(savedVoice)) setVoice(savedVoice);
    const savedMode = localStorage.getItem(MODE_KEY);
    if (isMorphMode(savedMode) || savedMode === "prompt") setMode(savedMode);
    const savedFraming = localStorage.getItem(FRAMING_KEY);
    if (savedFraming === "asis" || savedFraming === "face")
      setFraming(savedFraming);
    const savedSmooth = localStorage.getItem(SMOOTH_KEY);
    if (savedSmooth === "0") setSmooth(false);
    if (savedSmooth === "1") setSmooth(true);
  }, []);

  useEffect(() => {
    if (!passcode) return;
    let saved: { id?: string; mode?: "smooth" | "single" | "talk" | "prompt" } = {};
    try {
      saved = JSON.parse(localStorage.getItem(JOB_STORAGE) ?? "") as {
        id?: string;
        mode?: "smooth" | "single" | "talk" | "prompt";
      };
    } catch {
      return;
    }
    if (!saved.id) return;
    let cancelled = false;
    resumeCancel.current = () => {
      cancelled = true;
    };
    const headers = { "X-Morph-Passcode": passcode };
    const mode = saved.mode ?? "smooth";
    setBusy(true);
    if (mode !== "prompt") {
      setScrub({
        mode,
        photo1: BLANK_PIXEL,
        photo2: mode === "talk" ? undefined : BLANK_PIXEL,
        keyframes: mode === "smooth" ? pendingSlots(KEYFRAME_INBETWEEN_COUNT) : [],
        clips: mode === "smooth" ? pendingSlots(KEYFRAME_CLIP_COUNT) : [null],
      });
    }
    setProgress({ message: "Checking the transformation…", percent: 4 });
    void (async () => {
      try {
        while (!cancelled) {
          const polled = await fetch(`/api/transform/jobs/${saved.id}`, {
            cache: "no-store",
            headers,
          });
          if (cancelled) return;
          if (polled.status === 404) {
            localStorage.removeItem(JOB_STORAGE);
            setProgress(null);
            setScrub(null);
            return;
          }
          if (!polled.ok) return;
          const data = (await polled.json()) as JobPayload;
          if (data.message) {
            setProgress({ message: data.message, percent: data.percent ?? 0 });
          }
          if (data.status === "complete" && data.videoUrl && data.downloadUrl) {
            setProgress(null);
            setVideoUrl(data.videoUrl);
            setDownloadUrl(data.downloadUrl);
            return;
          }
          if (data.status === "error") {
            setProgress(null);
            setError(data.error || "The transformation failed. Try again in a moment.");
            return;
          }
          await new Promise((resolve) => setTimeout(resolve, 2000));
        }
      } catch {
        if (!cancelled) setError(reachServerMessage());
      } finally {
        if (!cancelled) setBusy(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [passcode]);

  useEffect(() => {
    latest.current = { first, second };
  }, [first, second]);

  useEffect(() => {
    return () => {
      if (latest.current.first) {
        URL.revokeObjectURL(latest.current.first.previewUrl);
      }
      if (latest.current.second) {
        URL.revokeObjectURL(latest.current.second.previewUrl);
      }
      for (const url of previewBlobs.current) URL.revokeObjectURL(url);
      for (const url of partialBlobs.current) URL.revokeObjectURL(url);
    };
  }, []);

  useEffect(() => {
    const wake = () => {
      void waitForHealth({ timeoutMs: 15_000 });
    };
    wake();
    const onVisible = () => {
      if (document.visibilityState === "visible") wake();
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("pageshow", wake);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("pageshow", wake);
    };
  }, []);

  function choose(which: "first" | "second", file: File | undefined) {
    if (busy) return;
    if (!file) return;
    if (file.type && !file.type.startsWith("image/")) {
      setError("Choose a photo.");
      return;
    }
    const setSlot = which === "first" ? setFirst : setSecond;
    setSlot((current) => {
      if (current) URL.revokeObjectURL(current.previewUrl);
      return { file, previewUrl: URL.createObjectURL(file) };
    });
    setError(null);
    setVideoUrl(null);
    setDownloadUrl(null);
    if (which === "first") {
      setFirstSize(null);
      setFirstCrop(null);
    } else {
      setSecondSize(null);
      setSecondCrop(null);
    }
  }

  /**
   * First tap on a region button selects it and shows the crop boxes.
   * Tapping the selected region again starts that region's clip.
   */
  function chooseRegion(next: Region) {
    if (busy || !first || !second) return;
    if (region !== next) {
      setRegion(next);
      if (firstSize) setFirstCrop(presetCrop(next, firstSize));
      if (secondSize) {
        const aspect = firstSize
          ? cropAspect(presetCrop(next, firstSize), firstSize)
          : undefined;
        setSecondCrop(presetCrop(next, secondSize, aspect));
      }
      setError(null);
      return;
    }
    void transform(next);
  }

  /** Starts a clip: a region for Transform, or null for Talk only. */
  async function transform(chosen: Region | null) {
    const talkRun = chosen === null;
    resumeCancel.current?.();
    if (!first || busy) return;
    if (!talkRun && !second) return;
    setBusy(true);
    setError(null);
    setVideoUrl(null);
    setDownloadUrl(null);
    for (const url of previewBlobs.current) URL.revokeObjectURL(url);
    previewBlobs.current = [];
    setScrub({
      mode: talkRun ? "talk" : smooth ? "smooth" : "single",
      photo1: first.previewUrl,
      photo2: talkRun ? undefined : second?.previewUrl,
      keyframes: pendingSlots(KEYFRAME_INBETWEEN_COUNT),
      clips: talkRun || !smooth ? [null] : pendingSlots(KEYFRAME_CLIP_COUNT),
    });
    for (const url of partialBlobs.current) URL.revokeObjectURL(url);
    partialBlobs.current = [];
    setPartials([]);
    setPartialSummary(null);
    setFrameError(null);
    setShareNote(null);
    setProgress({ message: "Waking up the server…", percent: 4 });

    const post = () => {
      const body = new FormData();
      body.set("image1", first.file);
      body.set("duration", duration);
      const line = normalizeVoiceLine(voiceLine);
      if (line) {
        body.set("voiceLine", line);
        body.set("voice", voice);
      }
      if (talkRun) {
        body.set("mode", "talk");
        body.set("framing", framing);
        if (framing === "face" && firstCrop)
          body.set("crop1", JSON.stringify(firstCrop));
      } else {
        body.set("mode", "transform");
        if (second) body.set("image2", second.file);
        body.set("region", chosen);
        if (firstCrop) body.set("crop1", JSON.stringify(firstCrop));
        if (secondCrop) body.set("crop2", JSON.stringify(secondCrop));
        body.set("keyframes", smooth ? "1" : "0");
      }
      return fetch("/api/transform", {
        method: "POST",
        body,
        cache: "no-store",
        headers: passcode ? { "X-Morph-Passcode": passcode } : undefined,
      });
    };

    const authHeaders = passcode
      ? { "X-Morph-Passcode": passcode }
      : undefined;

    async function pollJob(jobId: string) {
      let seen = 0;
      let misses = 0;
      while (true) {
        let polled: Response;
        try {
          polled = await fetch(`/api/transform/jobs/${jobId}`, {
            cache: "no-store",
            headers: authHeaders,
          });
        } catch (error) {
          if (!isNoResponseNetworkError(error) || misses >= 20) throw error;
          misses += 1;
          setProgress({ message: "Waking up the server…", percent: 4 });
          const ready = await waitForHealth();
          if (!ready) {
            setProgress(null);
            setError(reachServerMessage());
            return;
          }
          continue;
        }
        misses = 0;
        if (polled.status === 401) {
          localStorage.removeItem(PASSCODE_KEY);
          setPasscode("");
          throw new Error("Enter the access code first.");
        }
        const data = (await polled.json()) as JobPayload;
        if (!polled.ok) {
          throw new Error(
            typeof data.error === "string"
              ? data.error
              : "The transformation failed. Try again in a moment.",
          );
        }
        if (data.message) {
          setProgress({ message: data.message, percent: data.percent ?? 0 });
        }
        const paths = data.previews ?? [];
        if (paths.length > seen) {
          const next = previewBlobs.current.slice();
          for (const [offset, framePath] of paths.slice(seen).entries()) {
            try {
              const image = await fetch(framePath, {
                cache: "no-store",
                headers: authHeaders,
              });
              if (!image.ok) continue;
              next[seen + offset] = URL.createObjectURL(await image.blob());
            } catch {
              /* A preview is optional. The video still matters. */
            }
          }
          previewBlobs.current = next;
          setScrub((current) => {
            if (!current) return current;
            const keyframes = current.keyframes.slice();
            next.forEach((url, index) => {
              keyframes[index] = url;
            });
            return { ...current, keyframes };
          });
          seen = paths.length;
        }
        if (data.clips) {
          const clipList = data.clips;
          setScrub((current) => {
            if (!current) return current;
            const clips = current.clips.slice();
            clipList.forEach((url, index) => {
              if (url) clips[index] = url;
            });
            return { ...current, clips };
          });
        }
        if (data.status === "complete" && data.videoUrl && data.downloadUrl) {
          const finished = data.videoUrl;
          setScrub((current) => {
            if (!current || current.mode === "smooth") return current;
            const clips = current.clips.slice();
            clips[0] = finished;
            return { ...current, clips };
          });
          setProgress(null);
          setVideoUrl(finished);
          setDownloadUrl(data.downloadUrl);
          return;
        }
        if (data.status === "error") {
          const shown = await loadPartialPreviews(
            data.partials ?? [],
            authHeaders,
            partialBlobs,
          );
          setPartials(shown);
          setPartialSummary(data.partialSummary ?? null);
          setProgress(null);
          setError(
            data.error || "The transformation failed. Try again in a moment.",
          );
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, 2000));
      }
    }

    try {
      const awake = await waitForHealth();
      if (!awake) {
        setProgress(null);
        setError(reachServerMessage());
        return;
      }

      let response: Response | undefined;
      let retriesLeft = 2;
      while (!response) {
        setProgress({
          message: talkRun ? "Uploading the photo" : "Uploading both photos",
          percent: 8,
        });
        try {
          response = await post();
        } catch (error) {
          if (!isNoResponseNetworkError(error) || retriesLeft === 0)
            throw error;
          retriesLeft -= 1;
          setProgress({ message: "Waking up the server…", percent: 4 });
          const ready = await waitForHealth();
          if (!ready) {
            setProgress(null);
            setError(reachServerMessage());
            return;
          }
        }
      }
      if (response.status === 401) {
        localStorage.removeItem(PASSCODE_KEY);
        setPasscode("");
      }
      const contentType = response.headers.get("content-type") ?? "";
      if (response.ok && contentType.includes("application/json")) {
        const started = (await response.json()) as { jobId?: unknown; error?: unknown };
        if (typeof started.jobId === "string") {
          localStorage.setItem(
            JOB_STORAGE,
            JSON.stringify({
              id: started.jobId,
              mode: talkRun ? "talk" : smooth ? "smooth" : "single",
            }),
          );
          await pollJob(started.jobId);
          return;
        }
        if (typeof started.error === "string" && started.error.length < 300) {
          throw new Error(started.error);
        }
      }
      if (!response.ok || !contentType.includes("text/event-stream")) {
        let message = "The transformation failed. Try again in a moment.";
        try {
          const data = (await response.json()) as { error?: unknown };
          if (typeof data.error === "string" && data.error.length < 300) {
            message = data.error;
          }
        } catch {
          /* The body was not JSON. */
        }
        throw new Error(message);
      }

      const reader = response.body?.getReader();
      if (!reader)
        throw new Error("The transformation failed. Try again in a moment.");

      const decoder = new TextDecoder();
      let buffer = "";
      let finished = false;

      const onEvent = (payload: SsePayload) => {
        if (payload.type === "progress") {
          setProgress({ message: payload.message, percent: payload.percent });
          return;
        }
        if (payload.type === "complete") {
          finished = true;
          setProgress(null);
          setScrub((current) => {
            if (!current || current.mode === "smooth") return current;
            const clips = current.clips.slice();
            clips[0] = payload.videoUrl;
            return { ...current, clips };
          });
          setVideoUrl(payload.videoUrl);
          setDownloadUrl(payload.downloadUrl);
          return;
        }
        if (payload.type === "error") {
          finished = true;
          setProgress(null);
          setError(payload.message);
        }
      };

      while (true) {
        const step = await reader.read();
        if (step.done) break;
        buffer += decoder.decode(step.value, { stream: true });
        buffer = takeEvents(buffer, onEvent);
      }
      buffer += decoder.decode();
      if (buffer.trim()) buffer = takeEvents(`${buffer}\n\n`, onEvent);

      if (!finished) {
        setProgress(null);
        setError("The transformation stopped before a video was ready.");
      }
    } catch (caught) {
      setProgress(null);
      if (isNoResponseNetworkError(caught)) {
        setError(reachServerMessage());
      } else {
        const message =
          caught instanceof Error
            ? caught.message
            : "The transformation failed. Try again in a moment.";
        setError(message);
      }
    } finally {
      setBusy(false);
    }
  }

  const promptMode = mode === "prompt";

  async function enableAlerts() {
    const ios = /iphone|ipad|ipod/i.test(navigator.userAgent);
    const standalone =
      window.matchMedia("(display-mode: standalone)").matches ||
      (navigator as Navigator & { standalone?: boolean }).standalone === true;
    if (ios && !standalone) {
      setNotifyNote(
        "On iPhone, add Morph to your Home Screen first: tap Share, then Add to Home Screen, and open Morph from that icon. A Safari tab cannot deliver the notification. The video will still be here when you come back.",
      );
      return;
    }
    if (!("Notification" in window) || !("serviceWorker" in navigator) || !("PushManager" in window)) {
      setNotifyNote(
        "This browser cannot show a notification. The video will still be here when you come back.",
      );
      return;
    }
    const permission = await Notification.requestPermission();
    if (permission !== "granted") {
      setNotifyNote(
        "Notifications stay off. The video will still be here when you come back.",
      );
      return;
    }
    const keyResponse = await fetch("/api/notify", { cache: "no-store" });
    if (!keyResponse.ok) {
      setNotifyNote(
        "Notifications are not available right now. The video will still be here when you come back.",
      );
      return;
    }
    const { publicKey } = (await keyResponse.json()) as { publicKey?: string };
    if (!publicKey) {
      setNotifyNote(
        "Notifications are not available right now. The video will still be here when you come back.",
      );
      return;
    }
    const registration = await navigator.serviceWorker.ready;
    const subscription = await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(publicKey),
    });
    let jobId = "";
    try {
      jobId = (JSON.parse(localStorage.getItem(JOB_STORAGE) ?? "") as { id?: string }).id ?? "";
    } catch {
      jobId = "";
    }
    if (!jobId) {
      setNotifyNote("Start a transformation, then tap Notify me again.");
      return;
    }
    const saved = await fetch("/api/notify", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(passcode ? { "X-Morph-Passcode": passcode } : {}),
      },
      body: JSON.stringify({ jobId, subscription }),
    });
    setNotifyNote(
      saved.ok
        ? "You'll be notified when the video is ready. You can leave this page."
        : "Could not save that notification. The video will still be here when you come back.",
    );
  }

  const talkMode = mode === "talk";
  const attachedPromptVideos = promptVideos.filter(
    (slot): slot is VideoSlot => slot !== null,
  );
  const promptEstimate = estimatePromptVideoUsd({
    duration,
    videoCount: attachedPromptVideos.length,
  });
  const canGeneratePrompt =
    promptText.trim().length > 0 &&
    promptText.trim().length <= PROMPT_MAX_CHARS &&
    (attachedPromptVideos.length === 0 || permission) &&
    !busy;

  function choosePromptVideo(index: 0 | 1, file: File | null) {
    setPromptVideos((current) => {
      const next = current.slice();
      const previous = next[index];
      if (previous) URL.revokeObjectURL(previous.previewUrl);
      next[index] = file
        ? { file, previewUrl: URL.createObjectURL(file) }
        : null;
      return next;
    });
    if (!file) setPermission(false);
    setError(null);
  }

  async function generatePromptVideo() {
    if (!canGeneratePrompt) return;
    setBusy(true);
    setError(null);
    setVideoUrl(null);
    setDownloadUrl(null);
    setScrub(null);
    setPartials([]);
    setPartialSummary(null);
    setFrameError(null);
    setShareNote(null);
    setProgress({ message: "Waking up the server…", percent: 4 });
    const authHeaders = passcode
      ? { "X-Morph-Passcode": passcode }
      : undefined;
    try {
      const awake = await waitForHealth();
      if (!awake) {
        setProgress(null);
        setError(reachServerMessage());
        return;
      }
      const body = new FormData();
      body.set("prompt", promptText.trim());
      body.set("duration", duration);
      attachedPromptVideos.forEach((slot, index) => {
        body.set(`video${index + 1}`, slot.file);
      });
      if (attachedPromptVideos.length > 0) body.set("permission", "1");
      const response = await fetch("/api/prompt-video", {
        method: "POST",
        body,
        cache: "no-store",
        headers: authHeaders,
      });
      if (response.status === 401) {
        localStorage.removeItem(PASSCODE_KEY);
        setPasscode("");
        throw new Error("Enter the access code first.");
      }
      const started = (await response.json()) as {
        jobId?: unknown;
        error?: unknown;
      };
      if (!response.ok || typeof started.jobId !== "string") {
        throw new Error(
          typeof started.error === "string"
            ? started.error
            : "The video failed. Try again in a moment.",
        );
      }
      localStorage.setItem(
        JOB_STORAGE,
        JSON.stringify({ id: started.jobId, mode: "prompt" }),
      );
      while (true) {
        const polled = await fetch(`/api/transform/jobs/${started.jobId}`, {
          cache: "no-store",
          headers: authHeaders,
        });
        if (polled.status === 401) {
          localStorage.removeItem(PASSCODE_KEY);
          setPasscode("");
          throw new Error("Enter the access code first.");
        }
        const data = (await polled.json()) as JobPayload;
        if (!polled.ok) {
          throw new Error(
            data.error || "The video failed. Try again in a moment.",
          );
        }
        if (data.message) {
          setProgress({ message: data.message, percent: data.percent ?? 0 });
        }
        if (data.status === "complete" && data.videoUrl && data.downloadUrl) {
          localStorage.removeItem(JOB_STORAGE);
          setProgress(null);
          setVideoUrl(data.videoUrl);
          setDownloadUrl(data.downloadUrl);
          return;
        }
        if (data.status === "error") {
          localStorage.removeItem(JOB_STORAGE);
          setProgress(null);
          setError(data.error || "The video failed. Try again in a moment.");
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, 2000));
      }
    } catch (caught) {
      setProgress(null);
      if (isNoResponseNetworkError(caught)) {
        setError(reachServerMessage());
      } else {
        setError(
          caught instanceof Error
            ? caught.message
            : "The video failed. Try again in a moment.",
        );
      }
    } finally {
      setBusy(false);
    }
  }
  const ready = talkMode ? Boolean(first) : Boolean(first && second);
  // Talk only with Face close-up shows a crop box on photo 1.
  const showFirstCrop = talkMode ? framing === "face" : Boolean(region);
  const voiceLineCount = voiceLineLength(normalizeVoiceLine(voiceLine));
  const voiceLineMax = VOICE_LINE_LIMITS[duration];
  const voiceLineTooLong = voiceLineCount > voiceLineMax;
  const hasVoiceLine = voiceLineCount > 0;
  const smoothOn = smooth && !talkMode;
  const voiceBlocks = voiceLineTooLong && !smoothOn;
  const canTalk = Boolean(first) && hasVoiceLine && !voiceLineTooLong && !busy;
  const smoothEstimate = estimateTransformUsd({
    duration,
    audio: false,
    keyframes: true,
  });

  function chooseMode(next: AppMode) {
    if (busy || next === mode) return;
    setMode(next);
    localStorage.setItem(MODE_KEY, next);
    setError(null);
    if (next === "talk") {
      setRegion(null);
      if (firstSize)
        setFirstCrop(framing === "face" ? presetCrop("face", firstSize) : null);
    } else {
      setFirstCrop(null);
      setSecondCrop(null);
    }
  }

  async function shareBlob(blob: Blob, extension: "mp4" | "jpg") {
    const filename = morphFileName(extension);
    const result = await shareOrDownload({
      blob,
      filename,
      canShare(data) {
        try {
          return Boolean(navigator.canShare?.(data));
        } catch {
          return false;
        }
      },
      share: (data) => navigator.share(data),
      download: saveBlob,
    });
    setShareNote(result === "too-large" ? SHARE_TOO_LARGE_MESSAGE : null);
  }

  async function shareFromUrl(url: string, extension: "mp4" | "jpg") {
    setShareNote(null);
    const response = await fetch(url, {
      cache: "no-store",
      headers: passcode ? { "X-Morph-Passcode": passcode } : undefined,
    });
    if (!response.ok) {
      setShareNote("Could not share that file. Try the download.");
      return;
    }
    await shareBlob(await response.blob(), extension);
  }

  async function shareLastFrame(source: PartialAsset) {
    setShareNote(null);
    setFrameBusy(true);
    try {
      const blob =
        source.kind === "image"
          ? await (
              await fetch(source.downloadUrl, {
                cache: "no-store",
                headers: passcode ? { "X-Morph-Passcode": passcode } : undefined,
              })
            ).blob()
          : await captureVideoLastFrame(source.url);
      await shareBlob(blob, "jpg");
    } catch {
      setShareNote("Could not share that file. Try the download.");
    } finally {
      setFrameBusy(false);
    }
  }

  async function downloadLastFrame(source: PartialAsset) {
    setFrameError(null);
    setFrameBusy(true);
    try {
      if (source.kind === "image") {
        await savePartial({ ...source, label: "morph-last-frame" }, passcode);
        return;
      }
      const blob = await captureVideoLastFrame(source.url);
      saveBlob(blob, "morph-last-frame.jpg");
    } catch {
      setFrameError("The last frame could not be saved. Try again.");
    } finally {
      setFrameBusy(false);
    }
  }

  function chooseFraming(next: TalkFraming) {
    if (busy) return;
    setFraming(next);
    localStorage.setItem(FRAMING_KEY, next);
    if (next === "face" && firstSize)
      setFirstCrop(presetCrop("face", firstSize));
  }

  async function shareTheApp() {
    const result = await shareApp({
      origin: location.origin,
      share:
        typeof navigator.share === "function"
          ? (data) => navigator.share(data)
          : undefined,
      copy: (url) => navigator.clipboard.writeText(url),
    });
    setLinkNote(result === "copied" ? LINK_COPIED_MESSAGE : null);
  }

  const shell =
    "mx-auto flex w-full max-w-md flex-1 flex-col px-5 pt-[max(1.75rem,env(safe-area-inset-top))] pb-[max(1.5rem,env(safe-area-inset-bottom))]";

  const header = <AppHeader note={linkNote} onShare={() => void shareTheApp()} />;

  if (passcode === null) {
    return <main className={shell}>{header}</main>;
  }

  if (!passcode) {
    return (
      <main className={shell}>
        {header}
        <p className="mt-2 text-sm text-white/70">
          Enter the access code to continue.
        </p>
        <form
          className="mt-8"
          onSubmit={(event) => {
            event.preventDefault();
            const value = codeInput.trim();
            if (!value) {
              setError("Enter the access code first.");
              return;
            }
            localStorage.setItem(PASSCODE_KEY, value);
            setPasscode(value);
            setError(null);
          }}
        >
          <input
            type="text"
            inputMode="text"
            autoComplete="off"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            value={codeInput}
            onChange={(event) => setCodeInput(event.target.value)}
            aria-label="Access code"
            className="h-12 w-full border border-white bg-black px-3 text-base text-white outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
          />
          <Button
            type="submit"
            size="lg"
            className="mt-8 h-12 w-full text-base"
          >
            Continue
          </Button>
        </form>
        {error ? (
          <div className="mt-4">
            <ErrorLine message={error} />
          </div>
        ) : null}
      </main>
    );
  }

  return (
    <main className={shell}>
      {header}
      <p className="mt-2 text-sm text-white/70">
        {promptMode
          ? "Type a prompt. Add up to two videos if the people should look and sound like someone."
          : talkMode
            ? "One photo. The person speaks your line."
            : "Two photos. The first becomes the second."}
      </p>

      <div
        role="radiogroup"
        aria-label="Mode"
        className="mt-6 grid grid-cols-3 border border-white"
      >
        {MODE_OPTIONS.map((option, index) => {
          const selected = mode === option.value;
          return (
            <button
              key={option.value}
              type="button"
              role="radio"
              aria-checked={selected}
              disabled={busy}
              onClick={() => chooseMode(option.value)}
              className={cn(
                "h-12 px-1 text-sm disabled:opacity-60",
                index > 0 && "border-l border-white",
                selected ? "bg-white text-black" : "bg-black text-white",
              )}
            >
              {option.label}
            </button>
          );
        })}
      </div>

      {promptMode ? (
        <div className="mt-6">
          <label className="mb-2 block text-sm text-white/70" htmlFor="prompt-video-text">
            Prompt
          </label>
          <textarea
            id="prompt-video-text"
            value={promptText}
            maxLength={PROMPT_MAX_CHARS}
            disabled={busy}
            onChange={(event) => setPromptText(event.target.value)}
            rows={5}
            className="w-full border border-white bg-black px-3 py-2 text-base text-white outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
          />
          <p className="mt-3 text-sm text-white/80">
            {peopleLabel(attachedPromptVideos.length)}
          </p>
          <p className="mt-2 text-sm text-white/60">
            {attachedPromptVideos.length === 0
              ? "No reference videos. Sound and voices are generated from the prompt, so voices are approximate."
              : "Each video is treated as one person. A clip of at least 5 seconds with clear speech can clone that voice. Shorter or silent clips keep the look, and the voice is approximate."}
          </p>
          <div className="mt-4 grid grid-cols-2 gap-3">
            {([0, 1] as const).map((index) => {
              const slot = promptVideos[index];
              return (
                <div key={index} className="border border-white p-2">
                  <p className="mb-2 text-sm text-white/70">Video {index + 1}</p>
                  {slot ? (
                    <video
                      src={slot.previewUrl}
                      controls
                      playsInline
                      className="aspect-[3/4] w-full bg-black object-cover"
                    />
                  ) : (
                    <label className="flex aspect-[3/4] cursor-pointer items-center justify-center border border-white/40 text-sm text-white/70">
                      Add video
                      <input
                        type="file"
                        accept="video/*"
                        disabled={busy}
                        className="sr-only"
                        onChange={(event) => {
                          const file = event.target.files?.[0] ?? null;
                          event.target.value = "";
                          if (file) choosePromptVideo(index, file);
                        }}
                      />
                    </label>
                  )}
                  {slot ? (
                    <button
                      type="button"
                      disabled={busy}
                      className="mt-2 h-11 w-full border border-white text-sm"
                      onClick={() => choosePromptVideo(index, null)}
                    >
                      Remove
                    </button>
                  ) : null}
                </div>
              );
            })}
          </div>
          {attachedPromptVideos.length > 0 ? (
            <label className="mt-4 flex items-start gap-3 text-sm text-white/80">
              <input
                type="checkbox"
                checked={permission}
                disabled={busy}
                onChange={(event) => setPermission(event.target.checked)}
                className="mt-1 h-4 w-4"
              />
              <span>I have permission from the people in these videos</span>
            </label>
          ) : null}
        </div>
      ) : (
      <div
        className={cn("mt-6 flex items-center", talkMode && "mx-auto w-2/3")}
      >
        <CropPhoto
          label="1"
          slot={first}
          crop={showFirstCrop ? firstCrop : null}
          imageSize={firstSize}
          disabled={busy}
          onPick={(file) => choose("first", file)}
          onImageSize={(size) => {
            setFirstSize(size);
            if (talkMode) {
              if (framing === "face") {
                setFirstCrop((current) => current ?? presetCrop("face", size));
              }
            } else if (region) {
              setFirstCrop((current) => current ?? presetCrop(region, size));
            }
          }}
          onCropChange={(crop) => {
            setFirstCrop(crop);
            if (!talkMode && firstSize && secondCrop && secondSize) {
              setSecondCrop(
                withAspect(secondCrop, secondSize, cropAspect(crop, firstSize)),
              );
            }
          }}
        />
        {talkMode ? null : (
          <>
            <div className="h-0.5 w-6 shrink-0 bg-white" aria-hidden="true" />
            <CropPhoto
              label="2"
              slot={second}
              crop={region ? secondCrop : null}
              imageSize={secondSize}
              disabled={busy}
              onPick={(file) => choose("second", file)}
              onImageSize={(size) => {
                setSecondSize(size);
                if (region) {
                  setSecondCrop((current) => {
                    if (current) return current;
                    const aspect =
                      firstCrop && firstSize
                        ? cropAspect(firstCrop, firstSize)
                        : undefined;
                    return presetCrop(region, size, aspect);
                  });
                }
              }}
              onCropChange={(crop) => {
                setSecondCrop(crop);
                if (secondSize && firstCrop && firstSize) {
                  setFirstCrop(
                    withAspect(
                      firstCrop,
                      firstSize,
                      cropAspect(crop, secondSize),
                    ),
                  );
                }
              }}
            />
          </>
        )}
      </div>
      )}

      {talkMode && !promptMode ? (
        <div className="mt-6">
          <p id="framing-label" className="mb-2 text-sm text-white/70">
            Framing
          </p>
          <div
            role="radiogroup"
            aria-labelledby="framing-label"
            className="grid grid-cols-2 border border-white"
          >
            {FRAMING_OPTIONS.map((option, index) => {
              const selected = framing === option.value;
              return (
                <button
                  key={option.value}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  disabled={busy}
                  onClick={() => chooseFraming(option.value)}
                  className={cn(
                    "h-11 text-sm disabled:opacity-60",
                    index === 1 && "border-l border-white",
                    selected ? "bg-white text-black" : "bg-black text-white",
                  )}
                >
                  {option.label}
                </button>
              );
            })}
          </div>
        </div>
      ) : null}

      <div className="mt-6">
        <p id="duration-label" className="mb-2 text-sm text-white/70">
          Video length
        </p>
        <div
          role="radiogroup"
          aria-labelledby="duration-label"
          className="grid grid-cols-2 border border-white"
        >
          {DURATION_OPTIONS.map((option, index) => {
            const selected = duration === option.value;
            const single = estimateTransformUsd({
              duration: option.value,
              audio: hasVoiceLine || talkMode,
              keyframes: false,
            });
            return (
              <button
                key={option.value}
                type="button"
                role="radio"
                aria-checked={selected}
                disabled={busy}
                onClick={() => {
                  setDuration(option.value);
                  localStorage.setItem(DURATION_KEY, option.value);
                }}
                className={cn(
                  "flex h-14 flex-col items-center justify-center text-base leading-tight disabled:opacity-60",
                  index === 1 && "border-l border-white",
                  selected ? "bg-white text-black" : "bg-black text-white",
                )}
              >
                <span>{option.value} seconds</span>
                <span
                  className={cn(
                    "text-xs",
                    selected ? "text-black/60" : "text-white/60",
                  )}
                >
                  {promptMode
                    ? formatUsd(
                        estimatePromptVideoUsd({
                          duration: option.value,
                          videoCount: attachedPromptVideos.length,
                        }).usd,
                      )
                    : smoothOn
                      ? `${KEYFRAME_OUTPUT_SECONDS}s · ${formatUsd(smoothEstimate.usd)}`
                      : formatUsd(single.usd)}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {promptMode && promptEstimate.lengthNote ? (
        <p className="mt-2 text-sm text-white/60">{promptEstimate.lengthNote}</p>
      ) : null}

      {talkMode || promptMode ? null : (
        <div className="mt-6">
          <button
            type="button"
            role="switch"
            aria-checked={smooth}
            disabled={busy}
            onClick={() => {
              const next = !smooth;
              setSmooth(next);
              localStorage.setItem(SMOOTH_KEY, next ? "1" : "0");
            }}
            className={cn(
              "flex h-12 w-full items-center justify-between border border-white px-3 text-base disabled:opacity-60",
              smooth ? "bg-white text-black" : "bg-black text-white",
            )}
          >
            <span>Smooth: {KEYFRAME_TOTAL} keyframes</span>
            <span className="text-sm">{smooth ? "On" : "Off"}</span>
          </button>
          {smooth ? (
            <p className="mt-2 text-xs text-white/50">
              {KEYFRAME_LENGTH_NOTE} {KEYFRAME_INBETWEEN_COUNT} in-between photos
              are made one at a time, then {KEYFRAME_CLIP_COUNT} clips are joined.
              You can switch apps or lock your phone. Morph keeps working, and
              this page shows the video when you come back. A voice line is not
              used, so it is not spoken on every clip.
            </p>
          ) : (
            <p className="mt-2 text-xs text-white/50">
              One clip from photo 1 straight to photo 2.
            </p>
          )}
        </div>
      )}

      {promptMode ? null : (
      <div className="mt-6">
        <div className="mb-2 flex items-baseline justify-between">
          <label htmlFor="voice-line" className="text-sm text-white/70">
            Voice line{" "}
            <span className="text-white/50">
              {talkMode ? "(required)" : "(optional)"}
            </span>
          </label>
          <span
            className={cn(
              "text-xs tabular-nums",
              voiceLineTooLong ? "text-red-300" : "text-white/50",
            )}
            aria-live="polite"
          >
            {voiceLineCount}/{voiceLineMax}
          </span>
        </div>
        <textarea
          id="voice-line"
          rows={2}
          value={voiceLine}
          disabled={busy}
          onChange={(event) => setVoiceLine(event.target.value)}
          placeholder="What should the character say?"
          aria-describedby="voice-line-help"
          className="w-full resize-none border border-white bg-black px-3 py-2 text-base text-white outline-none placeholder:text-white/40 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white disabled:opacity-60"
        />
        <p id="voice-line-help" className="mt-1 text-xs text-white/50">
          {smoothOn
            ? "Voice lines are off while Smooth is on. Turn Smooth off to use this line."
            : voiceLineTooLong
              ? `Too long for a ${duration} second video. Shorten it to ${voiceLineMax} characters.`
              : hasVoiceLine
                ? `The character speaks this line with matching lip movement. Voice adds cost: ${formatUsd(estimateTransformUsd({ duration: "5", audio: true, keyframes: false }).usd)} for 5 seconds, ${formatUsd(estimateTransformUsd({ duration: "10", audio: true, keyframes: false }).usd)} for 10 seconds.`
                : talkMode
                  ? "Type what the person should say."
                  : "Leave empty for a silent clip."}
        </p>
        {(hasVoiceLine || talkMode) && !smoothOn ? (
          <div className="mt-3">
            <p id="voice-label" className="mb-2 text-sm text-white/70">
              Voice
            </p>
            <div
              role="radiogroup"
              aria-labelledby="voice-label"
              className="grid grid-cols-5 border border-white"
            >
              {VOICE_OPTIONS.map((option, index) => {
                const selected = voice === option.value;
                return (
                  <button
                    key={option.value}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    disabled={busy}
                    onClick={() => {
                      setVoice(option.value);
                      localStorage.setItem(VOICE_KEY, option.value);
                    }}
                    className={cn(
                      "h-11 text-sm disabled:opacity-60",
                      index > 0 && "border-l border-white",
                      selected ? "bg-white text-black" : "bg-black text-white",
                    )}
                  >
                    {option.label}
                  </button>
                );
              })}
            </div>
          </div>
        ) : null}
      </div>
      )}

      {promptMode ? (
        <>
          <Button
            type="button"
            size="lg"
            disabled={!canGeneratePrompt}
            className="mt-6 h-12 w-full border-white bg-white text-base text-black"
            onClick={() => void generatePromptVideo()}
          >
            {busy ? "Generating" : "Generate"}
          </Button>
          {!busy ? (
            <p className="mt-3 text-center text-sm text-white/60">
              {!promptText.trim()
                ? "Type a prompt to start."
                : attachedPromptVideos.length > 0 && !permission
                  ? "Confirm permission from the people in the videos."
                  : `${duration}s · ${formatUsd(promptEstimate.usd)}`}
            </p>
          ) : null}
        </>
      ) : talkMode ? (
        <>
          <Button
            type="button"
            size="lg"
            disabled={!canTalk}
            className="mt-6 h-12 w-full border-white bg-white text-base text-black"
            onClick={() => void transform(null)}
          >
            {busy ? "Talking" : "Start talking"}
          </Button>
          {!busy ? (
            <p className="mt-3 text-center text-sm text-white/60">
              {!first
                ? "Add a photo to box 1."
                : !hasVoiceLine
                  ? "Type a voice line to start."
                  : framing === "face"
                    ? "Drag the box to frame the face, or drag a corner to resize."
                    : "The whole photo is used."}
            </p>
          ) : null}
        </>
      ) : (
        <>
          <div className="mt-6 flex flex-col gap-3">
            {REGIONS.map((item) => {
              const selected = region === item;
              return (
                <Button
                  key={item}
                  type="button"
                  size="lg"
                  variant={selected ? "default" : "outline"}
                  aria-pressed={selected}
                  disabled={!ready || busy || voiceBlocks}
                  className={cn(
                    "h-12 w-full border-white text-base",
                    selected ? "bg-white text-black" : "bg-black text-white",
                  )}
                  onClick={() => chooseRegion(item)}
                >
                  {busy && selected
                    ? "Transforming"
                    : selected
                      ? `Start ${REGION_LABELS[item]}`
                      : REGION_LABELS[item]}
                </Button>
              );
            })}
          </div>

          {ready && !busy ? (
            <p className="mt-3 text-center text-sm text-white/60">
              {region
                ? "Drag a box to move it, or drag a corner to resize. Both boxes keep the same shape. Tap the highlighted button again to start."
                : "Choose an area to transform."}
            </p>
          ) : null}

          {!ready && !busy ? (
            <p className="mt-3 text-center text-sm text-white/60">
              Add a photo to both boxes.
            </p>
          ) : null}
        </>
      )}

      {progress ? (
        <div className="mt-5" aria-live="polite">
          <p className="text-sm text-white/80">{progress.message}</p>
          <p className="mt-2 text-xs text-white/50">
            You can leave this page. On an iPhone, a finished notification
            arrives only after you add Morph to your Home Screen (Share, then
            Add to Home Screen) and open it from that icon.
          </p>
          <button
            type="button"
            className="mt-3 text-sm text-white underline"
            onClick={() => void enableAlerts()}
          >
            Notify me when it&apos;s done
          </button>
          {notifyNote ? (
            <p className="mt-2 text-xs text-white/70" role="status">
              {notifyNote}
            </p>
          ) : null}
          <div className="mt-3 h-1 w-full bg-white/20" aria-hidden="true">
            <div
              className="h-full bg-white transition-[width] duration-500"
              style={{
                width: `${Math.max(0, Math.min(100, progress.percent))}%`,
              }}
            />
          </div>
        </div>
      ) : null}

      {error ? (
        <div className="mt-4">
          <ErrorLine message={error} />
          {partialSummary ? (
            <p className="mt-3 text-sm text-white/80">{partialSummary}</p>
          ) : null}
          {partials.length > 0 ? (
            <div className="mt-3 flex flex-col gap-3">
              {partials.some((item) => item.kind === "image") ? (
                <div
                  className="flex gap-2 overflow-x-auto overscroll-x-contain pb-1"
                  aria-label="Finished keyframes"
                >
                  {partials
                    .filter((item) => item.kind === "image")
                    .map((item) => (
                      <div key={item.label} className="w-24 shrink-0 text-left">
                        <button
                          type="button"
                          onClick={() => void savePartial(item, passcode)}
                          className="w-full text-left"
                        >
                          {item.previewUrl ? (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img
                              src={item.previewUrl}
                              alt={item.label}
                              className="aspect-square w-full border border-white object-cover"
                            />
                          ) : null}
                          <span className="mt-1 block text-xs leading-tight text-white/70">
                            {item.label}
                          </span>
                        </button>
                        <button
                          type="button"
                          className="mt-1 text-xs text-white underline"
                          onClick={() => void shareFromUrl(item.downloadUrl, "jpg")}
                        >
                          Share
                        </button>
                      </div>
                    ))}
                </div>
              ) : null}
              {partials
                .filter(
                  (item) => item.kind === "video" && item.label.startsWith("Clip "),
                )
                .map((item) => (
                  <div key={item.label}>
                    <video
                      src={item.url}
                      controls
                      playsInline
                      preload="metadata"
                      className="w-full border border-white bg-black"
                    />
                    <div className="mt-1 flex gap-4 text-sm">
                      <a className="text-white underline" href={item.downloadUrl} download>
                        {item.label}
                      </a>
                      <button
                        type="button"
                        className="text-white underline"
                        onClick={() => void shareFromUrl(item.downloadUrl, "mp4")}
                      >
                        Share
                      </button>
                    </div>
                  </div>
                ))}
              {partials
                .filter((item) => item.label === "Download what finished")
                .map((item) => (
                  <div key={item.label} className="flex flex-col gap-2">
                    <a
                      className={cn(
                        buttonVariants({
                          size: "lg",
                          className: "h-12 w-full text-base",
                        }),
                      )}
                      href={item.downloadUrl}
                      download
                    >
                      Download what finished
                    </a>
                    <button
                      type="button"
                      className={cn(
                        buttonVariants({
                          size: "lg",
                          className: "h-12 w-full text-base",
                        }),
                      )}
                      onClick={() => void shareFromUrl(item.downloadUrl, "mp4")}
                    >
                      Share
                    </button>
                  </div>
                ))}
              {lastFinishedStill(partials) ? (
                <div className="flex flex-col gap-2">
                  <button
                    type="button"
                    disabled={frameBusy}
                    className={cn(
                      buttonVariants({
                        size: "lg",
                        className: "h-12 w-full text-base",
                      }),
                    )}
                    onClick={() => {
                      const still = lastFinishedStill(partials);
                      if (still) void downloadLastFrame(still);
                    }}
                  >
                    {frameBusy ? "Saving the last frame…" : "Download last frame"}
                  </button>
                  <button
                    type="button"
                    disabled={frameBusy}
                    className={cn(
                      buttonVariants({
                        size: "lg",
                        className: "h-12 w-full text-base",
                      }),
                    )}
                    onClick={() => {
                      const still = lastFinishedStill(partials);
                      if (still) void shareLastFrame(still);
                    }}
                  >
                    Share
                  </button>
                </div>
              ) : null}
              {shareNote ? (
                <p className="text-sm text-white/70" role="status">
                  {shareNote}
                </p>
              ) : null}
              {frameError ? (
                <p className="text-sm text-red-300" role="alert">
                  {frameError}
                </p>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}

      {videoUrl && downloadUrl ? (
        <div className="mt-6">
          <video
            key={videoUrl}
            src={videoUrl}
            controls
            playsInline
            autoPlay
            preload="metadata"
            className="w-full border border-white bg-black"
          />
          <div className="mt-3 flex flex-col gap-2">
            <div className="flex flex-col gap-2">
              <a
                className={cn(
                  buttonVariants({
                    size: "lg",
                    className: "h-12 w-full text-base",
                  }),
                )}
                href={downloadUrl}
                download="morph.mp4"
              >
                Save video
              </a>
              <button
                type="button"
                className={cn(
                  buttonVariants({
                    size: "lg",
                    className: "h-12 w-full text-base",
                  }),
                )}
                onClick={() => void shareFromUrl(downloadUrl, "mp4")}
              >
                Share
              </button>
            </div>
            <div className="flex flex-col gap-2">
              <button
                type="button"
                disabled={frameBusy}
                className={cn(
                  buttonVariants({
                    size: "lg",
                    className: "h-12 w-full text-base",
                  }),
                )}
                onClick={() =>
                  void downloadLastFrame({
                    kind: "video",
                    label: "finished video",
                    url: videoUrl,
                    downloadUrl,
                  })
                }
              >
                {frameBusy ? "Saving the last frame…" : "Download last frame"}
              </button>
              <button
                type="button"
                disabled={frameBusy}
                className={cn(
                  buttonVariants({
                    size: "lg",
                    className: "h-12 w-full text-base",
                  }),
                )}
                onClick={() =>
                  void shareLastFrame({
                    kind: "video",
                    label: "finished video",
                    url: videoUrl,
                    downloadUrl,
                  })
                }
              >
                Share
              </button>
            </div>
            {shareNote ? (
              <p className="text-sm text-white/70" role="status">
                {shareNote}
              </p>
            ) : null}
            {frameError && partials.length === 0 ? (
              <p className="text-sm text-red-300" role="alert">
                {frameError}
              </p>
            ) : null}
          </div>
        </div>
      ) : null}
      {scrub ? <div className="h-[42vh]" aria-hidden="true" /> : null}
      {scrub ? (
        <ScrubBar
          timeline={buildTimeline({
            mode: scrub.mode,
            photo1: scrub.photo1,
            photo2: scrub.photo2,
            keyframes: scrub.keyframes,
            clips: scrub.clips,
          })}
        />
      ) : null}
    </main>
  );
}
