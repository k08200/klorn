/**
 * Hand a downloaded file to the device: open it in the app that handles its
 * type, or offer the system share sheet (save to Files / Drive, send).
 *
 * On iOS and Android the bytes are written to the app's cache directory first
 * (@capacitor/filesystem), then opened with @capawesome-team/capacitor-file-opener
 * ("open with", ACTION_VIEW on Android, Quick Look on iOS) or shared with
 * @capacitor/share. Android's WebView implements neither the Web Share API
 * for files nor blob downloads, so without this an attachment tap did nothing
 * there. On the web: navigator.share when it takes files, else a download.
 *
 * Cache files are named per attachment (`attachments/<key>/<name>`), so a
 * second tap overwrites rather than piles up, and the OS may clear them. The
 * copy of the user's data does not wait for that: see sharePrivateFile.
 */
import { isNative } from "./native";

export type DeviceFileOutcome = "opened" | "shared" | "downloaded" | "cancelled";

export interface DeviceFile {
  blob: Blob;
  /** Shown to the user and used as the file name; made path-safe here. */
  name: string;
  /** The MIME type; the blob's own when empty. */
  type: string;
  /** Stable per file (an attachment id): one cache slot per file. */
  key: string;
}

/** A file name with no path parts or header-breaking characters. */
export function deviceFileName(name: string): string {
  const cut = Math.max(name.lastIndexOf("/"), name.lastIndexOf("\\"));
  const base = cut >= 0 ? name.slice(cut + 1) : name;
  const kept = base === "." || base === ".." ? "" : base;
  // biome-ignore lint/suspicious/noControlCharactersInRegex: strip control characters
  const safe = kept.replace(/[\u0000-\u001f\u007f"*:<>?|]/g, "_").trim();
  return safe || "attachment";
}

/** A cache directory segment: letters, digits, dash and underscore only. */
export function cacheSlot(key: string): string {
  return key.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 64) || "file";
}

function isAbort(err: unknown): boolean {
  const e = err as { name?: string; message?: string; code?: string } | null;
  if (!e) return false;
  if (e.name === "AbortError") return true;
  // @capacitor/share rejects with "Share canceled" when the sheet is dismissed.
  return /cancel/i.test(e.message ?? "");
}

async function base64Of(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = "";
  // Chunked: String.fromCharCode(...all) overflows the stack on large files.
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

async function writeToCache(file: DeviceFile): Promise<string> {
  const { Filesystem, Directory } = await import("@capacitor/filesystem");
  const path = `attachments/${cacheSlot(file.key)}/${deviceFileName(file.name)}`;
  const { uri } = await Filesystem.writeFile({
    path,
    data: await base64Of(file.blob),
    directory: Directory.Cache,
    recursive: true,
  });
  return uri;
}

async function shareNative(file: DeviceFile, uri: string): Promise<DeviceFileOutcome> {
  const { Share } = await import("@capacitor/share");
  try {
    await Share.share({ files: [uri], title: deviceFileName(file.name) });
    return "shared";
  } catch (err) {
    if (isAbort(err)) return "cancelled";
    throw err;
  }
}

function asFile(file: DeviceFile): File {
  return new File([file.blob], deviceFileName(file.name), {
    type: file.type || file.blob.type,
  });
}

function download(file: DeviceFile): DeviceFileOutcome {
  const url = URL.createObjectURL(asFile(file));
  const link = document.createElement("a");
  link.href = url;
  link.download = deviceFileName(file.name);
  link.rel = "noopener";
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
  return "downloaded";
}

async function shareWeb(file: DeviceFile): Promise<DeviceFileOutcome> {
  const f = asFile(file);
  const nav = navigator as Navigator & { canShare?: (d: { files: File[] }) => boolean };
  if (nav.canShare?.({ files: [f] }) && nav.share) {
    try {
      await nav.share({ files: [f], title: f.name });
      return "shared";
    } catch (err) {
      if (isAbort(err)) return "cancelled";
      throw err;
    }
  }
  return download(file);
}

/**
 * Open the file in the app that handles its type. When no app on the device
 * opens that type, the share sheet takes over (save or send it instead).
 */
export async function openDeviceFile(file: DeviceFile): Promise<DeviceFileOutcome> {
  if (!isNative()) return shareWeb(file);
  const uri = await writeToCache(file);
  const { FileOpener } = await import("@capawesome-team/capacitor-file-opener");
  try {
    await FileOpener.openFile({ path: uri, mimeType: file.type || file.blob.type || undefined });
    return "opened";
  } catch (err) {
    if (isAbort(err)) return "cancelled";
    return shareNative(file, uri);
  }
}

/**
 * Delete files handed out from the cache: one slot, or all of them (sign-out).
 * Nothing there, or a phone that refuses, is not worth an error.
 */
export async function clearDeviceFiles(key?: string): Promise<void> {
  if (!isNative()) return;
  try {
    const { Filesystem, Directory } = await import("@capacitor/filesystem");
    await Filesystem.rmdir({
      path: key ? `attachments/${cacheSlot(key)}` : "attachments",
      directory: Directory.Cache,
      recursive: true,
    });
  } catch {
    // Most often: the directory does not exist.
  }
}

/**
 * Share a private file, in place of the last one in its slot. It is not deleted
 * when the sheet closes: the app that took it may still be reading (Android
 * answers when the user comes back, iOS may say "cancelled" from Save to
 * Files). The next share, the next start and sign-out delete it (auth/session.tsx).
 */
export async function sharePrivateFile(file: DeviceFile): Promise<DeviceFileOutcome> {
  await clearDeviceFiles(file.key);
  return shareDeviceFile(file);
}

/** The system share sheet: save to Files / Drive, or send it to an app. */
export async function shareDeviceFile(file: DeviceFile): Promise<DeviceFileOutcome> {
  if (!isNative()) return shareWeb(file);
  return shareNative(file, await writeToCache(file));
}
