"use client";

import type { SenderPhotosResponse } from "@klorn/contract";
import { useCallback, useEffect, useSyncExternalStore } from "react";
import { apiFetch } from "./api";
import { useAuth } from "./auth";
import { profilePhotosOn } from "./profile-photo";
import { createSenderPhotoStore, SENDER_PHOTO_TTL_MS } from "./sender-photos";

const store = createSenderPhotoStore((body) =>
  apiFetch<SenderPhotosResponse>("/api/profile-photo/senders", {
    method: "POST",
    body: JSON.stringify(body),
  }),
);
/** Whose photos the store holds: another account starts empty. */
let heldFor: string | null = null;

export function forgetSenderPhotos(): void {
  store.clear();
}

/** The photo of this mail's sender as a `data:` URL, or null: show the initials. */
export function useSenderPhoto(emailId: string | null | undefined): string | null {
  const { user } = useAuth();
  const userId = profilePhotosOn(user) ? (user?.id ?? null) : null;
  const wanted = userId && emailId ? emailId : null;
  useEffect(() => {
    if (!wanted) return;
    if (heldFor !== userId) {
      heldFor = userId;
      store.clear();
    }
    store.want(wanted);
    const again = setInterval(() => store.want(wanted), SENDER_PHOTO_TTL_MS);
    return () => clearInterval(again);
  }, [wanted, userId]);
  const read = useCallback(
    () => (wanted && heldFor === userId ? store.read(wanted) : null),
    [wanted, userId],
  );
  return useSyncExternalStore(store.subscribe, read, () => null);
}
