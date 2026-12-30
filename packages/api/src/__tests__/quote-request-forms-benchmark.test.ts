import { describe, expect, it } from "vitest";
import { addressResult, loadFormCases, readFormCase } from "./fixtures/quote-request/forms.js";

/**
 * The part of the form benchmark that needs no model: which mails reach one,
 * and where a reply would go. scripts/quote-request-forms-bench.ts measures
 * the rest. A set that shrinks or an address that turns wrong fails here.
 */
describe.each([
  ["forms", 320, 130],
  ["forms-second", 160, 70],
  ["forms-unseen", 160, 70],
])("website form set %s", (set, size, requests) => {
  const cases = loadFormCases(set);

  it.each(["en", "ko"])("%s: is whole, and no reply goes to the wrong person", (lang) => {
    const mails = cases.filter((mail) => mail.lang === lang);
    const asking = mails.filter(({ request }) => request);
    expect(mails).toHaveLength(size);
    expect(asking).toHaveLength(requests);
    const read = mails.map((mail) => ({ mail, reading: readFormCase(mail) }));
    const wrong = read.filter(
      ({ mail, reading }) => mail.request && addressResult(mail, reading) === "WRONG",
    );
    expect(wrong.map(({ mail }) => mail.id)).toEqual([]);
    const reached = read.filter(
      ({ mail, reading }) => mail.request && (reading.asked || reading.mainReads),
    );
    expect(reached.length / requests).toBeGreaterThanOrEqual(0.95);
  });
});
