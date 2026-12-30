import { API_BASE, authHeaders } from "./api";
import { shareFileNatively } from "./native/share-file";

/** Saves a mail's file; throws when the server refuses it. */
export async function downloadAttachmentFile(
  emailId: string,
  attachment: { id: string; filename: string },
): Promise<void> {
  const res = await fetch(
    `${API_BASE}/api/email/${emailId}/attachments/${attachment.id}/download`,
    { headers: authHeaders() },
  );
  if (!res.ok) throw new Error(`download failed: ${res.status}`);
  const blob = await res.blob();
  // The Capacitor shell hands the file to the OS share sheet; the web downloads.
  if (await shareFileNatively(blob, attachment.filename || "attachment")) return;
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = attachment.filename || "attachment";
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}
