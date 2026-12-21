"use client";

import { useEffect, useRef, useState } from "react";
import { seekTimeForLastFrame } from "@/lib/last-frame";
import {
  viewAt,
  type ScrubStop,
  type ScrubTimeline,
  type ScrubView,
} from "@/lib/scrubber";

function tickCaption(label: string): string {
  if (label === "Photo 1") return "Start";
  if (label === "Photo 2") return "End";
  return /Keyframe (\d+)/.exec(label)?.[1] ?? label;
}

export function ScrubBar({ timeline }: { timeline: ScrubTimeline }) {
  const [position, setPosition] = useState(0);
  const view = viewAt(timeline, position);
  const stripRef = useRef<HTMLDivElement>(null);
  const crowded = timeline.stops.length > 8;
  const activeLabel = view.kind === "image" ? view.label : "";

  useEffect(() => {
    if (!crowded) return;
    const strip = stripRef.current;
    const active = strip?.querySelector<HTMLElement>("[data-active='true']");
    if (!strip || !active) return;
    const left = active.offsetLeft - (strip.clientWidth - active.clientWidth) / 2;
    strip.scrollTo({ left: Math.max(0, left), behavior: "smooth" });
  }, [crowded, activeLabel]);

  return (
    <div className="fixed inset-x-0 bottom-0 z-30 border-t border-white bg-black px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
      <style>{`
        .morph-scrub {
          -webkit-appearance: none;
          appearance: none;
          width: 100%;
          height: 44px;
          margin: 0;
          background: transparent;
          touch-action: none;
        }
        .morph-scrub::-webkit-slider-runnable-track {
          height: 4px;
          background: rgba(255, 255, 255, 0.35);
        }
        .morph-scrub::-webkit-slider-thumb {
          -webkit-appearance: none;
          appearance: none;
          height: 28px;
          width: 28px;
          margin-top: -12px;
          border-radius: 999px;
          background: white;
          border: 2px solid black;
        }
        .morph-scrub::-moz-range-track {
          height: 4px;
          background: rgba(255, 255, 255, 0.35);
        }
        .morph-scrub::-moz-range-thumb {
          height: 28px;
          width: 28px;
          border: 2px solid black;
          border-radius: 999px;
          background: white;
        }
      `}</style>
      <div className="mx-auto w-full max-w-md">
        <div className="relative mb-2 aspect-[3/4] max-h-[38vh] w-full overflow-hidden border border-white bg-black">
          <ScrubPreview view={view} />
          {view.kind === "placeholder" ? null : (
            <p className="pointer-events-none absolute bottom-2 left-2 right-2 text-center text-sm text-white">
              {view.label}
            </p>
          )}
        </div>
        {crowded ? (
          <div
            ref={stripRef}
            className="flex gap-1.5 overflow-x-auto overscroll-x-contain pb-1 snap-x snap-mandatory"
            aria-label="Keyframes"
          >
            {timeline.stops.map((stop) => (
              <StripStop
                key={`${stop.label}-${stop.at}`}
                stop={stop}
                active={activeLabel === stop.label}
                onPick={() => setPosition(stop.at)}
              />
            ))}
          </div>
        ) : (
          <div className="relative h-8">
            {timeline.stops.map((stop) => (
              <button
                key={`${stop.label}-${stop.at}`}
                type="button"
                aria-label={stop.image ? stop.label : stop.pending}
                onClick={() => setPosition(stop.at)}
                className="absolute top-0 h-8 w-8 -translate-x-1/2 overflow-hidden border border-white bg-black"
                style={{ left: `${stop.at * 100}%` }}
              >
                {stop.image ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={stop.image} alt="" className="h-full w-full object-cover" />
                ) : (
                  <span className="block h-full w-full bg-white/20" />
                )}
              </button>
            ))}
            {timeline.segments.map((segment) =>
              segment.video ? (
                <span
                  key={segment.label}
                  aria-hidden="true"
                  className="absolute top-3 h-2 w-2 -translate-x-1/2 rounded-full bg-white"
                  style={{ left: `${((segment.start + segment.end) / 2) * 100}%` }}
                />
              ) : null,
            )}
          </div>
        )}
        <input
          className="morph-scrub"
          type="range"
          min={0}
          max={1000}
          step={1}
          value={Math.round(position * 1000)}
          aria-label="Scrub through images made so far"
          aria-valuetext={view.label}
          onInput={(event) =>
            setPosition(Number(event.currentTarget.value) / 1000)
          }
        />
      </div>
    </div>
  );
}

function StripStop({
  stop,
  active,
  onPick,
}: {
  stop: ScrubStop;
  active: boolean;
  onPick: () => void;
}) {
  return (
    <button
      type="button"
      aria-label={stop.image ? stop.label : stop.pending}
      aria-pressed={active}
      data-active={active ? "true" : "false"}
      onClick={onPick}
      className="w-14 shrink-0 snap-start text-left"
    >
      <span
        className={
          active
            ? "block h-14 w-14 overflow-hidden border-2 border-white bg-black"
            : "block h-14 w-14 overflow-hidden border border-white/40 bg-black"
        }
      >
        {stop.image ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={stop.image} alt="" className="h-full w-full object-cover" />
        ) : (
          <span className="block h-full w-full bg-white/20" />
        )}
      </span>
      <span className="mt-0.5 block truncate text-center text-[10px] text-white/70">
        {tickCaption(stop.label)}
      </span>
    </button>
  );
}

function ScrubPreview({ view }: { view: ScrubView }) {
  if (view.kind === "image") {
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img src={view.url} alt={view.label} className="h-full w-full object-contain" />
    );
  }
  if (view.kind === "placeholder") {
    return (
      <div className="flex h-full w-full items-center justify-center bg-white/10 px-6 text-center text-base text-white/50">
        {view.label}
      </div>
    );
  }
  return <ClipFrame url={view.url} ratio={view.ratio} />;
}

function ClipFrame({ url, ratio }: { url: string; ratio: number }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const loaded = useRef("");

  useEffect(() => {
    const video = videoRef.current;
    const canvas = canvasRef.current;
    if (!video || !canvas) return;
    let cancelled = false;

    const draw = () => {
      if (cancelled || video.videoWidth < 2) return;
      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;
      canvas.getContext("2d")?.drawImage(video, 0, 0, canvas.width, canvas.height);
    };

    const seek = () => {
      if (cancelled || !Number.isFinite(video.duration) || video.duration <= 0) return;
      const time = ratio * seekTimeForLastFrame(video.duration);
      if (Math.abs(video.currentTime - time) < 0.02) {
        draw();
        return;
      }
      const onSeeked = () => {
        video.removeEventListener("seeked", onSeeked);
        draw();
      };
      video.addEventListener("seeked", onSeeked);
      video.currentTime = time;
    };

    if (loaded.current !== url) {
      loaded.current = url;
      const onReady = () => {
        video.removeEventListener("loadeddata", onReady);
        seek();
      };
      video.addEventListener("loadeddata", onReady);
      video.src = url;
    } else {
      seek();
    }

    return () => {
      cancelled = true;
    };
  }, [url, ratio]);

  return (
    <>
      <video
        ref={videoRef}
        muted
        playsInline
        preload="auto"
        crossOrigin="anonymous"
        className="pointer-events-none absolute h-px w-px opacity-0"
      />
      <canvas ref={canvasRef} className="h-full w-full object-contain" />
    </>
  );
}
