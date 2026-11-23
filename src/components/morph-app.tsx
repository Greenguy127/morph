"use client";

import { useEffect, useRef, useState } from "react";
import { Button, buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import {
  isNoResponseNetworkError,
  reachServerMessage,
  waitForHealth,
} from "@/lib/wake-server";

const PASSCODE_KEY = "morph-passcode";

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

function PhotoBox({
  label,
  slot,
  disabled,
  onPick,
}: {
  label: "1" | "2";
  slot: Slot | null;
  disabled: boolean;
  onPick: (file: File | undefined) => void;
}) {
  return (
    <label
      className={cn(
        "relative block aspect-square min-w-0 flex-1 cursor-pointer border border-white bg-black",
        "has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-white",
        disabled && "pointer-events-none opacity-70",
      )}
    >
      <input
        type="file"
        accept="image/*"
        disabled={disabled}
        aria-label={`Choose photo ${label}`}
        className="sr-only"
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.currentTarget.value = "";
          onPick(file);
        }}
      />
      {slot ? (
        // Local photo previews are object URLs, which next/image does not load.
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={slot.previewUrl}
          alt=""
          className="absolute inset-0 h-full w-full object-cover"
        />
      ) : null}
      <span
        className={
          slot
            ? "absolute top-2 left-2 flex size-7 items-center justify-center border border-white bg-black text-sm"
            : "absolute inset-0 flex flex-col items-center justify-center gap-2"
        }
      >
        <span className={slot ? "leading-none" : "text-5xl leading-none"}>
          {label}
        </span>
        {slot ? null : (
          <span className="text-xs tracking-wide text-white/70">Tap</span>
        )}
      </span>
    </label>
  );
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
  const latest = useRef({ first, second });

  useEffect(() => {
    setPasscode(localStorage.getItem(PASSCODE_KEY) ?? "");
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
  }

  async function transform() {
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
        Two photos. Ten seconds. The first becomes the second.
      </p>

      <div className="mt-10 flex items-center">
        <PhotoBox
          label="1"
          slot={first}
          disabled={busy}
          onPick={(file) => choose("first", file)}
        />
        <div className="h-0.5 w-10 shrink-0 bg-white" aria-hidden="true" />
        <PhotoBox
          label="2"
          slot={second}
          disabled={busy}
          onPick={(file) => choose("second", file)}
        />
      </div>

      <Button
        type="button"
        size="lg"
        className="mt-8 h-12 w-full text-base"
        disabled={!ready || busy}
        onClick={() => {
          void transform();
        }}
      >
        {busy ? "Transforming" : "Transform"}
      </Button>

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
