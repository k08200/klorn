import { describe, expect, it } from "vitest";
import { checkFinished, lastDayIn, promisedDay, type Standing } from "../mail-state/finished.js";
import { readOwnWords } from "../mail-state/own-words.js";
import { afterOwnReading, parsePoints, turnOf } from "../mail-state/points.js";
import { parseOwnAnswer } from "../mail-state/prompt.js";

const at = new Date("2027-05-04T10:00:00+09:00");

function said(situation: number, body: string, before: Standing | null = null, outsider = false) {
  const { state, reason, keeps } = checkFinished(
    { state: "done", reason: `s${situation}`, ring: false },
    { before, subject: "s", body, at, timeZone: "Asia/Seoul", outsider },
  );
  return keeps ? `keeps ${state}` : `${state} ${reason}`;
}
const waits = (reason: string): Standing => ({ state: "waiting", reason });

describe("done needs evidence", () => {
  it.each([
    [2, "네, 6일 3시로 하겠습니다. 그때 뵙겠습니다.", "done s2"],
    [2, "5월 6일 오후 3시에 2층으로 와 주세요.", "done s2"],
    [2, "좋습니다. 자료는 내일까지 보내드릴게요.", "waiting owed"],
    [2, "Great, Thursday at 3 works. Could you bring the keys?", "mine left"],
    [11, "감사합니다. 좋은 하루 보내세요!", "done s11"],
    [11, "잘 부탁드립니다.", "done s11"],
    [11, "Thanks! Let me know if you have any questions.", "done s11"],
    [11, "谢谢！我会在5月7日之前把表格发给您。", "waiting owed"],
    [15, "We cannot approve this. You may appeal by 14 May 2027.", "mine left"],
    [28, "오늘 오전에 환불해 드렸습니다.", "done s28"],
    [15, "답이 늦었습니다. 请见谅。", "done s15"],
    [15, "아쉽게도 이번에는 함께하지 못하게 되었습니다.", "done s15"],
    [61, "Your order was cancelled. The refund will arrive by 14 May 2027.", "waiting owed"],
    [59, "출고되었습니다. 내일 도착 예정입니다.", "waiting s59"],
    [59, "배송이 완료되었습니다.", "done s59"],
    [51, "Your code is 123456. Please enter it by tomorrow?", "done s51"],
  ] as const)("s%s: %s", (situation, body, expected) => {
    expect(said(situation, body)).toBe(expected);
  });

  it("what stood before counts", () => {
    expect(said(11, "고맙습니다!", waits("asked"))).toBe("keeps waiting");
    expect(said(11, "고맙습니다!", waits("s7"))).toBe("keeps waiting");
    expect(said(11, "고맙습니다!", waits("sent"))).toBe("done s11");
    expect(said(11, "고맙습니다!", { state: "mine", reason: "promised" })).toBe("keeps mine");
    expect(said(38, "결제되었습니다.", waits("s59"))).toBe("keeps waiting");
    expect(said(38, "결제되었습니다.", { state: "mine", reason: "s36" })).toBe("done s38");
    expect(said(38, "결제되었습니다.", waits("s36"), true)).toBe("done s38");
    expect(said(38, "결제되었습니다.", waits("s7"), true)).toBe("keeps waiting");
    expect(said(38, "환불이 입금되었습니다.", waits("s40"))).toBe("done s38");
  });
});

describe("only to read, or to be paid", () => {
  const see: Settled = { state: "see", reason: "s35", ring: false };
  it.each([
    ["see", "Your plan renews on May 20. We will charge the card on file."],
    ["see", "5월 15일에 등록하신 계좌에서 출금될 예정입니다."],
    ["see", "本期费用将于5月20日自动扣款。"],
    ["mine", "Invoice 88: total $90. Payment due May 20, online or by phone."],
    ["mine", "5월 20일까지 입금해 주셔야 자리가 확정됩니다."],
    ["mine", "请于5月20日前缴费，逾期将取消名额。"],
    ["mine", "이번 달 청구 금액 41,000원"],
  ] as const)("%s: %s", (state, body) => {
    const evidence = {
      before: null,
      subject: "",
      body,
      at,
      timeZone: "Asia/Seoul",
      outsider: false,
    };
    expect(checkFinished(see, evidence).state).toBe(state);
  });
});

describe("a booking that is no parcel", () => {
  const done: Settled = { state: "done", reason: "s59", ring: false };
  it.each([
    ["done", "The hall is yours on Saturday 15 May, nothing to sign."],
    ["waiting", "Your order is confirmed. Tracking follows."],
    ["done", "您的包裹已完成配送。"],
  ] as const)("%s: %s", (state, body) => {
    const evidence = {
      before: null,
      subject: "",
      body,
      at,
      timeZone: "Asia/Seoul",
      outsider: false,
    };
    expect(checkFinished(done, evidence).state).toBe(state);
  });
});

describe("the points of a matter", () => {
  const nobody = (words: string, points: object[] = []) =>
    parsePoints({ points, next: "nobody", words });
  const open = (by: "owner" | "them") => ({ by, what: "the key", now: "open" });

  it("is over only with words that stand in the mail, and with no point left", () => {
    const body = "The key is at the desk.\n\nOn Mon, Ana wrote:\n> Nobody has to do anything";
    const turn = (answer: ReturnType<typeof nobody>) => answer && turnOf(answer, body);
    expect(turn(nobody("the key is at the desk"))).toBe("done");
    expect(turn(nobody("The key was handed over"))).toBeNull();
    expect(turn(nobody("Nobody has to do anything"))).toBeNull();
    expect(turn(nobody(""))).toBeNull();
    expect(turn(nobody("The key is at the desk", [open("owner")]))).toBe("mine");
    expect(turn(nobody("The key is at the desk", [open("them")]))).toBe("waiting");
  });

  it("a point that cannot be read makes the whole answer useless", () => {
    expect(
      parsePoints({ points: [{ by: "me", what: "x" }], next: "nobody", words: "x" }),
    ).toBeNull();
    expect(parsePoints({ next: "nobody", words: "x" })).toBeNull();
  });

  it.each([
    ["done", "The key is at the desk, take it any time.", "s79", "Where is the key?"],
    [null, "The key is at the desk. I'll send the list by Friday.", "s79", "Where is the key?"],
    ["waiting", "The key is at the desk. Could you bring the lamp?", "s79", "Where is the key?"],
    ["waiting", "The key is at the desk, I'm not sure about the lamp.", "s79", "Where is the key?"],
    ["mine", "The bill has come, all fine.", "s79", "Amount due: $80. Payment due 20 May."],
    ["mine", "The bill has come, all fine.", "pay", ""],
    ["done", "The bill is paid, receipt attached.", "s79", "Amount due: $80. Payment due 20 May."],
  ] as const)("the user's own mail, read as over: %s for %s", (state, text, reason, lastMail) => {
    const answer = nobody(text.slice(0, 20));
    const words = readOwnWords(text, at, "Asia/Seoul");
    const before = { state: "mine" as const, reason };
    expect(answer && afterOwnReading(answer, { text, words, before, lastMail })).toBe(state);
  });

  it.each([
    ["done", "waiting", "asked", "done", "Sold it on Sunday to a neighbour."],
    ["waiting", "waiting", "asked", "done", "We could not find it yet.", "them"],
    ["mine", "mine", "promised", "done", "Thanks, all settled here."],
    ["mine", "mine", "pay", "done", "Thanks, all settled here."],
    ["mine", "waiting", "asked", "waiting", "And where do you live?", "owner"],
  ] as const)("an incoming mail: %s after %s (%s)", (expected, state, reason, settled, body, by?) => {
    const evidence = {
      before: { state, reason },
      subject: "",
      body,
      at,
      timeZone: "Asia/Seoul",
      outsider: false,
      points: nobody(body.slice(0, 15), by ? [open(by)] : []),
    };
    const given = { state: settled, reason: settled === "done" ? "s28" : "s7", ring: false };
    expect(checkFinished(given, evidence).state).toBe(expected);
    // By a mail that came in from elsewhere nothing of it is closed.
    expect(
      checkFinished({ ...given, state: "done", reason: "s28" }, { ...evidence, outsider: true })
        .state,
    ).not.toBe("done");
  });

  it("needs no proof for an own mail in which the rules see nothing open, and asks beat a point", () => {
    const own = (text: string, answer: ReturnType<typeof nobody>) =>
      answer &&
      afterOwnReading(answer, {
        text,
        words: readOwnWords(text, at, "Asia/Seoul"),
        before: { state: "mine", reason: "s79" },
        lastMail: "Where is the key? When do you come?",
      });
    const answered = { ...open("owner"), now: "answered" };
    expect(own("Under the red pot. On the 8th.", nobody("", [answered, answered]))).toBe("done");
    // Two were asked, and it speaks of one.
    expect(own("Under the red pot.", nobody("", [answered]))).toBeNull();
    expect(own("Under the red pot, but I don't know the day yet.", nobody(""))).toBeNull();
    expect(own("Under the red pot. Which door is it?", nobody("", [open("owner")]))).toBe(
      "waiting",
    );
    expect(own("Under the red pot.", nobody("", [open("owner")]))).toBe("mine");
    const onlySaid = parsePoints({ points: [], next: "owner", words: "" });
    expect(own("Under the red pot.", onlySaid)).toBeNull();
  });

  const incoming = (body: string, points: ReturnType<typeof nobody>, settled: object) =>
    checkFinished({ state: "mine", reason: "s79", ring: false, ...settled } as never, {
      before: { state: "waiting", reason: "asked" },
      subject: "",
      body,
      at,
      timeZone: "Asia/Seoul",
      outsider: false,
      points,
    });

  it("a mail that asks for something is never over, whatever was settled before it", () => {
    const body = "We take the boots back. Please put them outside the door.";
    const over = nobody("We take the boots back");
    expect(incoming(body, over, {}).state).toBe("mine");
    expect(incoming(body, over, { state: "waiting", reason: "s7" }).state).toBe("waiting");
    expect(incoming("The boots came back.", nobody("The boots came back"), {}).state).toBe("done");
    // An answer that left something out is the user's to ask again.
    const half = nobody("", [open("them")]);
    expect(incoming("The bench is yours.", half, { reason: "s6" }).state).toBe("mine");
  });

  it("rings when it asks for something by today or tomorrow", () => {
    const rings = (body: string) => incoming(body, null, {}).ring;
    expect(rings("Please choose a time by tomorrow.")).toBe(true);
    expect(rings("Please choose a time within three weeks.")).toBe(false);
    expect(rings("Please choose a time. We will send the list tomorrow.")).toBe(false);
    expect(rings("The shop is open tomorrow.")).toBe(false);
  });

  const answered = (by: "owner" | "them", now = "answered") => ({ by, what: "a", now });

  it("a question of the user's that was passed over is theirs to ask again", () => {
    const half = nobody("", [open("them"), answered("them")]);
    const done = { state: "done", reason: "s2" };
    expect(incoming("The bench is yours on the 9th.", half, done)).toMatchObject({
      state: "mine",
      reason: "s6",
    });
    // Nothing was answered yet, or they say that they see to it: it goes on waiting.
    const waiting = { state: "waiting", reason: "s7" };
    expect(incoming("The bench is yours.", half, waiting).state).toBe("waiting");
    for (const more of ["We will send you the key list.", "열쇠는 내일까지 보내드릴게요."]) {
      expect(incoming(`The bench is yours. ${more}`, half, done).state, more).toBe("waiting");
    }
  });

  it("a promise is given back only in plain words, and money never", () => {
    const given = (body: string, reason: string, now = "withdrawn") =>
      checkFinished({ state: "mine", reason: "still", ring: false }, {
        before: { state: "mine", reason },
        subject: "Re: the lamp",
        body,
        at,
        timeZone: "Asia/Seoul",
        outsider: false,
        points: nobody(body.slice(0, 20), [answered("owner", now)]),
      } as never).state;
    expect(given("I found a lamp at home, no need to look for yours.", "promised")).toBe("done");
    expect(given("램프는 이미 구했어요. 안 보내셔도 돼요.", "promised")).toBe("done");
    expect(given("Thank you, that is so kind of you.", "promised")).toBe("mine");
    expect(given("No need to look for the lamp. Could you bring the key?", "promised")).toBe(
      "mine",
    );
    expect(given("No need to hurry, whenever it suits.", "promised", "answered")).toBe("mine");
    expect(given("No need to call us about it.", "pay")).toBe("mine");
  });

  it("the subject of a notice counts as its words, that of a reply does not", () => {
    const under = (subject: string) =>
      turnOfNotice(subject, nobody("Your deposit was returned", [answered("them")]));
    const turnOfNotice = (subject: string, points: ReturnType<typeof nobody>) =>
      checkFinished(
        { state: "waiting", reason: "s40", ring: false },
        {
          before: { state: "waiting", reason: "s40" },
          subject,
          body: "Amount: 40.00",
          at,
          timeZone: "Asia/Seoul",
          outsider: false,
          points,
        },
      ).state;
    expect(under("Your deposit was returned")).toBe("done");
    expect(under("Re: Your deposit was returned")).toBe("waiting");
  });

  it("an answer without its last field is read by its points", () => {
    const next = (...points: object[]) => parsePoints({ points })?.next;
    expect(next(answered("them"))).toBe("nobody");
    expect(next(answered("them"), open("them"))).toBe("them");
    expect(next(open("them"), open("owner"))).toBe("owner");
    expect(parsePoints({ points: [] })).toBeNull();
    const wrapped = JSON.stringify({ arguments: { points: [open("owner")], next: "owner" } });
    expect(parseOwnAnswer(wrapped)?.open).toHaveLength(1);
  });

  it("whoever wants no answer waits for none, but what is theirs stays", () => {
    const own = (text: string, by: "owner" | "them") => {
      const answer = nobody("", [open(by)]);
      const before = { state: "mine" as const, reason: "s79" };
      const words = readOwnWords(text, at, "Asia/Seoul");
      return answer && afterOwnReading(answer, { text, words, before, lastMail: "" });
    };
    for (const text of [
      "It is in the shed. No reply needed.",
      "창고에 뒀어요. 답장 안 하셔도 돼요.",
    ]) {
      expect(own(text, "them"), text).toBe("done");
      expect(own(text, "owner"), text).toBe("mine");
    }
    expect(own("It is in the shed.", "them")).toBe("waiting");
  });

  it("a day on which something is handed over is a promise, without the word will", () => {
    const kind = (text: string) => readOwnWords(text, at, "Asia/Seoul")?.kind;
    expect(kind("I write the list and you have it on Friday.")).toBe("promise");
    expect(kind("好的。5月9日扫好发你。")).toBe("promise");
    expect(kind("Yes, we come by bus on Friday.")).not.toBe("promise");
  });

  it("the day somebody promised something for goes before the day it is about", () => {
    const body = "Let us meet on May 20. I will find the tape and send it by May 12.";
    expect(promisedDay(body, at, "Asia/Seoul")?.toISOString().slice(0, 10)).toMatch(
      /^2027-05-1[12]/,
    );
    expect(lastDayIn("서류를 5월 7일까지 보내 주세요.", at, "Asia/Seoul")).not.toBeNull();
    expect(lastDayIn("5월 7일까지 보내드리겠습니다.", at, "Asia/Seoul")).toBeNull();
  });
});
