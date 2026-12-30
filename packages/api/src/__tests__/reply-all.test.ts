import { describe, expect, it } from "vitest";
import { replyAllFor } from "../mail/reply-all.js";

const OWN = new Set(["me@studio.example", "hana.kim@gmail.com"]);
const mail = {
  from: "Seoyeon <seoyeon@partner.example>",
  to: "me@studio.example, Min <min@partner.example>",
  cc: '"Park, Jun" <jun@office.example>',
  fromList: false,
};
const addresses = (value: ReturnType<typeof replyAllFor>) => value?.people.map((p) => p.address);

describe("replyAllFor", () => {
  it("names the other To and Cc people in order, without the sender and the user", () => {
    expect(replyAllFor(mail, OWN)).toEqual({
      people: [
        { address: "min@partner.example", name: "Min", list: false },
        { address: "jun@office.example", name: "Park, Jun", list: false },
      ],
      noReply: [],
      ownLeftOut: true,
      incomplete: false,
    });
  });

  it("knows the user's own address under a plus tag, other case and Gmail's dots", () => {
    const to =
      "ME+shop@Studio.example, hanakim@googlemail.com, H.a.n.a.Kim+x@gmail.com, a@b.example";
    expect(addresses(replyAllFor({ ...mail, to, cc: null }, OWN))).toEqual(["a@b.example"]);
  });

  it("does not treat a dotted address outside Gmail as the user's", () => {
    const own = new Set(["ab@studio.example"]);
    expect(addresses(replyAllFor({ ...mail, to: "a.b@studio.example", cc: null }, own))).toEqual([
      "a.b@studio.example",
    ]);
  });

  it("counts a person once, and never the sender again", () => {
    const cc = "MIN@partner.example, seoyeon@partner.example, jun@office.example";
    expect(addresses(replyAllFor({ ...mail, cc }, OWN))).toEqual([
      "min@partner.example",
      "jun@office.example",
    ]);
  });

  it("is not offered when nobody else is on the mail, or the user wrote it", () => {
    expect(replyAllFor({ ...mail, to: "me@studio.example", cc: null }, OWN)).toBeNull();
    expect(replyAllFor({ ...mail, to: "undisclosed-recipients:;", cc: null }, OWN)).toBeNull();
    expect(replyAllFor({ ...mail, from: "Me <me@studio.example>" }, OWN)).toBeNull();
  });

  it("leaves out no-reply addresses and says so", () => {
    const answer = replyAllFor({ ...mail, cc: "no-reply@shop.example" }, OWN);
    expect(addresses(answer)).toEqual(["min@partner.example"]);
    expect(answer?.noReply).toEqual(["no-reply@shop.example"]);
  });

  it("marks a mailing list by its address, or by list mail's one To address", () => {
    const list = (to: string, fromList: boolean) =>
      replyAllFor({ ...mail, to, cc: "jun@office.example", fromList }, OWN)?.people.map(
        (p) => p.list,
      );
    expect(list("team@googlegroups.com", false)).toEqual([true, false]);
    expect(list("dev@lists.project.example", false)).toEqual([true, false]);
    expect(list("dev@project.example", true)).toEqual([true, false]);
    expect(list("dev@project.example, min@partner.example", true)).toEqual([false, false, false]);
  });

  it("reads a display name holding another address as a name, never as a recipient", () => {
    const to = '"<victim@target.example>" <min@partner.example>';
    expect(addresses(replyAllFor({ ...mail, to, cc: null }, OWN))).toEqual(["min@partner.example"]);
  });

  it("says when an address could not be read, instead of dropping it silently", () => {
    const answer = replyAllFor({ ...mail, cc: "Jun <jun@office.example> <x@y.example>" }, OWN);
    expect(addresses(answer)).toEqual(["min@partner.example"]);
    expect(answer?.incomplete).toBe(true);
  });

  it("stops at a bound on a mail to a crowd, and says it is not everyone", () => {
    const to = Array.from({ length: 500 }, (_, i) => `p${i}@crowd.example`).join(", ");
    const answer = replyAllFor({ ...mail, to, cc: null }, OWN);
    expect(answer?.people).toHaveLength(100);
    expect(answer?.incomplete).toBe(true);
  });
});
