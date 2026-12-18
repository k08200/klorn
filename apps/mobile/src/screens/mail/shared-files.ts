/**
 * Files shared into Klorn from another app ("Send with Klorn"): read from
 * where the shell copied them and digested exactly like files picked on the
 * device, under the same caps (model.ts acceptFiles). What the caps or a
 * failed read leave out is named, never silently dropped.
 */
import { type SharedFileRef, sharedFileSource } from "../../platform/share-intake";
import {
  type AttachRefusal,
  acceptFiles,
  normalizeAttachmentType,
  type PickedFile,
  pickFile,
} from "./model";

export interface SharedFilesResult {
  files: PickedFile[];
  /** Why some were left out — the first reason, as the composer shows it. */
  refused: AttachRefusal | "read" | null;
}

type Fetch = (src: string) => Promise<Response>;

/**
 * A data: URL (the browser stand-in for a shell's copied file) decoded in
 * place: the bundle's CSP keeps connect-src to the app and its API, so it is
 * never fetched.
 */
function dataUrlResponse(src: string): Response {
  const comma = src.indexOf(",");
  if (comma < 0) return new Response(null, { status: 400 });
  const meta = src.slice(5, comma);
  const payload = src.slice(comma + 1);
  const type = meta.replace(/;base64$/, "").split(";")[0] ?? "";
  const bytes = meta.endsWith(";base64")
    ? Uint8Array.from(atob(payload), (c) => c.charCodeAt(0))
    : new TextEncoder().encode(decodeURIComponent(payload));
  return new Response(new Blob([bytes], { type }), { status: 200 });
}

const defaultFetch: Fetch = async (src) =>
  src.startsWith("data:") ? dataUrlResponse(src) : fetch(src);

export async function loadSharedFiles(
  refs: readonly SharedFileRef[],
  options: { native?: boolean; fetch?: Fetch; now?: number; skipped?: AttachRefusal } = {},
): Promise<SharedFilesResult> {
  const get: Fetch = options.fetch ?? defaultFetch;
  const stamp = options.now ?? Date.now();
  let readFailed = false;
  const read: { file: File; type: string; size: number }[] = [];
  for (const ref of refs) {
    const src = sharedFileSource(ref.path, options.native);
    if (!src) {
      readFailed = true;
      continue;
    }
    try {
      const res = await get(src);
      if (!res.ok) throw new Error(`shared file ${res.status}`);
      const blob = await res.blob();
      const type = normalizeAttachmentType(ref.type || blob.type);
      const name = ref.name || ref.path.split("/").pop() || "file";
      read.push({ file: new File([blob], name, { type }), type, size: blob.size });
    } catch {
      readFailed = true;
    }
  }
  const { accepted, refused } = acceptFiles([], read);
  try {
    const files = await Promise.all(
      accepted.map((a, i) => pickFile(a.file, `${stamp}-share-${i}-${a.file.name}`)),
    );
    return { files, refused: refused ?? options.skipped ?? (readFailed ? "read" : null) };
  } catch {
    return { files: [], refused: "read" };
  }
}
