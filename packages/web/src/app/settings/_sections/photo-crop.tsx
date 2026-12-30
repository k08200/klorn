"use client";

import { type PointerEvent, useEffect, useId, useRef, useState } from "react";
import Button from "../../../components/ui/button";
import { useT } from "../../../lib/i18n";
import { drawPhoto } from "../../../lib/photo-encode";
import { dragCrop, PHOTO_MAX_ZOOM, type PhotoCrop, startCrop } from "../../../lib/profile-photo";

const PREVIEW_PX = 192;

/**
 * Pick the square of a photo: drag it, or use the three sliders (the same
 * thing for a keyboard or a screen reader).
 */
export function PhotoCropper({
  picture,
  busy,
  onSave,
  onCancel,
}: {
  picture: ImageBitmap;
  busy: boolean;
  onSave: (crop: PhotoCrop) => void;
  onCancel: () => void;
}) {
  const { t } = useT();
  const titleId = useId();
  const canvas = useRef<HTMLCanvasElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const last = useRef<{ x: number; y: number } | null>(null);
  const [crop, setCrop] = useState(() => startCrop(picture.width, picture.height));

  useEffect(() => {
    // Twice the size on screen, so it stays sharp on a dense display.
    if (canvas.current) drawPhoto(canvas.current, picture, crop, PREVIEW_PX * 2);
  }, [picture, crop]);
  // The buttons that opened this are gone: focus goes to what replaced them.
  useEffect(() => title.current?.focus(), []);

  const drag = (event: PointerEvent<HTMLCanvasElement>) => {
    if (!last.current) return;
    const { x, y } = last.current;
    last.current = { x: event.clientX, y: event.clientY };
    const box = event.currentTarget.clientWidth;
    const by = { dx: event.clientX - x, dy: event.clientY - y, box };
    setCrop((now) => dragCrop(picture.width, picture.height, now, by));
  };

  const slider = (key: keyof PhotoCrop, min: number, max: number) => (
    <label className="block text-role-label text-ink-2">
      {t(`settings.photo.crop.${key}`)}
      <input
        type="range"
        min={min}
        max={max}
        step={0.01}
        value={crop[key]}
        aria-valuetext={`${Math.round(crop[key] * 100)}%`}
        onChange={(event) => {
          const value = Number(event.target.value);
          setCrop((now) => ({ ...now, [key]: value }));
        }}
        className="focus-ring block h-9 w-full cursor-pointer accent-accent-solid pointer-coarse:h-11"
      />
    </label>
  );

  return (
    <section aria-labelledby={titleId} data-testid="photo-crop">
      <h3 id={titleId} ref={title} tabIndex={-1} className="text-role-label text-ink outline-none">
        {t("settings.photo.crop.title")}
      </h3>
      <div className="mt-3 flex flex-col items-center gap-5 sm:flex-row sm:items-start">
        {/* A pointer shortcut for the sliders beside it, which carry the names. */}
        <div aria-hidden="true" className="shrink-0">
          <canvas
            ref={canvas}
            onPointerDown={(event) => {
              last.current = { x: event.clientX, y: event.clientY };
              event.currentTarget.setPointerCapture(event.pointerId);
            }}
            onPointerMove={drag}
            onPointerUp={() => {
              last.current = null;
            }}
            onPointerCancel={() => {
              last.current = null;
            }}
            style={{ width: PREVIEW_PX, height: PREVIEW_PX }}
            className="block cursor-grab touch-none rounded-full border border-hairline-control active:cursor-grabbing"
          />
        </div>
        <div className="w-full space-y-2 sm:max-w-xs">
          {slider("zoom", 1, PHOTO_MAX_ZOOM)}
          {slider("across", 0, 1)}
          {slider("down", 0, 1)}
          <div className="flex flex-wrap gap-2 pt-2">
            <Button loading={busy} onClick={() => onSave(crop)}>
              {t("settings.photo.crop.save")}
            </Button>
            <Button variant="secondary" disabled={busy} onClick={onCancel}>
              {t("settings.photo.crop.cancel")}
            </Button>
          </div>
        </div>
      </div>
    </section>
  );
}
