/**
 * Mail the user started writing and chose to keep ("임시저장"), on THIS device
 * only. Sealed with the same device-only AES-GCM key as the offline cache
 * (platform/cache-crypto.ts), so a backup or a copied Preferences file holds
 * nothing readable; sign-out deletes the drafts and the key
 * (auth/session.tsx). One new mail plus one reply per mail, at most
 * MAX_DRAFTS, each kept DRAFT_TTL_MS. Nothing here ever sends: a restored draft
 * opens the composer, and sending still goes through the confirm sheet.
 *
 * A tiny external store for useSyncExternalStore (same shape as
 * hidden-store.ts). Fail closed: without a key nothing is saved.
 */
import { useSyncExternalStore } from "react";
import { cacheKey, openCache, sealCache } from "../../platform/cache-crypto";
import { kv } from "../../platform/kv";
import type { OutgoingMail } from "./compose";

const KEY = "klorn-compose-drafts-v1";
export const MAX_DRAFTS = 20;
export const DRAFT_TTL_MS = 30 * 24 * 60 * 60 * 1000;

export interface ComposeDraft {
  /** "new" for a new mail, "reply:<emailId>" for a reply. */
  key: string;
  kind: "new" | "reply";
  emailId?: string;
  to: string;
  subject: string;
  body: string;
  /** Cc / Bcc as typed (COMPOSE_V2); absent on drafts kept before it. */
  cc?: string;
  bcc?: string;
  /** The account a new mail leaves from (InboxOption id; null = primary). */
  fromId: string | null;
  savedAt: number;
}

export const NEW_DRAFT_KEY = "new";
export const replyDraftKey = (emailId: string) => `reply:${emailId}`;

let drafts: ComposeDraft[] = [];
let loaded = false;
const listeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) listener();
}

function isDraft(value: unknown): value is ComposeDraft {
  if (!value || typeof value !== "object") return false;
  const d = value as Record<string, unknown>;
  return (
    typeof d.key === "string" &&
    (d.kind === "new" || d.kind === "reply") &&
    typeof d.to === "string" &&
    typeof d.subject === "string" &&
    typeof d.body === "string" &&
    typeof d.savedAt === "number" &&
    (d.emailId === undefined || typeof d.emailId === "string") &&
    (d.cc === undefined || typeof d.cc === "string") &&
    (d.bcc === undefined || typeof d.bcc === "string") &&
    (d.fromId === null || typeof d.fromId === "string")
  );
}

/** Newest first, live entries only, capped. Pure. */
export function pruneDrafts(list: readonly ComposeDraft[], now: number): ComposeDraft[] {
  const seen = new Set<string>();
  return [...list]
    .filter((d) => now - d.savedAt <= DRAFT_TTL_MS)
    .sort((a, b) => b.savedAt - a.savedAt)
    .filter((d) => (seen.has(d.key) ? false : (seen.add(d.key), true)))
    .slice(0, MAX_DRAFTS);
}

async function persist(): Promise<void> {
  try {
    const key = await cacheKey();
    if (!key) return;
    if (drafts.length === 0) {
      await kv.removeItem(KEY);
      return;
    }
    await kv.setItem(KEY, await sealCache(JSON.stringify(drafts), key));
  } catch {
    // A draft is a convenience; the composer keeps its text either way.
  }
}

export async function loadDrafts(): Promise<void> {
  if (loaded) return;
  loaded = true;
  try {
    const stored = await kv.getItem(KEY);
    if (!stored) return;
    const key = await cacheKey();
    if (!key) return;
    const plain = await openCache(stored, key);
    if (plain === null) {
      // A key lost to a restore or a sign-out: the bytes can never open again.
      await kv.removeItem(KEY);
      return;
    }
    const parsed: unknown = JSON.parse(plain);
    const restored = Array.isArray(parsed) ? parsed.filter(isDraft) : [];
    drafts = pruneDrafts([...drafts, ...restored], Date.now());
    emit();
  } catch {
    // Unreadable drafts read as none.
  }
}

export function saveDraft(draft: Omit<ComposeDraft, "savedAt">): void {
  drafts = pruneDrafts([{ ...draft, savedAt: Date.now() }, ...drafts], Date.now());
  emit();
  void persist();
}

export function removeDraft(key: string): void {
  if (!drafts.some((d) => d.key === key)) return;
  drafts = drafts.filter((d) => d.key !== key);
  emit();
  void persist();
}

export function getDraft(key: string): ComposeDraft | undefined {
  return drafts.find((d) => d.key === key);
}

/** Sign-out (auth/session.tsx): the drafts belong to the account that wrote them. */
export async function clearDrafts(): Promise<void> {
  drafts = [];
  emit();
  await kv.removeItem(KEY).catch(() => {});
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useDrafts(): readonly ComposeDraft[] {
  return useSyncExternalStore(
    subscribe,
    () => drafts,
    () => drafts,
  );
}

/** Test seam: forget the in-memory state. */
export function resetDraftsForTest(): void {
  drafts = [];
  loaded = false;
  emit();
}

const outgoingDraftKey = (m: OutgoingMail): string | null =>
  // A forward keeps no device draft (compose.tsx canKeep).
  m.kind === "forward"
    ? null
    : m.kind === "reply" && m.emailId
      ? replyDraftKey(m.emailId)
      : NEW_DRAFT_KEY;

export function removeOutgoingDraft(m: OutgoingMail): void {
  const key = outgoingDraftKey(m);
  if (key) removeDraft(key);
}

/** A mail the server gave back unsent; never over something written since. */
export function restoreOutgoingDraft(m: OutgoingMail): void {
  const key = outgoingDraftKey(m);
  if (!key || getDraft(key)) return;
  saveDraft({
    key,
    kind: m.kind === "reply" ? "reply" : "new",
    emailId: m.kind === "reply" ? m.emailId : undefined,
    to: m.to,
    subject: m.subject,
    body: m.body,
    ...(m.cc?.length ? { cc: m.cc.join(", ") } : {}),
    ...(m.bcc?.length ? { bcc: m.bcc.join(", ") } : {}),
    fromId: m.from?.id ?? null,
  });
}
