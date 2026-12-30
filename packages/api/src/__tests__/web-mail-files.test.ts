import { describe, expect, it } from "vitest";
import {
  addMailFiles,
  MAX_MAIL_FILES,
  MAX_MAIL_FILES_BYTES,
  mailFilesProblem,
} from "../../../web/src/components/mail/compose-limits";

const file = (name: string, text = "x") => new File([text], name);
const names = (files: File[]) => files.map((f) => f.name);

describe("the files of one mail", () => {
  it("adds new files after the old ones, and the same file once", () => {
    const first = addMailFiles([], [file("a.txt"), file("b.txt")]);
    expect(names(addMailFiles(first, [file("b.txt"), file("c.txt")]))).toEqual([
      "a.txt",
      "b.txt",
      "c.txt",
    ]);
    // Another file of that name is another file.
    expect(addMailFiles(first, [file("a.txt", "longer")])).toHaveLength(3);
  });

  it("keeps one file past the limit, so the list can say there are too many", () => {
    const many = Array.from({ length: 30 }, (_, i) => file(`${i}.txt`));
    const kept = addMailFiles([], many);
    expect(kept).toHaveLength(MAX_MAIL_FILES + 1);
    expect(mailFilesProblem(kept).tooMany).toBe(true);
    expect(mailFilesProblem(kept.slice(1)).tooMany).toBe(false);
  });

  it("counts the size of all of them together", () => {
    const half = { size: MAX_MAIL_FILES_BYTES / 2 };
    expect(mailFilesProblem([half, half]).overSize).toBe(false);
    expect(mailFilesProblem([half, half, { size: 1 }]).overSize).toBe(true);
  });
});
