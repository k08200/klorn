import { describe, expect, it } from "vitest";
import {
  isFormLayout,
  isFormSender,
  isOwnEnquiry,
  isOwnEnquirySentBack,
  readWebsiteForm,
  visitorAddress,
  visitorName,
} from "../mail/website-form.js";

const own = new Set(["me@shop.example.com"]);
const mail = (body: string, htmlBody?: string) => ({
  from: "Shop <noreply@shop.example.com>",
  body,
  htmlBody,
});
const address = (body: string, replyTo?: string, htmlBody?: string) =>
  visitorAddress(mail(body, htmlBody), { own, replyTo });

describe("visitorAddress", () => {
  it.each([
    [
      "Contact Form 7",
      "From: Jo Bloggs <jo@example.com>\nSubject: hi\n\nMessage Body:\nhow much\n\n--\nThis e-mail was sent from a contact form on Shop (https://shop.example.com)",
    ],
    ["label over value", "Name\nJo\n\nEmail\njo@example.com\n\nMessage\nHi"],
    ["tabs", "Name\tJo\nEmail\tjo@example.com\nMessage\thi"],
    ["bars", "| Name | Jo |\n| Email | jo@example.com |"],
    ["asterisks", "*Name:* Jo\n*Email:* jo@example.com\n*Message:* hi"],
    ["questions", "What's your name?\nJo\nWhat's your email address?\njo@example.com"],
    ["one line", "Name: Jo Email: jo@example.com Message: hi"],
    ["a link", "Name: Jo\nEmail: jo@example.com <mailto:jo@example.com>"],
    ["markdown", "Name: Jo\nEmail: [jo@example.com](mailto:jo@example.com)"],
    ["brackets", "[이름] 김철수\n[이메일] jo@example.com\n[내용] 얼마예요"],
    ["bullets", "■ 성함 : 김철수\n■ 메일주소 : jo@example.com\n■ 문의내용 : 견적"],
    [
      "question and answer",
      "Q. 이름\nA. 김철수\nQ. 이메일\nA. jo@example.com\nQ. 전달사항\nA. 견적",
    ],
    ["equals signs", "Name = Jo\nEmail = jo@example.com\nMessage = a = b"],
    ["a question for it", "Your names\nJo & Ann\nWhere can we reach you?\njo@example.com"],
    [
      "a name under from:",
      "This is an enquiry via https://shop.example.com/ from:\nJo Bloggs <jo@example.com>\n\nHi",
    ],
    ["the owner's own names", "Client | Jo\nPet | Rex\nContact | jo@example.com\nNote | how much?"],
    ["name beside it", "Your details\nJo Bloggs, jo@example.com\n\nYour message\nHi"],
    ["arrows", "[fullname] => Jo\n[mail] => jo@example.com\n[comments] => hi"],
    ["a dash", "Name — Jo\nMail — jo@example.com\nMessage — hi"],
    ["spaced labels", "이      름 : 김철수\n이  메  일 : jo@example.com"],
    [
      "numbered questions",
      "1. Who are you?\n> Jo\n\n2. What for?\n> A gate\n\n3. How do we get hold of you?\n> jo@example.com",
    ],
    ["typed twice", "Name: Jo\nEmail: jo@example.com\nConfirm email: JO@example.com"],
  ])("reads the email field: %s", (_, body) => {
    expect(isFormLayout(mail(body))).toBe(true);
    expect(address(body)).toBe("jo@example.com");
  });

  it("reads a table kept only as HTML, whose cells the stored text runs together", () => {
    const html =
      "<table><tr><th>Name</th><td>Jo</td></tr><tr><th>Email</th><td>jo@example.com</td></tr></table>";
    expect(address("NameJo\nEmailjo@example.com", undefined, html)).toBe("jo@example.com");
    // Without the HTML the address cannot be told from its label: none, never a wrong one.
    expect(address("NameJo\nEmailjo@example.com")).toBeNull();
  });

  it.each([
    ["no address", "Name: Jo\nPhone: 555-0100\nMessage: call me"],
    ["an empty field", "Name: Jo\nEmail:\nMessage: hi"],
    ["a broken one", "Name: Jo\nEmail: jo@\nMessage: hi"],
    ["no domain ending", "Name: Jo\nEmail: jo@example\nMessage: hi"],
    ["a no-reply one", "Name: Jo\nEmail: no-reply@example.com\nMessage: hi"],
    ["the user's own", "Name: Jo\nEmail: me@shop.example.com\nMessage: hi"],
    ["the sender's", "Name: Jo\nEmail: noreply@shop.example.com\nMessage: hi"],
    ["two that differ", "Name: Jo\nEmail: a@example.com\nMessage: hi\nEmail: b@example.com"],
    ["one in the message", "Name: Jo\nEmail:\nMessage: ask my colleague ann@example.com"],
    ["the tool's", "Name: Jo\nMessage: hi\nSupport email: help@example.com"],
    [
      "the shop's in a footer",
      "Name: Jo\nEmail: jo@@naver\nMessage: hi\n--\nShop / 문의메일 hi@example.org",
    ],
    ["the shop's under any label", "Name: Jo\nMessage: hi\nEmail: sales@shop.example.com"],
    [
      "an answer wanted elsewhere",
      "Name: Jo\nEmail: jo@example.com\nMessage: mailbox full, reply to ann@example.com",
    ],
    [
      "a field corrected in the message",
      "Name: Jo\nEmail: jo@example.com\nMessage: sorry, that one is old, it is ann@example.com now",
    ],
    ["one after the label's word", "Name: Jo\nMessage: hi\nQuestions? Write to a@example.com"],
  ])("takes none from %s", (_, body) => {
    expect(address(body)).toBeNull();
  });

  it("falls back to Reply-To, but never to a no-reply, own or sender's address", () => {
    const body = "Name: Jo\nMessage: hi";
    expect(address(body, "Jo <Jo@example.com>")).toBe("jo@example.com");
    expect(address(body, "no-reply@example.com")).toBeNull();
    expect(address(body, "me@shop.example.com")).toBeNull();
    expect(address(body, "Shop <noreply@shop.example.com>")).toBeNull();
    expect(address(body, "a@example.com, b@example.com")).toBeNull();
    expect(address(body, "a@example.com\r\nBcc: b@example.com")).toBeNull();
  });

  it("lets Reply-To settle a field that names two, never replace the one it names", () => {
    const two = "Email: a@example.com\nMessage: hi\nEmail: b@example.com";
    expect(address(two, "b@example.com")).toBe("b@example.com");
    expect(address(two, "c@example.com")).toBeNull();
    expect(address("Name: Jo\nEmail: a@example.com", "c@example.com")).toBe("a@example.com");
  });

  it("stays fast on text built to be slow", () => {
    const started = performance.now();
    for (const run of [
      "a".repeat(200_000),
      " ".repeat(200_000),
      "a@".repeat(100_000),
      "email:".repeat(40_000),
    ]) {
      address(`Name: Jo\nEmail: ${run}`, run);
      isFormLayout(mail(run));
      visitorName(mail(`Name: ${run}`));
    }
    expect(performance.now() - started).toBeLessThan(2_000);
  });
});

describe("the form itself", () => {
  it("is one only from a form's kind of sender", () => {
    for (const from of [
      "noreply@example.com",
      "wordpress@shop.example.com",
      "Shop <forms@example.com>",
      "info@shop.example.com",
      "me@shop.example.com",
    ]) {
      expect(isFormSender(from, own)).toBe(true);
    }
    expect(isFormSender("Jo Bloggs <jo@example.com>", own)).toBe(false);
    expect(isFormSender('"noreply" <jo@example.com>', own)).toBe(false);
  });

  it("is not one without fields", () => {
    expect(isFormLayout(mail("Your parcel is on its way.\nTrack it: https://example.com/t"))).toBe(
      false,
    );
  });

  it("tells the user's own enquiry, sent back to them", () => {
    const body = "Name: Me\nEmail: me@shop.example.com\nMessage: price for steel?";
    expect(isOwnEnquiry(mail(body), own)).toBe(true);
    expect(isOwnEnquiry(mail("Name: Jo\nEmail: jo@example.com"), own)).toBe(false);
  });

  it("tells it from a person's signature, where only the sender's address may be read", () => {
    const mine = new Set(["me@shop.example.com"]);
    const read = (from: string, body: string) =>
      readWebsiteForm({ from, body }, { mine, sentTo: mine });
    const signature =
      "Hi, the steel is in.\n\nTel: 555-0100\nEmail: ann@steel.example.org\n문의: 555-0101";
    expect(read("info@steel.example.org", signature)).toBeNull();
    expect(
      read("ann@shop.example.com", signature.replace("steel.example.org", "shop.example.com")),
    ).toBeNull();
    // The site sends from an address of the shop's own, whatever it is called.
    const form = "Name: Jo\nEmail: jo@example.com\nMessage: hi";
    expect(read("trophies@shop.example.com", form)?.typed).toBe("jo@example.com");
    expect(read("trophies@other.example.org", form)).toBeNull();
    expect(read("info@other.example.org", "Name: Jo\nMessage: hi")).toMatchObject({ typed: null });
  });

  it("takes strangers at one mail provider for no company", () => {
    const mine = new Set(["shop@gmail.com"]);
    const body = "Name: Jo\nEmail: jo@gmail.com\nMessage: hi";
    expect(
      readWebsiteForm({ from: "noreply@forms.example.com", body }, { mine, sentTo: mine })?.typed,
    ).toBe("jo@gmail.com");
  });

  it("shows a name only where one was typed", () => {
    expect(visitorName(mail("Name: Jo Bloggs\nEmail: jo@example.com"))).toBe("Jo Bloggs");
    expect(visitorName(mail("From: Jo Bloggs <jo@example.com>\nSubject: hi"))).toBe("Jo Bloggs");
    expect(visitorName(mail("From: jo@example.com\nSubject: hi"))).toBeNull();
    expect(visitorName(mail("이름\n김철수\n이메일\njo@example.com"))).toBe("김철수");
    expect(visitorName(mail("Name: https://example.com/win\nEmail: jo@example.com"))).toBeNull();
    expect(visitorName(mail(`Name: ${"a".repeat(80)}`))).toBeNull();
  });
});

describe("isOwnEnquirySentBack", () => {
  const mine = new Set(["me@shop.example.com"]);
  const sent = (body: string, from = "Parts <forms@parts.example.net>") =>
    isOwnEnquirySentBack({ from, body }, mine);

  it.each([
    ["under a heading", "Got it!\n\nContact\nme@shop.example.com\n\nNotes\nWhat do 200 cost?"],
    ["after a label", "Reply here: me@shop.example.com\nWhat do 200 cost?"],
  ])("sees the user's own address filled in %s", (_, body) => {
    expect(sent(body)).toBe(true);
  });

  it.each([
    ["the address it was sent to", "Sent to: me@shop.example.com\nName: Jo\nWhat do 200 cost?"],
    ["the address after To", "To: me@shop.example.com\nName: Jo\nWhat do 200 cost?"],
    ["one in a sentence", "Jo wrote to me@shop.example.com.\nWhat do 200 cost?"],
  ])("does not take %s for it", (_, body) => {
    expect(sent(body)).toBe(false);
  });

  it("never says so of the user's own site or a person", () => {
    const body = "Contact\nme@shop.example.com\nWhat do 200 cost?";
    expect(sent(body, "Shop <web@shop.example.com>")).toBe(false);
    expect(sent(body, "Jo <jo@example.com>")).toBe(false);
  });
});
