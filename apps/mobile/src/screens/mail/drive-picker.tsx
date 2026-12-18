/**
 * Attach from the Klorn drive (mobile stage 2b-3b). Lists the user's own
 * Klorn-drive files (external drives are read-only links, never bytes), says
 * up front which ones cannot join this mail and why, and hands the chosen
 * file to the composer, which fetches the bytes and digests them exactly like
 * a file picked on the device: the confirm sheet and receipt hash cover them.
 */
import type { DriveFileWire } from "@klorn/contract";
import { useState } from "react";
import { useDriveFiles } from "../../api/queries-hub";
import type { MessageKey } from "../../i18n";
import { useI18n } from "../../i18n/I18nProvider";
import { MailGlyph } from "../../ui/MailGlyph";
import { Sheet } from "../../ui/Sheet";
import { SkeletonRows } from "../../ui/StateView";
import { type AttachRefusal, acceptFiles, fileSizeLabel, normalizeAttachmentType } from "./model";

const REFUSAL_NOTE: Record<AttachRefusal, MessageKey> = {
  type: "mail.attach.driveType",
  count: "mail.attach.driveCount",
  size: "mail.attach.driveSize",
};

/** Why `file` cannot join `current`, or null when it can (the server's caps, before a byte moves). */
export function driveRefusal(
  current: readonly { size: number }[],
  file: Pick<DriveFileWire, "mimeType" | "sizeBytes">,
): AttachRefusal | null {
  return acceptFiles(current, [
    { type: normalizeAttachmentType(file.mimeType), size: file.sizeBytes ?? 0 },
  ]).refused;
}

/** Only files the Klorn drive holds itself: no folders, no external links. */
export function attachableDriveFiles(files: readonly DriveFileWire[]): DriveFileWire[] {
  return files.filter((f) => f.provider === "KLORN" && !f.isFolder);
}

export function DrivePickerSheet({
  open,
  onClose,
  current,
  onPick,
}: {
  open: boolean;
  onClose: () => void;
  current: readonly { size: number }[];
  onPick: (file: DriveFileWire) => void;
}) {
  const { t, intlTag } = useI18n();
  const [q, setQ] = useState("");
  const list = useDriveFiles(q, "KLORN", open);
  const files = attachableDriveFiles(list.data ?? []);
  return (
    <Sheet open={open} onClose={onClose} closeButton title={t("mail.attach.driveTitle")}>
      <div className="drive-pick">
        <input
          type="search"
          className="drive-pick__search"
          value={q}
          placeholder={t("mail.attach.driveSearch")}
          aria-label={t("mail.attach.driveSearch")}
          onChange={(e) => setQ(e.target.value)}
          data-autofocus
        />
        {list.isPending ? (
          <SkeletonRows rows={3} />
        ) : list.isError ? (
          <p className="reply-form__error" role="alert">
            {t("mail.attach.driveFailed")}
          </p>
        ) : files.length === 0 ? (
          <p className="drive-pick__empty">{t("mail.attach.driveEmpty")}</p>
        ) : (
          <ul className="drive-pick__list" aria-label={t("mail.attach.driveTitle")}>
            {files.map((f) => {
              const refused = driveRefusal(current, f);
              return (
                <li key={f.id}>
                  <button
                    type="button"
                    className="drive-pick__row"
                    disabled={refused !== null}
                    onClick={() => onPick(f)}
                  >
                    <MailGlyph name="paperclip" size={16} />
                    <span className="drive-pick__name">{f.name}</span>
                    <span className="drive-pick__meta">
                      {refused
                        ? t(REFUSAL_NOTE[refused])
                        : f.sizeBytes !== null
                          ? fileSizeLabel(f.sizeBytes, intlTag)
                          : null}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </Sheet>
  );
}
