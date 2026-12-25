import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildMimeWithFiles,
  buildPlainTextMime,
  type MailAttachment,
} from "../mail/outbound-message.js";

/** `buildMimeWithFiles` is another way to write the old builder's message, never another message. */
const STANDALONE = {
  from: "me@naver.com",
  messageId: "<fixed@naver.com>",
  date: new Date("2026-12-25T00:00:00Z"),
};
const bytes = (length: number) => Buffer.from(Array.from({ length }, (_, i) => (i * 37) % 256));
const file = (filename: string, content: Buffer, mimeType = "application/pdf"): MailAttachment => ({
  filename,
  mimeType,
  content,
});

const SUBJECTS = [
  "Plain",
  "계약서 수정본 — 목요일까지 확인 부탁드립니다. 아주 긴 제목이라 여러 줄로 나뉩니다",
  "合同修改稿 📎🧾 👩‍👩‍👧",
  "Injected\r\nBcc: x@y.example",
];
const BODIES = [
  "",
  "한국어 본문\n中文正文\r\n😀 emoji\rend",
  `${"long ".repeat(400)}\n<b>html</b>`,
  "\ud800 half",
];
const FILES = [
  [file("empty.txt", bytes(0), "text/plain")],
  [file("가격표 📎.pdf", bytes(56)), file('quote".pdf', bytes(57)), file("", bytes(58))],
  [file("a.png", bytes(113), "image/png"), file("b.bin", bytes(5000), "not a type\r\nX: y")],
];
const THREADING = [
  undefined,
  { cc: ["cc@office.example"], bcc: ["bcc@office.example"] },
  { inReplyTo: "<a@b.example>", references: "<z@b.example> <a@b.example>" },
];

describe("buildMimeWithFiles", () => {
  beforeEach(() => {
    vi.spyOn(Date, "now").mockReturnValue(1_766_620_800_000);
    vi.spyOn(Math, "random").mockReturnValue(0.123456789);
  });
  afterEach(() => vi.restoreAllMocks());

  it("gives the old builder's bytes for Gmail and for IMAP", () => {
    for (const standalone of [undefined, STANDALONE]) {
      for (const subject of SUBJECTS) {
        for (const body of BODIES) {
          for (const files of FILES) {
            for (const threading of THREADING) {
              const args = [
                "to@office.example",
                subject,
                body,
                files,
                threading,
                standalone,
              ] as const;
              const old = Buffer.from(buildPlainTextMime(...args), "utf8");
              expect(buildMimeWithFiles(...args).equals(old)).toBe(true);
            }
          }
        }
      }
    }
  });
});
