"use client";

import { useEffect, useRef, useState, type PointerEvent } from "react";
import { cn } from "@/lib/utils";
import {
  moveCrop,
  resizeCrop,
  type Corner,
  type NormCrop,
} from "@/lib/regions";

type Slot = {
  file: File;
  previewUrl: string;
};

type DragState =
  | { kind: "move"; startX: number; startY: number; crop: NormCrop }
  | { kind: "resize"; corner: Corner };

const CORNERS: Corner[] = ["nw", "ne", "sw", "se"];

const CORNER_CLASS: Record<Corner, string> = {
  nw: "top-0 left-0 cursor-nwse-resize",
  ne: "top-0 right-0 cursor-nesw-resize",
  sw: "bottom-0 left-0 cursor-nesw-resize",
  se: "right-0 bottom-0 cursor-nwse-resize",
};

/**
 * One photo box. Empty, it opens the gallery. With a photo, it shows the whole
 * photo (letterboxed, never cropped by CSS) and, when a region is selected, a
 * crop box the user can drag and resize with a finger.
 */
export function CropPhoto({
  label,
  slot,
  crop,
  imageSize,
  disabled,
  onPick,
  onImageSize,
  onCropChange,
}: {
  label: "1" | "2";
  slot: Slot | null;
  crop: NormCrop | null;
  imageSize: { width: number; height: number } | null;
  disabled: boolean;
  onPick: (file: File | undefined) => void;
  onImageSize: (size: { width: number; height: number }) => void;
  onCropChange: (crop: NormCrop) => void;
}) {
  const frameRef = useRef<HTMLDivElement>(null);
  const [frame, setFrame] = useState({ width: 0, height: 0 });
  const drag = useRef<DragState | null>(null);

  useEffect(() => {
    const node = frameRef.current;
    if (!node) return;
    const update = () =>
      setFrame({ width: node.clientWidth, height: node.clientHeight });
    update();
    const observer = new ResizeObserver(update);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  // Where the photo is actually drawn inside the square frame (object-contain).
  let drawn = { left: 0, top: 0, width: 0, height: 0 };
  if (imageSize && frame.width && frame.height) {
    const scale = Math.min(
      frame.width / imageSize.width,
      frame.height / imageSize.height,
    );
    const width = imageSize.width * scale;
    const height = imageSize.height * scale;
    drawn = {
      left: (frame.width - width) / 2,
      top: (frame.height - height) / 2,
      width,
      height,
    };
  }

  function toNorm(event: PointerEvent<HTMLElement>) {
    const node = frameRef.current;
    if (!node || !drawn.width || !drawn.height) return null;
    const rect = node.getBoundingClientRect();
    return {
      x: (event.clientX - rect.left - drawn.left) / drawn.width,
      y: (event.clientY - rect.top - drawn.top) / drawn.height,
    };
  }

  function startDrag(event: PointerEvent<HTMLElement>, state: DragState) {
    if (disabled || !crop) return;
    event.preventDefault();
    event.stopPropagation();
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
    drag.current = state;
  }

  function onPointerMove(event: PointerEvent<HTMLElement>) {
    const state = drag.current;
    if (!state || !crop || !imageSize) return;
    const point = toNorm(event);
    if (!point) return;
    if (state.kind === "move") {
      onCropChange(moveCrop(state.crop, point.x - state.startX, point.y - state.startY));
    } else {
      onCropChange(resizeCrop(crop, state.corner, point.x, point.y, imageSize));
    }
  }

  function endDrag() {
    drag.current = null;
  }

  const showCrop = Boolean(slot && crop && drawn.width && drawn.height);

  return (
    <div
      ref={frameRef}
      className={cn(
        "relative aspect-square min-w-0 flex-1 overflow-hidden border border-white bg-black",
        disabled && "opacity-70",
      )}
    >
      <label
        className={cn(
          "absolute inset-0 block cursor-pointer",
          "has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:-outline-offset-2 has-[:focus-visible]:outline-white",
          disabled && "pointer-events-none",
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
            draggable={false}
            className="absolute inset-0 h-full w-full object-contain"
            onLoad={(event) => {
              const img = event.currentTarget;
              if (img.naturalWidth && img.naturalHeight) {
                onImageSize({ width: img.naturalWidth, height: img.naturalHeight });
              }
            }}
          />
        ) : null}
      </label>

      <span
        className={
          slot
            ? "pointer-events-none absolute top-2 left-2 z-20 flex size-7 items-center justify-center border border-white bg-black text-sm"
            : "pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-2"
        }
      >
        <span className={slot ? "leading-none" : "text-5xl leading-none"}>{label}</span>
        {slot ? null : (
          <span className="text-xs tracking-wide text-white/70">Tap</span>
        )}
      </span>

      {showCrop && crop ? (
        <div
          className="pointer-events-none absolute z-10"
          style={{
            left: drawn.left,
            top: drawn.top,
            width: drawn.width,
            height: drawn.height,
          }}
        >
          <div
            role="presentation"
            className="pointer-events-auto absolute touch-none border-2 border-white shadow-[0_0_0_9999px_rgba(0,0,0,0.55)]"
            style={{
              left: `${crop.x * 100}%`,
              top: `${crop.y * 100}%`,
              width: `${crop.w * 100}%`,
              height: `${crop.h * 100}%`,
            }}
            onPointerDown={(event) => {
              const point = toNorm(event);
              if (!point) return;
              startDrag(event, {
                kind: "move",
                startX: point.x,
                startY: point.y,
                crop,
              });
            }}
            onPointerMove={onPointerMove}
            onPointerUp={endDrag}
            onPointerCancel={endDrag}
          >
            {CORNERS.map((corner) => (
              <span
                key={corner}
                aria-hidden="true"
                className={cn(
                  "absolute size-6 touch-none border-2 border-black bg-white",
                  CORNER_CLASS[corner],
                )}
                onPointerDown={(event) => startDrag(event, { kind: "resize", corner })}
                onPointerMove={onPointerMove}
                onPointerUp={endDrag}
                onPointerCancel={endDrag}
              />
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}
