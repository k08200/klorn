/**
 * Codes that let somebody in or prove who they are (mail/access-code.ts) are no
 * coupon's: from the rules and from the model's answer alike, whatever free thing the
 * mail speaks of besides. All mail is made up.
 */

import { describe, expect, it } from "vitest";
import { readCoupon } from "../mail/coupon-facts.js";
import { maskMail, parseValueAnswer } from "../mail/value-ask.js";
import { COUPON_CODES, LETTING_IN } from "./fixtures/access-mails.js";

const DAY = "2026-12-30";
const read = (subject: string, body: string) =>
  readCoupon({ subject, body, labels: [], list: false, receivedDay: DAY });
/** The model takes the mail's one code for a gift's. */
const answered = (subject: string, body: string, gift: Record<string, unknown> = {}) => {
  const masked = maskMail({ from: "a@shop.example", subject, body });
  expect(masked.codes).toHaveLength(1);
  const given = { kind: "coupon", words: subject, worth: null, until: null, code: 1, ...gift };
  return parseValueAnswer(JSON.stringify({ gift: given, bill: null }), masked, DAY).gift;
};

const LETS_IN: [name: string, subject: string, body: string][] = [
  [
    "an address to confirm",
    "Welcome to Acme",
    "Thank you for signing up for your free account.\nEnter code AB12CD to confirm your email.\nThe code is valid for 10 minutes.",
  ],
  [
    "an address to confirm, and a free plan",
    "Confirm your email",
    "Welcome to Notely. Thank you for joining our free plan. To confirm your address, enter the code 7GK-2QX when you sign in.",
  ],
  [
    "an account to activate",
    "Your activation code",
    "Welcome to Acme! Thanks for joining. Your free plan is ready.\nUse code K7QX-92MD to activate it when you sign in.",
  ],
  [
    "a new device",
    "New device sign-in",
    "Welcome back! Enter code 77G-41K to finish. This free security check is valid for 10 minutes.",
  ],
  [
    "a booking, a free drink with it",
    "Your booking is confirmed",
    "Thank you for your booking.\nYour code is XK42PL. Show it at the door.\nFree cancellation until January 12.\nA free drink is included.",
  ],
  [
    "a door",
    "Reservation confirmed",
    "Thanks for your reservation. Enter door code 48A-19 when you arrive. Free Wi-Fi and free coffee in the lobby.",
  ],
  [
    "guest Wi-Fi",
    "You're in: guest Wi-Fi",
    "Thanks for your stay. Free internet access: use code WIFI2027 when you sign in. Valid until January 3.",
  ],
  [
    "a parcel locker",
    "Your parcel is waiting",
    "Thank you for your order. Use pickup code 7F3K9Q at the locker by January 3. Free returns within 30 days.",
  ],
  [
    "an order to collect",
    "Your order is ready for pickup",
    "Thank you for your order! It's ready at our Main St store.\nShow code 7F3K9Q at the counter. We hold it until January 7. Returns are free within 30 days.",
  ],
  [
    "an event",
    "Your event ticket",
    "Thank you for your order. Here is your free ticket. Entry code: ZX81-QQ. Valid until January 9.",
  ],
  [
    "a meeting",
    "Your meeting link",
    "Thanks for your time. Join free call here. Use code MEET-2231 when you join.",
  ],
  [
    "a sign-up, in Korean",
    "Acme 가입을 환영합니다",
    "가입해 주셔서 감사합니다. 무료 이용을 시작하려면 코드 AB12CD를 입력하세요.",
  ],
  [
    "a parcel locker, in Korean",
    "택배가 도착했습니다",
    "주문하신 상품이 도착했습니다. 보관함 비밀번호 코드: A1B2C3. 무료 보관은 1월 3일까지입니다. 무료 이용 후 찾아가세요.",
  ],
  [
    "a parcel locker, in Chinese",
    "您的包裹已到",
    "感谢您的订购。取件码：7F3K9Q，请于1月3日前到柜机取件。免费保管三天。",
  ],
];

describe("a code that lets somebody in", () => {
  it.each(LETS_IN)("is no coupon: %s", (_name, subject, body) => {
    expect(read(subject, body)).toBeNull();
  });

  it.each(
    LETS_IN.filter(([name]) => name !== "a sign-up, in Korean"),
  )("is not kept when the model takes it for one: %s", (_name, subject, body) => {
    expect(answered(subject, body)?.code ?? null).toBeNull();
  });

  it("is left out of a real coupon in the same mail, with its last day", () => {
    const body =
      "Your order is ready for pickup. Pickup code: 7F3K9Q, valid until January 5.\nWe're sorry for the delay: we've added a $10 store credit to your account.";
    expect(read("Your order", body)).toMatchObject({
      kind: "credit",
      value: { amount: 10, currency: "USD" },
      code: null,
      lastDay: null,
    });
    const gift = { kind: "credit", words: "$10 store credit", worth: "$10" };
    expect(answered("Your order", body, gift)).toMatchObject({
      code: null,
      value: { amount: 10, currency: "USD" },
    });
  });
});

describe("a coupon's own code", () => {
  it.each([
    [
      "on signing up",
      "Welcome to Acme",
      "Thanks for signing up. Here is 10% off your first order: use code HELLO-10X when you sign in at checkout.",
      "HELLO-10X",
    ],
    [
      "activated in the account",
      "Your birthday",
      "Happy birthday! We've added a $20 gift card for you.\nGFT-20X9-AB\nActivate it in your account.",
      "GFT-20X9-AB",
    ],
    [
      "beside a booking's",
      "Your booking is confirmed",
      "Booking code: XK42PL.\nSorry about the change. Your voucher code: STAY-7F3K gives you 20% off your next stay.",
      "STAY-7F3K",
    ],
  ])("is kept: %s", (_name, subject, body, code) => {
    expect(read(subject, body)?.code).toBe(code);
  });
});

describe("ten coupons and ten codes that let in, written after the rules", () => {
  it.each(COUPON_CODES.map((mail) => [mail.name, mail] as const))("keeps: %s", (_name, mail) => {
    const { percent, value, code, lastDay } = mail.want ?? {};
    expect(read(mail.subject, mail.body)).toMatchObject({
      percent: percent ?? null,
      value: value ? { amount: value[0], currency: value[1] } : null,
      code,
      lastDay,
    });
  });
  it.each(LETTING_IN.map((mail) => [mail.name, mail] as const))("leaves: %s", (_name, mail) => {
    expect(read(mail.subject, mail.body)).toBeNull();
    expect(answered(mail.subject, mail.body)?.code ?? null).toBeNull();
  });
});

describe("how long a code and an amount may be", () => {
  const body = (gift: string) =>
    `We're sorry for the delay. We've added ${gift} to your account. Valid until January 31, 2027.`;
  const LONG = "ABCDEFGHIJKLMNOP-ABCDEFGHIJKLMNOP-ABCDEFGHIJKLMN";

  it("a code longer than its column is not kept, and is still hidden from the model", () => {
    const mail = body(`a 15% off coupon: ${LONG}`);
    expect(read("A gift", mail)).toMatchObject({ percent: 15, code: null });
    const masked = maskMail({ from: "a@shop.example", subject: "A gift", body: mail });
    expect(masked.body).not.toContain(LONG);
    expect(answered("A gift", mail)).toMatchObject({ code: null });
  });

  it("an amount nobody is given is none", () => {
    for (const amount of ["$999,999,999,999,999", "$100,000,001"]) {
      expect(read("A gift", body(`a ${amount} credit`))?.value ?? null).toBeNull();
      const gift = { kind: "credit", words: `a ${amount} credit`, worth: amount };
      const mail = { from: "a@shop.example", subject: "A gift", body: body(`a ${amount} credit`) };
      const raw = JSON.stringify({ gift: { ...gift, until: null, code: null }, bill: null });
      expect(parseValueAnswer(raw, maskMail(mail), DAY).gift?.value ?? null).toBeNull();
    }
    expect(read("A gift", body("a ₩50,000 credit"))?.value?.amount).toBe(50_000);
  });
});
