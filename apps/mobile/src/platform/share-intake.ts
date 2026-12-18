/**
 * "Send with Klorn" (stage 3): text or a link shared from another app opens a
 * new mail with it filled in. The native shells hold what was shared until the
 * app takes it:
 *
 * - Android: MainActivity's ACTION_SEND text/plain filter; the app's KlornShare
 *   plugin (share/KlornSharePlugin) keeps the intent's text and subject and
 *   tells the app with a `share` event.
 * - iOS: the KlornShare share extension writes it to the App Group and says
 *   "open Klorn to finish"; the app's KlornShare plugin takes it from there
 *   when the app starts or comes back to the foreground (an extension may not
 *   open its app).
 *
 * Files (stage 2b-3 follow-up): the shells copy what was shared into the
 * app's own temporary storage (at most SHARE_MAX_FILES) and hand over their
 * paths; the composer reads and digests them like files picked on the device
 * (screens/mail/shared-files.ts). Taking is one-shot — the native side clears
 * what it handed over.
 *
 * In a browser a `klorn:share` DOM event (detail: the raw payload) stands in,
 * so e2e drives the same path.
 */
import { App } from "@capacitor/app";
import { Capacitor, registerPlugin } from "@capacitor/core";
import { hasPlugin, isNative } from "./native";

/** A file a shell copied for the app: its name, declared type, and where it is. */
export interface SharedFileRef {
  name: string;
  type: string;
  path: string;
}

export interface SharedContent {
  subject: string;
  body: string;
  /** Present only when files came with the share. */
  files?: SharedFileRef[];
  /** The shell's cap that left files out ("count" / "size"), when one did. */
  skipped?: "count" | "size";
}

export const SHARE_EVENT = "klorn:share";
export const SHARE_MAX_SUBJECT = 300;
export const SHARE_MAX_BODY = 20_000;
/** An iOS share the app was never opened for goes stale after a day. */
export const SHARE_MAX_AGE_MS = 24 * 60 * 60 * 1000;
/** The server's per-mail file cap (MAX_ATTACHMENTS); the shells stop there too. */
export const SHARE_MAX_FILES = 10;

function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function webUrl(value: string): string {
  try {
    const u = new URL(value.trim());
    return u.protocol === "https:" || u.protocol === "http:" ? u.toString() : "";
  } catch {
    return "";
  }
}

function sharedFiles(value: unknown): SharedFileRef[] {
  if (!Array.isArray(value)) return [];
  const out: SharedFileRef[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object") continue;
    const f = item as Record<string, unknown>;
    const path = str(f.path).trim();
    if (!path) continue;
    out.push({ name: str(f.name).trim().slice(0, 255), type: str(f.type).trim(), path });
    if (out.length >= SHARE_MAX_FILES) break;
  }
  return out;
}

/**
 * Where the app can read a shared file: on native a path in the app's own
 * storage, served to the WebView by Capacitor; in a browser (e2e) only a
 * data: URL. Anything else — another scheme, a relative path — is refused.
 */
export function sharedFileSource(path: string, native = isNative()): string | null {
  if (native) {
    const local = path.startsWith("file://") ? path : path.startsWith("/") ? `file://${path}` : "";
    return local ? Capacitor.convertFileSrc(local) : null;
  }
  return path.startsWith("data:") ? path : null;
}

/**
 * What the shells hand over — `{ text?, subject?, url?, at?, files? }`, `at` in epoch
 * ms — as a subject and body for a new mail, or null when there is nothing to
 * write or it is too old. The link goes on its own line under the text unless
 * the text already carries it.
 */
export function sharedContent(raw: unknown, now = Date.now()): SharedContent | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.at === "number" && Number.isFinite(r.at) && now - r.at > SHARE_MAX_AGE_MS) {
    return null;
  }
  const text = str(r.text).trim();
  const url = webUrl(str(r.url));
  const rawUrl = str(r.url).trim();
  const body =
    url && !text.includes(rawUrl) && !text.includes(url)
      ? text
        ? `${text}\n\n${url}`
        : url
      : text;
  const subject = str(r.subject).replace(/\s+/g, " ").trim();
  const files = sharedFiles(r.files);
  const skipped = r.skipped === "count" || r.skipped === "size" ? r.skipped : undefined;
  if (!body && !subject && files.length === 0 && !skipped) return null;
  return {
    subject: subject.slice(0, SHARE_MAX_SUBJECT),
    body: body.slice(0, SHARE_MAX_BODY),
    ...(files.length > 0 ? { files } : {}),
    ...(skipped ? { skipped } : {}),
  };
}

interface KlornSharePlugin {
  /** The pending share as JSON, cleared once read; absent when there is none. */
  take(): Promise<{ share?: string }>;
  addListener(event: "share", listener: () => void): Promise<{ remove: () => Promise<void> }>;
}

const KlornShare = registerPlugin<KlornSharePlugin>("KlornShare");

async function takeNative(): Promise<SharedContent | null> {
  try {
    const { share } = await KlornShare.take();
    return share ? sharedContent(JSON.parse(share)) : null;
  } catch {
    return null;
  }
}

/** Listen for shares; returns the unsubscribe. Never throws. */
export function installShareIntake(onShare: (content: SharedContent) => void): () => void {
  if (!isNative()) {
    const onEvent = (e: Event) => {
      const content = sharedContent((e as CustomEvent<unknown>).detail);
      if (content) onShare(content);
    };
    window.addEventListener(SHARE_EVENT, onEvent);
    return () => window.removeEventListener(SHARE_EVENT, onEvent);
  }
  if (!hasPlugin("KlornShare")) return () => {};
  let alive = true;
  const removers: (() => void)[] = [];
  const take = () => {
    void takeNative().then((content) => {
      if (alive && content) onShare(content);
    });
  };
  const keep = (p: Promise<{ remove: () => Promise<void> }>) => {
    void p
      .then((handle) => {
        if (!alive) void handle.remove();
        else removers.push(() => void handle.remove());
      })
      .catch(() => {});
  };
  keep(KlornShare.addListener("share", take));
  keep(
    App.addListener("appStateChange", (state) => {
      if (state.isActive) take();
    }),
  );
  take();
  return () => {
    alive = false;
    for (const remove of removers) remove();
  };
}
