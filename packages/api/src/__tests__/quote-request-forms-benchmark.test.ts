import { describe, expect, it } from "vitest";
import { addressResult, askOf, loadFormCases, readForm } from "./fixtures/quote-request/forms.js";

/**
 * The part of the form benchmark that needs no model: which mails reach one,
 * and where a reply would go. scripts/quote-request-forms-bench.ts measures
 * the rest. A set that shrinks or an address that turns wrong fails here.
 */
describe.each([
  ["forms", 320, 130],
  ["forms-second", 160, 70],
  ["forms-third", 160, 70],
  ["forms-fourth", 160, 70],
  ["forms-fifth", 160, 70],
  ["forms-unseen", 160, 70],
  ["forms-unseen-en", 140, 40],
])("website form set %s", (set, size, requests) => {
  const cases = loadFormCases(set);

  // The last two have one language each.
  const langs = [...new Set(cases.map(({ lang }) => lang))];
  it("has its languages", () => {
    expect(langs.sort()).toEqual(
      { "forms-unseen": ["ko"], "forms-unseen-en": ["en"] }[set] ?? ["en", "ko"],
    );
  });

  it.each(langs)("%s: is whole, and no reply goes to the wrong person", (lang) => {
    const mails = cases.filter((mail) => mail.lang === lang);
    const asking = mails.filter(({ request }) => request);
    expect(mails).toHaveLength(size);
    expect(asking).toHaveLength(requests);
    // Before the model has read a mail, the rule alone says where a reply goes.
    const wrong = asking.filter((mail) => addressResult(mail, readForm(mail).replyTo) === "WRONG");
    expect(wrong.map(({ id }) => id)).toEqual([]);
    const unread = asking.filter((mail) => !askOf(mail).asked && !askOf(mail).mainReads);
    expect(unread.map(({ id }) => id)).toEqual([]);
  });
});
