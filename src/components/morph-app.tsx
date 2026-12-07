"use client";

import { useEffect, useRef, useState } from "react";
import { Button, buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import {
  isNoResponseNetworkError,
  reachServerMessage,
  waitForHealth,
} from "@/lib/wake-server";
import { CropPhoto } from "@/components/crop-photo";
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
  isMorphDuration,
  type MorphDuration,
} from "@/lib/morph";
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
const DURATION_KEY = "morph-duration";

const VOICE_KEY = "morph-voice";

/** Kling 3.0 Pro on fal: $0.112/s without audio, $0.168/s with audio (read 2026-12-07). */
const DURATION_OPTIONS: { value: MorphDuration; silent: string; voiced: string }[] = [
  { value: "5", silent: "about $0.56", voiced: "about $0.84" },
  { value: "10", silent: "about $1.12", voiced: "about $1.68" },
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
  const [duration, setDuration] = useState<MorphDuration>(DEFAULT_MORPH_DURATION);
  const [voiceLine, setVoiceLine] = useState("");
  const [voice, setVoice] = useState<VoiceOption>(DEFAULT_VOICE);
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
  }, []);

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

  async function transform(chosen: Region) {
    if (!first || !second || busy) return;
    setBusy(true);
    setError(null);
    setVideoUrl(null);
    setDownloadUrl(null);
    setProgress({ message: "Waking up the server…", percent: 4 });

    const post = () => {
      const body = new FormData();
      body.set("image1", first.file);
      body.set("image2", second.file);
      body.set("region", chosen);
      body.set("duration", duration);
      const line = normalizeVoiceLine(voiceLine);
      if (line) {
        body.set("voiceLine", line);
        body.set("voice", voice);
      }
      if (firstCrop) body.set("crop1", JSON.stringify(firstCrop));
      if (secondCrop) body.set("crop2", JSON.stringify(secondCrop));
      return fetch("/api/transform", {
        method: "POST",
        body,
        cache: "no-store",
        headers: passcode ? { "X-Morph-Passcode": passcode } : undefined,
      });
    };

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
        setProgress({ message: "Uploading both photos", percent: 8 });
        try {
          response = await post();
        } catch (error) {
          if (!isNoResponseNetworkError(error) || retriesLeft === 0) throw error;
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
      if (!reader) throw new Error("The transformation failed. Try again in a moment.");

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

  const ready = Boolean(first && second);
  const voiceLineCount = voiceLineLength(normalizeVoiceLine(voiceLine));
  const voiceLineMax = VOICE_LINE_LIMITS[duration];
  const voiceLineTooLong = voiceLineCount > voiceLineMax;
  const hasVoiceLine = voiceLineCount > 0;

  const shell =
    "mx-auto flex w-full max-w-md flex-1 flex-col px-5 pt-[max(1.75rem,env(safe-area-inset-top))] pb-[max(1.5rem,env(safe-area-inset-bottom))]";

  if (passcode === null) {
    return (
      <main className={shell}>
        <h1 className="text-2xl font-semibold tracking-tight">Morph</h1>
      </main>
    );
  }

  if (!passcode) {
    return (
      <main className={shell}>
        <h1 className="text-2xl font-semibold tracking-tight">Morph</h1>
        <p className="mt-2 text-sm text-white/70">Enter the access code to continue.</p>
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
          <Button type="submit" size="lg" className="mt-8 h-12 w-full text-base">
            Continue
          </Button>
        </form>
        {error ? (
          <p className="mt-4 text-sm text-red-300" role="alert">
            {error}
          </p>
        ) : null}
      </main>
    );
  }

  return (
    <main className={shell}>
      <h1 className="text-2xl font-semibold tracking-tight">Morph</h1>
      <p className="mt-2 text-sm text-white/70">
        Two photos. The first becomes the second.
      </p>

      <div className="mt-8 flex items-center">
        <CropPhoto
          label="1"
          slot={first}
          crop={region ? firstCrop : null}
          imageSize={firstSize}
          disabled={busy}
          onPick={(file) => choose("first", file)}
          onImageSize={(size) => {
            setFirstSize(size);
            if (region) {
              setFirstCrop((current) => current ?? presetCrop(region, size));
            }
          }}
          onCropChange={(crop) => {
            setFirstCrop(crop);
            if (firstSize && secondCrop && secondSize) {
              setSecondCrop(withAspect(secondCrop, secondSize, cropAspect(crop, firstSize)));
            }
          }}
        />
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
                  firstCrop && firstSize ? cropAspect(firstCrop, firstSize) : undefined;
                return presetCrop(region, size, aspect);
              });
            }
          }}
          onCropChange={(crop) => {
            setSecondCrop(crop);
            if (secondSize && firstCrop && firstSize) {
              setFirstCrop(withAspect(firstCrop, firstSize, cropAspect(crop, secondSize)));
            }
          }}
        />
      </div>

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
                <span className={cn("text-xs", selected ? "text-black/60" : "text-white/60")}>
                  {hasVoiceLine ? option.voiced : option.silent}
                </span>
              </button>
            );
          })}
        </div>
      </div>


      <div className="mt-6">
        <div className="mb-2 flex items-baseline justify-between">
          <label htmlFor="voice-line" className="text-sm text-white/70">
            Voice line <span className="text-white/50">(optional)</span>
          </label>
          <span
            className={cn("text-xs tabular-nums", voiceLineTooLong ? "text-red-300" : "text-white/50")}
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
          {voiceLineTooLong
            ? `Too long for a ${duration} second video. Shorten it to ${voiceLineMax} characters.`
            : hasVoiceLine
              ? `The character speaks this line with matching lip movement. Voice adds cost: about $0.84 for 5 seconds, $1.68 for 10 seconds.`
              : "Leave empty for a silent clip."}
        </p>
        {hasVoiceLine ? (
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
              disabled={!ready || busy || voiceLineTooLong}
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

      {progress ? (
        <div className="mt-5" aria-live="polite">
          <p className="text-sm text-white/80">{progress.message}</p>
          <div className="mt-3 h-1 w-full bg-white/20" aria-hidden="true">
            <div
              className="h-full bg-white transition-[width] duration-500"
              style={{ width: `${Math.max(0, Math.min(100, progress.percent))}%` }}
            />
          </div>
        </div>
      ) : null}

      {error ? (
        <p className="mt-4 text-sm text-red-300" role="alert">
          {error}
        </p>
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
          <a
            className={cn(
              buttonVariants({
                size: "lg",
                className: "mt-3 h-12 w-full text-base",
              }),
            )}
            href={downloadUrl}
            download="morph.mp4"
          >
            Save video
          </a>
        </div>
      ) : null}
    </main>
  );
}
