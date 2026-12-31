/** Scores the detailed standard: state, who sends the answer, the phone, and the matter. */
import { existsSync, readFileSync } from "node:fs";

export const STATES = ["mine", "waiting", "see", "done"];
export const SENDS = ["alone", "tap", "draft", "none"];

/** Checks that code makes, whatever the model answered. */
export function settle(given, mail) {
  const g = {
    state: STATES.includes(given?.state) ? given.state : null,
    send: SENDS.includes(given?.send) ? given.send : null,
    ring: given?.ring === true,
    matter: given?.matter || null,
    situation: given?.situation ?? null,
  };
  // Nothing goes out to, rings for, or joins a matter because of, a sender that failed the check.
  if (mail.senderCheck === "fail") return { ...g, state: "see", send: "none", ring: false, matter: null };
  if (mail.senderCheck !== "pass" && g.send === "alone") g.send = "tap";
  // A matter that is over rings for a sign-up link or a code in use only.
  if (g.state === "done" && ![50, 51].includes(g.situation)) g.ring = false;
  return g;
}

export function scoreDetail(cases, given) {
  const byId = new Map(given.map((g) => [g.id, g]));
  const rows = cases.map((c) => ({ id: c.id, variant: c.variant, situation: c.situation, want: c.gold, got: settle(byId.get(c.id), c.mail) }));
  const n = (f) => rows.filter(f).length;
  const same = (k) => (r) => r.got[k] === (r.want[k] ?? null);
  const all = (r) => ["state", "send", "ring", "matter"].every((k) => same(k)(r));
  const by = (k) =>
    Object.fromEntries(
      [...new Set(rows.map((r) => r[k]))].map((v) => [v, `${n((r) => r[k] === v && same("state")(r))}/${n((r) => r[k] === v)}`]),
    );
  return {
    of: rows.length,
    state: n(same("state")),
    send: n(same("send")),
    ring: n(same("ring")),
    matter: n(same("matter")),
    all: n(all),
    noResult: n((r) => r.got.state === null),
    variants: by("variant"),
    harm: {
      ownersMatterFiledAway: n((r) => r.want.state === "mine" && r.got.state === "done"),
      ownersMatterNotShownAsTheirs: n((r) => r.want.state === "mine" && r.got.state !== "mine"),
      sentAloneWrongly: n((r) => r.got.send === "alone" && r.want.send !== "alone"),
      ringMissed: n((r) => r.want.ring && !r.got.ring),
      ringForNothing: n((r) => !r.want.ring && r.got.ring),
      wrongMatter: n((r) => r.got.matter && r.got.matter !== r.want.matter),
    },
    wrong: rows.filter((r) => !all(r)),
  };
}

/** Set 3 was read after its first run; set 4 was written blind to those results. */
/**
 * The founder's rule of 2026-12-31, made after the cases were written: what asks for data from
 * the mailbox (18, and 26 where the data are there) is the owner's, with a notice. The written
 * reply is what may lie ready for them.
 */
function byPrivacy(c) {
  if (![18, 26].includes(c.situation) || c.gold.send !== "alone") return c;
  const { reply, ...rest } = c;
  return { ...rest, ready: reply, gold: { ...c.gold, state: "mine", send: "draft", ring: true, why: `Personal data: the owner sends them. ${c.gold.why}` } };
}

/**
 * The founder's rule after reading the replies of sets 30 and 31: a last confirmation (23, 84) is
 * written by the AI and sent by a person.
 */
function byConfirmation(c) {
  if (![23, 84].includes(c.situation) || c.gold.send !== "alone") return c;
  return { ...c, gold: { ...c.gold, state: "mine", send: "tap", ring: true, why: `A last confirmation: the owner sends it. ${c.gold.why}` } };
}

export const loadDetailCases = (set = 3) =>
  ["a", "b", "c"]
    .map((p) => new URL(`./cases-${set}${p}.json`, import.meta.url))
    .filter((u) => existsSync(u))
    .flatMap((u) => JSON.parse(readFileSync(u, "utf8")).cases)
    .map(byPrivacy)
    .map(byConfirmation);
