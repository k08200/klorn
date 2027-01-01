import { describe, expect, it } from "vitest";
import { checkFinished, type Standing } from "../mail-state/finished.js";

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
