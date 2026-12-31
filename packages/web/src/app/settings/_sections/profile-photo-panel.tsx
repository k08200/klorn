"use client";

import type { PhotoSharingWire, ProfilePhotoResponse } from "@klorn/contract";
import { type ChangeEvent, useCallback, useEffect, useId, useRef, useState } from "react";
import Button from "../../../components/ui/button";
import { MonogramAvatar } from "../../../components/ui/monogram-avatar";
import { apiFetch } from "../../../lib/api";
import { useAuth } from "../../../lib/auth";
import { useT } from "../../../lib/i18n";
import { decodePhoto, encodePhoto } from "../../../lib/photo-encode";
import {
  type PhotoCrop,
  photoErrorKey,
  profilePhotosOn,
  SHARING_KEYS,
} from "../../../lib/profile-photo";
import { captureClientError } from "../../../lib/sentry";
import { forgetSenderPhotos } from "../../../lib/use-sender-photo";
import { LoadFailed } from "./org/load-failed";
import { apiErrorCode } from "./org/model";
import { PhotoCropper } from "./photo-crop";
import { PANEL, SECTION_TITLE } from "./shared";

const PATH = "/api/profile-photo";

/** Profile photo and who sees it; nothing outside a company on the team plan. */
export function ProfilePhotoPanel() {
  const { user } = useAuth();
  return profilePhotosOn(user) ? <PhotoPanel name={user?.name || user?.email || ""} /> : null;
}

function PhotoPanel({ name }: { name: string }) {
  const { t } = useT();
  const titleId = useId();
  const file = useRef<HTMLInputElement>(null);
  const [view, setView] = useState<ProfilePhotoResponse | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [picture, setPicture] = useState<ImageBitmap | null>(null);
  const [busy, setBusy] = useState(false);
  // The choice being saved: marked at once, taken back if the server refuses it.
  const [choosing, setChoosing] = useState<PhotoSharingWire | null>(null);
  const [errorKey, setErrorKey] = useState<string | null>(null);
  const [doneKey, setDoneKey] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setView(await apiFetch<ProfilePhotoResponse>(PATH));
      setLoadFailed(false);
    } catch (err) {
      captureClientError(err, { scope: "profile-photo.load" });
      setLoadFailed(true);
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  /** One change at a time; the answer is the new state, so the screen never guesses. */
  const change = async (work: () => Promise<ProfilePhotoResponse>, done: string) => {
    setBusy(true);
    setErrorKey(null);
    setDoneKey(null);
    try {
      setView(await work());
      forgetSenderPhotos();
      setPicture(null);
      setDoneKey(done);
    } catch (err) {
      const code = apiErrorCode(err);
      if (code === null) captureClientError(err, { scope: "profile-photo.change" });
      setErrorKey(photoErrorKey(code));
      // The company's limit moved meanwhile: show what can be chosen now.
      if (code?.startsWith("SHARING_") || code === "COMPANY_PLAN_REQUIRED") {
        setPicture(null);
        void load();
      }
    } finally {
      setChoosing(null);
      setBusy(false);
    }
  };

  const pick = async (event: ChangeEvent<HTMLInputElement>) => {
    const picked = event.target.files?.[0];
    // The same file can be picked again after a cancel.
    event.target.value = "";
    if (!picked) return;
    setErrorKey(null);
    setDoneKey(null);
    try {
      setPicture(await decodePhoto(picked));
    } catch {
      setErrorKey("settings.photo.error.unreadable");
    }
  };

  const save = (crop: PhotoCrop) => {
    if (!picture) return;
    void change(async () => {
      const body = await encodePhoto(picture, crop);
      return apiFetch<ProfilePhotoResponse>(PATH, {
        method: "PUT",
        body,
        headers: { "Content-Type": body.type },
      });
    }, "settings.photo.saved");
  };

  const share = (sharing: PhotoSharingWire) => {
    if (busy) return;
    setChoosing(sharing);
    void change(
      () =>
        apiFetch<ProfilePhotoResponse>(`${PATH}/sharing`, {
          method: "PATCH",
          body: JSON.stringify({ sharing }),
        }),
      "settings.photo.sharingSaved",
    );
  };

  // Without a company on the team plan a photo from before can only be removed.
  const company = view?.sharing.company ?? null;

  return (
    <section className="mb-8" aria-labelledby={titleId}>
      <h2 id={titleId} className={SECTION_TITLE}>
        {t("settings.photo.title")}
      </h2>
      <div className={`${PANEL} space-y-5 p-5`} data-testid="profile-photo">
        {loadFailed && <LoadFailed onRetry={() => void load()} />}
        {!view && !loadFailed && (
          <p role="status" className="text-role-body text-ink-3">
            {t("settings.photo.loading")}
          </p>
        )}
        {view && (
          <>
            {/* Not shown while cropping: the picker's own buttons are the only ones. */}
            {picture ? (
              <PhotoCropper
                picture={picture}
                busy={busy}
                onSave={save}
                onCancel={() => setPicture(null)}
              />
            ) : (
              <div className="flex flex-wrap items-center gap-4">
                <OwnPhoto name={name} view={view} />
                <div className="min-w-0 flex-1 basis-56 space-y-2">
                  <p className="text-role-body text-ink-2">
                    {t(
                      !company
                        ? view.hasPhoto
                          ? "settings.photo.noPlan"
                          : "settings.photo.planOnly"
                        : view.hasPhoto
                          ? "settings.photo.intro"
                          : "settings.photo.none",
                    )}
                  </p>
                  <div className="flex flex-wrap gap-2">
                    {company && (
                      <Button
                        variant={view.hasPhoto ? "secondary" : "primary"}
                        disabled={busy}
                        onClick={() => file.current?.click()}
                      >
                        {t(view.hasPhoto ? "settings.photo.replace" : "settings.photo.choose")}
                      </Button>
                    )}
                    {view.hasPhoto && (
                      <Button
                        variant="danger"
                        disabled={busy}
                        onClick={() =>
                          void change(
                            () => apiFetch<ProfilePhotoResponse>(PATH, { method: "DELETE" }),
                            "settings.photo.removed",
                          )
                        }
                      >
                        {t("settings.photo.remove")}
                      </Button>
                    )}
                  </div>
                </div>
              </div>
            )}
            <input
              ref={file}
              type="file"
              accept="image/*"
              hidden
              data-testid="photo-file"
              onChange={(event) => void pick(event)}
            />
            {company && <Sharing view={view} choosing={choosing} onChange={share} />}
            {company && view.addresses.length > 0 && (
              <p className="text-role-caption text-ink-2 [overflow-wrap:anywhere]">
                {t("settings.photo.addresses", { addresses: view.addresses.join(", ") })}
              </p>
            )}
          </>
        )}
        <p role="status" className="text-role-caption text-ink-2 empty:hidden">
          {doneKey && t(doneKey)}
        </p>
        {errorKey && (
          <p role="alert" className="text-role-label text-state-danger-ink">
            {t(errorKey)}
          </p>
        )}
      </div>
    </section>
  );
}

function OwnPhoto({ name, view }: { name: string; view: ProfilePhotoResponse }) {
  const { t } = useT();
  if (!view.image) {
    return (
      <span className="flex size-16 shrink-0 items-center justify-center">
        <MonogramAvatar name={name} size={34} className="scale-[1.88]" />
      </span>
    );
  }
  return (
    // biome-ignore lint/performance/noImgElement: a data URL has nothing for next/image to optimize
    <img
      src={view.image}
      alt={t("settings.photo.alt")}
      width={64}
      height={64}
      className="size-16 shrink-0 rounded-full border border-hairline object-cover"
    />
  );
}

function Sharing({
  view,
  choosing,
  onChange,
}: {
  view: ProfilePhotoResponse;
  choosing: PhotoSharingWire | null;
  onChange: (sharing: PhotoSharingWire) => void;
}) {
  const { t } = useT();
  const name = useId();
  const { current, options, company } = view.sharing;
  const words = { company: company?.name ?? "" };
  return (
    // Never disabled while saving: that would drop the keyboard focus.
    <fieldset aria-busy={choosing !== null} className="space-y-1">
      <legend className="text-role-label font-semibold text-ink">
        {t("settings.photo.sharing.title")}
      </legend>
      {options.map((option) => (
        <label
          key={option}
          className="flex min-h-11 cursor-pointer items-start gap-3 rounded-control px-2 py-2 hover:bg-hover"
        >
          <input
            type="radio"
            name={name}
            value={option}
            checked={(choosing ?? current) === option}
            onChange={() => onChange(option)}
            className="focus-ring mt-0.5 size-4 shrink-0 accent-accent-solid"
          />
          <span className="min-w-0">
            <span className="block text-role-body text-ink [overflow-wrap:anywhere]">
              {t(SHARING_KEYS[option].label, words)}
            </span>
            <span className="block text-role-caption text-ink-2">
              {t(SHARING_KEYS[option].hint, words)}
            </span>
          </span>
        </label>
      ))}
      {company && company.limit !== "KLORN" && (
        <p className="px-2 text-role-caption text-ink-2 [overflow-wrap:anywhere]">
          {t(
            company.limit === "NONE" ? "settings.photo.limit.none" : "settings.photo.limit.company",
            words,
          )}
        </p>
      )}
    </fieldset>
  );
}
