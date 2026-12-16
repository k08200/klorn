/**
 * Stage 2b-3: the device hashes files exactly as the server does
 * (judge/attention-floor.ts sendEmailPayloadHash with AttachmentDigest,
 * forwardExternalPayloadHash with attachmentIds). The pinned hex values were
 * computed by the server code itself.
 */
import { describe, expect, it } from "vitest";
import { ApiError } from "../../api/client";
import { composeForm, defaultForwardIds } from "./compose";
import {
  acceptFiles,
  fileSizeLabel,
  forwardPayloadHash,
  MAX_ATTACHMENT_BYTES,
  normalizeAttachmentType,
  pickFile,
  safeAttachmentName,
  sendFailure,
  sendPayloadHash,
} from "./model";

const enc = new TextEncoder();
const PDF = enc.encode("%PDF-1.7\n계약서 본문\n");
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);

describe("file digests", () => {
  it("digests a picked file as the server's digestAttachment does", async () => {
    const pdf = await pickFile(new File([PDF], "계약서 v3.pdf", { type: "application/pdf" }), "k1");
    expect(pdf).toMatchObject({
      key: "k1",
      name: "계약서 v3.pdf",
      type: "application/pdf",
      sha256: "89b123156d6ea5b6b0bbeb9ed66b6a00207a25f1a92fba8802e21ec6392c5127",
      size: 26,
    });
  });

  it("hashes a send with files to the server's hex, whatever the file order", async () => {
    const pdf = await pickFile(new File([PDF], "계약서 v3.pdf", { type: "application/pdf" }), "a");
    const png = await pickFile(new File([PNG], "서명.png", { type: "image/png" }), "b");
    const input = {
      to: "Haeun@Hanbit.example",
      subject: "계약서 전달",
      body: "첨부 확인 부탁드려요.",
      cc: ["mark@partners.example"],
    };
    const expected = "2ea8f0e06f03e7eb98f9f4021c8face9dd75a34483aee47f6fe08778f338e022";
    expect(await sendPayloadHash({ ...input, attachments: [pdf, png] })).toBe(expected);
    expect(await sendPayloadHash({ ...input, attachments: [png, pdf] })).toBe(expected);
    // No files: the hash it always was.
    expect(await sendPayloadHash({ ...input, attachments: [] })).toBe(await sendPayloadHash(input));
  });

  it("hashes a forward's carried attachments to the server's hex", async () => {
    expect(
      await forwardPayloadHash({
        gmailId: "g-email-att-push-1",
        to: "haeun@hanbit.example",
        note: "확인 부탁드려요.",
        attachmentIds: ["att-2", "att-1"],
      }),
    ).toBe("12ae32390983d7a7761e2d7d222a816837e2442aa28b24c1c9637cb7d9601586");
  });
});

describe("names and types as the server keeps them", () => {
  it("keeps the multipart basename and the server's safe name", () => {
    expect(safeAttachmentName("dir/sub\\\\계약서.pdf")).toBe("계약서.pdf");
    expect(safeAttachmentName(' a"b\r\n.pdf ')).toBe("a_b__.pdf");
    expect(safeAttachmentName("..")).toBe("attachment");
    expect(safeAttachmentName("   ")).toBe("attachment");
  });

  it("normalizes the type", () => {
    expect(normalizeAttachmentType("IMAGE/PNG; x=1")).toBe("image/png");
    expect(normalizeAttachmentType("")).toBe("application/octet-stream");
  });
});

describe("acceptFiles", () => {
  const f = (type: string, size: number) => ({ type, size });

  it("refuses an executable type", () => {
    expect(acceptFiles([], [f("application/pdf", 1), f("application/x-msdownload", 1)])).toEqual({
      accepted: [f("application/pdf", 1)],
      refused: "type",
    });
  });

  it("keeps what fits the count and the total size, then says why it stopped", () => {
    const ten = Array.from({ length: 10 }, () => f("image/jpeg", 1));
    expect(acceptFiles(ten.slice(0, 9), [f("image/jpeg", 1), f("image/jpeg", 1)])).toEqual({
      accepted: [f("image/jpeg", 1)],
      refused: "count",
    });
    expect(
      acceptFiles([f("application/pdf", MAX_ATTACHMENT_BYTES - 10)], [f("application/pdf", 11)]),
    ).toEqual({ accepted: [], refused: "size" });
  });

  it("keeps a forward's attachments by default while they fit", () => {
    expect(
      defaultForwardIds([
        { id: "a", filename: "a.pdf", size: 20 * 1024 * 1024 },
        { id: "b", filename: "b.pdf", size: 10 * 1024 * 1024 },
        { id: "c", filename: "c.pdf", size: null },
      ]),
    ).toEqual(["a"]);
  });
});

describe("composeForm", () => {
  it("sends each file under the hashed name and type, and the v2 fields", async () => {
    const pdf = await pickFile(new File([PDF], "계약서.pdf", { type: "Application/PDF" }), "a");
    const form = composeForm({
      to: "a@x.example",
      subject: "S",
      body: "B",
      cc: ["c@x.example"],
      bcc: [],
      files: [pdf],
      confirmedHash: "h".repeat(64),
      inReplyToEmailId: "email-1",
    });
    expect(form.get("cc")).toBe('["c@x.example"]');
    expect(form.get("bcc")).toBeNull();
    expect(form.get("inReplyToEmailId")).toBe("email-1");
    expect(form.get("linkedInboxAccountId")).toBeNull();
    const file = form.get("files") as File;
    expect(file.name).toBe("계약서.pdf");
    expect(file.type).toBe("application/pdf");
    expect(file.size).toBe(PDF.length);
  });
});

describe("send failures with files", () => {
  const err = (status: number) => new ApiError("http", status, `HTTP ${status}`, null);
  it("names a changed payload, a too-large send and a refused type", () => {
    expect(sendFailure(err(409), { kind: "new", accountId: null }).message).toBe(
      "mail.attach.changed",
    );
    expect(sendFailure(err(409), { kind: "forward", accountId: null }).message).toBe(
      "mail.forward.changed",
    );
    expect(sendFailure(err(413), { kind: "reply", accountId: null }).message).toBe(
      "mail.attach.tooLarge",
    );
    expect(sendFailure(err(415), { kind: "new", accountId: null }).message).toBe(
      "mail.attach.type",
    );
  });
});

describe("fileSizeLabel", () => {
  it("reads in B, KB and MB", () => {
    expect(fileSizeLabel(512, "en")).toBe("512 B");
    expect(fileSizeLabel(48 * 1024, "en")).toBe("48 KB");
    expect(fileSizeLabel(3.25 * 1024 * 1024, "en")).toBe("3.3 MB");
  });
});
