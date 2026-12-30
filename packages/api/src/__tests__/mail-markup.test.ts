import { describe, expect, it } from "vitest";
import { readCoupon } from "../mail/coupon-facts.js";
import { readMarkup } from "../mail/mail-markup.js";

const ld = (data: unknown) =>
  `<html><head><script type="application/ld+json">${typeof data === "string" ? data : JSON.stringify(data)}</script></head><body>Hi</body></html>`;
const offer = (more: object) => ({
  "@context": "http://schema.org/",
  "@type": "DiscountOffer",
  description: "20% off",
  ...more,
});
const invoice = (total: unknown) => ({
  "@context": "https://schema.org",
  "@type": "https://schema.org/Invoice",
  minimumPaymentDue: { "@type": "PriceSpecification", price: "$15.00" },
  totalPaymentDue: total,
});

describe("what a shop wrote into its mail for machines", () => {
  it("gives the code and the last day of its one offer", () => {
    const html = ld([
      offer({ discountCode: "BDAY-20-4471", availabilityEnds: "2027-01-31T23:59:59-08:00" }),
      { "@type": "Organization", logo: "https://shop.example/logo.png" },
    ]);
    expect(readMarkup(html).offer).toEqual({ code: "BDAY-20-4471", lastDay: "2027-01-31" });
  });

  it("takes an end at midnight as the end of the day before", () => {
    const html = ld(offer({ availabilityEnds: "2027-02-01T00:00:00+09:00" }));
    expect(readMarkup(html).offer).toEqual({ code: null, lastDay: "2027-01-31" });
  });

  it.each([
    [
      { "@type": "PriceSpecification", price: "$1,370.00" },
      { amount: 1370, currency: "USD" },
    ],
    [
      { price: 128400, priceCurrency: "KRW" },
      { amount: 128400, currency: "KRW" },
    ],
    [
      { value: "70.50", currency: "GBP" },
      { amount: 70.5, currency: "GBP" },
    ],
    [{ price: "70.50" }, null],
    [{ price: "about 70", priceCurrency: "USD" }, null],
    ["", null],
  ])("reads an invoice's total, never its minimum: %j", (total, want) => {
    expect(readMarkup(ld({ "@graph": [invoice(total)] })).total).toEqual(want);
  });

  it("reads the same from microdata", () => {
    const html = `
      <div itemscope itemtype="http://schema.org/Invoice">
        <meta itemprop="accountId" content="77"/>
        <div itemprop="minimumPaymentDue" itemscope itemtype="http://schema.org/PriceSpecification">
          <meta itemprop="price" content="$15.00"/></div>
        <div itemprop="totalPaymentDue" itemscope itemtype="http://schema.org/PriceSpecification">
          <span itemprop="price">$70.00</span></div>
      </div>
      <div itemscope itemtype="http://schema.org/DiscountOffer">
        <meta itemprop="discountCode" content="WELCOME-88"/>
        <time itemprop="availabilityEnds" datetime="2027-03-01T18:00:00Z"></time>
      </div>`;
    expect(readMarkup(html)).toEqual({
      offer: { code: "WELCOME-88", lastDay: "2027-03-01" },
      total: { amount: 70, currency: "USD" },
    });
  });

  it("says nothing when two of a kind differ, or the markup is broken", () => {
    const two = [invoice({ price: "$10.00" }), invoice({ price: "$20.00" })];
    expect(readMarkup(ld(two)).total).toBeNull();
    const codes = [offer({ discountCode: "AAAA1" }), offer({ discountCode: "BBBB2" })];
    expect(readMarkup(ld(codes)).offer).toBeNull();
    expect(readMarkup(ld('{"@type":"Invoice", schema.org'))).toEqual({ offer: null, total: null });
    expect(readMarkup(ld(offer({ discountCode: "<img src=x>" }))).offer?.code).toBeNull();
    expect(readMarkup(null)).toEqual({ offer: null, total: null });
  });

  it("costs little on hostile HTML", () => {
    const hostile = [
      `schema.org Invoice ${"<script ".repeat(60_000)}`,
      `schema.org Invoice ${'<div itemprop="a" '.repeat(30_000)}`,
      `schema.org Invoice ${'<b itemtype="http://schema.org/Invoice">'.repeat(12_000)}`,
      ld(`${"[".repeat(20_000)}"schema.org Invoice"${"]".repeat(20_000)}`),
      `schema.org Invoice ${'<script type="application/ld+json">'.repeat(14_000)}`,
    ];
    for (const html of hostile) {
      const before = process.cpuUsage();
      readMarkup(html);
      const { user } = process.cpuUsage(before);
      expect(user / 1000).toBeLessThan(150);
    }
  });

  it("fills in a coupon's code and last day, and never makes one", () => {
    const markup = { code: "BDAY-20-4471", lastDay: "2027-01-31" };
    const day = { labels: [], list: true, receivedDay: "2027-01-02" };
    const gift = {
      ...day,
      subject: "Happy birthday, Mina",
      body: "It's your birthday month. We've added a 20% off coupon just for you. Use it at checkout on your next order.",
    };
    expect(readCoupon(gift, markup)).toMatchObject({ percent: 20, ...markup });
    const sale = { ...day, subject: "Winter sale", body: "20% off everything for everyone." };
    expect(readCoupon(sale, markup)).toBeNull();
  });
});
