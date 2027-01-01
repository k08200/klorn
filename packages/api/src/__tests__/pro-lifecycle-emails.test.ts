import { describe, expect, it } from "vitest";
import { ADVERTISED_PRO_PRICE_WEB } from "../billing/advertised-price.js";
import {
  buildFreeTrialBegunEmail,
  buildFreeTrialEndingEmail,
  buildProWelcomeEmail,
  buildTrialEndingEmail,
  formatLifecycleMoment,
  LIFECYCLE_COPY,
} from "../mail/pro-lifecycle-emails.js";

const END = new Date("2026-12-15T03:00:00.000Z");
const BILLING = "https://app.klorn.ai/billing";
const LANGS = ["en", "ko", "zh"] as const;

function recipient(language: (typeof LANGS)[number], name: string | null = "Ada Lovelace") {
  return { language, email: "ada@example.com", name, timeZone: "Asia/Seoul", billingUrl: BILLING };
}

describe("formatLifecycleMoment", () => {
  it("names the time in the user's zone, to the minute", () => {
    const text = formatLifecycleMoment(END, "en", "Asia/Seoul");
    expect(text).toContain("December 15, 2026");
    expect(text).toMatch(/12:00\s?PM/);
    expect(text).toMatch(/GMT\+9/);
  });

  it("formats in the mail's language", () => {
    expect(formatLifecycleMoment(END, "ko", "Asia/Seoul")).toContain("2026년 12월 15일");
    expect(formatLifecycleMoment(END, "zh", "Asia/Seoul")).toContain("2026年12月15日");
  });
});

describe("buildTrialEndingEmail", () => {
  it.each(LANGS)("states the end, the price, and how to cancel without charge (%s)", (lang) => {
    const mail = buildTrialEndingEmail(recipient(lang), END);
    const when = formatLifecycleMoment(END, lang, "Asia/Seoul");
    expect(mail.subject).toContain(when);
    expect(mail.text).toContain(when);
    // Only the former price was sold with a trial, so that is what such a trial charges.
    expect(mail.text).toContain("$29.99");
    expect(mail.text).toContain(BILLING);
    expect(mail.html).toContain(`href="${BILLING}"`);
    expect(mail.text).toContain("Paddle");
  });

  it("greets by first name and escapes it in HTML", () => {
    const mail = buildTrialEndingEmail(recipient("en", "<b>Eve</b> X"), END);
    expect(mail.html).not.toContain("<b>Eve</b>");
    expect(mail.text.split("\n")[0]).toBe("Hi bEve/b,");
  });

  it("falls back to the address local part without a name", () => {
    expect(buildTrialEndingEmail(recipient("en", null), END).text).toMatch(/^Hi ada,/);
  });

  it("puts no line break in a subject (header safety)", () => {
    for (const lang of LANGS) {
      expect(buildTrialEndingEmail(recipient(lang), END).subject).not.toMatch(/[\r\n]/);
    }
  });
});

describe("the trial without a card", () => {
  it.each(LANGS)("says until when, and no price or length, at both ends (%s)", (lang) => {
    const when = formatLifecycleMoment(END, lang, "Asia/Seoul");
    for (const build of [buildFreeTrialBegunEmail, buildFreeTrialEndingEmail]) {
      const mail = build(recipient(lang), END);
      expect(mail.text).toContain(when);
      expect(mail.text).toContain(BILLING);
      expect(mail.text.replaceAll(when, "")).not.toMatch(
        /\$|\d+\s?(days|일|天)|14|30|pause|멈춰 두|暂停/,
      );
    }
  });
});

describe("buildProWelcomeEmail", () => {
  it.each(LANGS)("lists what Pro adds and links Billing (%s)", (lang) => {
    const mail = buildProWelcomeEmail(recipient(lang), null);
    for (const feature of LIFECYCLE_COPY[lang].welcomeFeatures) {
      expect(mail.text).toContain(feature);
      expect(mail.html).toContain(feature.replace(/&/g, "&amp;"));
    }
    expect(mail.text).toContain(BILLING);
  });

  it("names the trial end while trialing and leaves it out otherwise", () => {
    const when = formatLifecycleMoment(END, "en", "Asia/Seoul");
    expect(buildProWelcomeEmail(recipient("en"), END).text).toContain(when);
    expect(buildProWelcomeEmail(recipient("en"), null).text).not.toMatch(/trial/i);
  });

  it("is not a receipt: no price or charge in the welcome", () => {
    for (const lang of LANGS) {
      const mail = buildProWelcomeEmail(recipient(lang), END);
      expect(mail.text).not.toContain(ADVERTISED_PRO_PRICE_WEB);
    }
  });
});

describe("lifecycle copy", () => {
  it("has the same shape in every language", () => {
    const keys = (lang: (typeof LANGS)[number]) => Object.keys(LIFECYCLE_COPY[lang]).sort();
    expect(keys("ko")).toEqual(keys("en"));
    expect(keys("zh")).toEqual(keys("en"));
    expect(LIFECYCLE_COPY.ko.welcomeFeatures).toHaveLength(
      LIFECYCLE_COPY.en.welcomeFeatures.length,
    );
    expect(LIFECYCLE_COPY.zh.welcomeFeatures).toHaveLength(
      LIFECYCLE_COPY.en.welcomeFeatures.length,
    );
  });

  it("makes no unmeasured or retired claims", () => {
    for (const lang of LANGS) {
      const all = [
        buildTrialEndingEmail(recipient(lang), END),
        buildProWelcomeEmail(recipient(lang), END),
        buildFreeTrialBegunEmail(recipient(lang), END),
        buildFreeTrialEndingEmail(recipient(lang), END),
      ]
        .map((m) => `${m.subject}\n${m.text}`)
        .join("\n");
      expect(all).not.toMatch(/unlimited|guarantee|SLA|\bAUTO\b|\bCALL\b|every send|无限|무제한/i);
    }
  });
});
