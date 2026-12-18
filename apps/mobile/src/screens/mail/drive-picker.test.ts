import type { DriveFileWire } from "@klorn/contract";
import { describe, expect, it } from "vitest";
import { attachableDriveFiles, driveRefusal } from "./drive-picker";
import { MAX_ATTACHMENT_BYTES, MAX_ATTACHMENTS } from "./model";

const file = (over: Partial<DriveFileWire>): DriveFileWire => ({
  id: "f",
  provider: "KLORN",
  sourceKey: "klorn",
  externalId: "x",
  name: "a.pdf",
  mimeType: "application/pdf",
  isFolder: false,
  sizeBytes: 1000,
  parentExternalId: null,
  modifiedAt: "2026-12-18T00:00:00.000Z",
  webUrl: null,
  readOnly: false,
  ...over,
});

describe("attachableDriveFiles", () => {
  it("keeps only Klorn-drive files, never folders or external links", () => {
    const keep = file({ id: "k" });
    const out = attachableDriveFiles([
      keep,
      file({ id: "folder", isFolder: true, sizeBytes: null }),
      file({ id: "g", provider: "GOOGLE", readOnly: true }),
      file({ id: "o", provider: "ONEDRIVE", readOnly: true }),
    ]);
    expect(out.map((f) => f.id)).toEqual(["k"]);
  });
});

describe("driveRefusal", () => {
  it("accepts a sendable file within the caps", () => {
    expect(driveRefusal([], file({}))).toBeNull();
  });

  it("refuses a type the server refuses, with parameters and case ignored", () => {
    expect(driveRefusal([], file({ mimeType: "application/x-msdownload" }))).toBe("type");
    expect(driveRefusal([], file({ mimeType: "Application/PDF; x=1" }))).toBeNull();
  });

  it("treats an unknown type as octet-stream, which the server sends", () => {
    expect(driveRefusal([], file({ mimeType: null }))).toBeNull();
  });

  it("refuses past the file count and the total size", () => {
    const full = Array.from({ length: MAX_ATTACHMENTS }, () => ({ size: 1 }));
    expect(driveRefusal(full, file({}))).toBe("count");
    expect(driveRefusal([{ size: MAX_ATTACHMENT_BYTES - 10 }], file({ sizeBytes: 11 }))).toBe(
      "size",
    );
  });
});
