// @ts-nocheck: a port, kept word for word so that later changes carry over file by file.
// Source: benchmark/mail-flow/personal.mjs of the mail-flow benchmark. Changed: the formatting only.
// person.ts holds the types and the product's own part.
/**
 * One standard for everybody, and on top of it each person's own.
 *
 * ONTOLOGY  Every mail is described with the same few concepts, each with a more general one
 *           above it: address < company < everybody, kind < family < any reply. What is
 *           learned about one point can then be used, more carefully, for its neighbours.
 *
 * VENN      A reply goes out alone only where four sets overlap:
 *             V  the other side is verified and known
 *             F  every fact in it is shown in a mail
 *             H  what it sets going is shown to be harmless
 *             P  this person lets the AI do it
 *           V, F and H are the common standard (reply-plan.mjs). Only P is learned.
 *
 * LEARNING  Each thing the person does is evidence: sent as written, changed, refused, undone.
 *           Consent widens slowly and narrows at once. Nothing learned moves V, F or H.
 */

/** What the person did with a reply. */
export const GOOD = ["sent_as_written", "left_alone"];
export const BAD = ["changed_content", "refused", "undone"];
/** A changed tone says nothing about whether the AI may answer. */
export const NEUTRAL = ["changed_tone", "ignored"];

/**
 * Why it was not sent as written, when that is known (their-words.mjs). Then it does not stop for
 * weeks: the next one of that kind to that house is shown first, and once one of them went as
 * written the AI answers alone again. Only "I write to them myself" closes it.
 */
const TO_LEARN = ["wrong", "not_needed"];

const DAY = 86_400_000;
/** Tastes drift: evidence counts half after this many days. */
export const HALF_LIFE_DAYS = 120;
/** After an objection nothing goes alone at that point for this long, whatever came before. */
export const PAUSE_DAYS = 30;

/** Everybody can have an address here, so the address itself is the "company". */
const SHARED =
  /^(gmail|googlemail|naver|daum|hanmail|kakao|nate|outlook|hotmail|live|yahoo|icloud|me|proton|protonmail|qq|163|126|foxmail)\./;
/** co.kr, com.cn, co.uk: the name of the company is one part further left. */
const TWO_PART = /\.(co|com|or|ne|go|ac|re|pe|net|org|gov|edu)\.[a-z]{2}$/;
export function companyOf(address) {
  const a = address.toLowerCase();
  const domain = a.split("@")[1] ?? "";
  if (SHARED.test(domain)) return a;
  return domain
    .split(".")
    .slice(TWO_PART.test(domain) ? -3 : -2)
    .join(".");
}

/**
 * What there is, what stands above it, and who may change it. "by: person" is learned from
 * what they do; "by: standard" is the same for everybody and no habit moves it.
 */
export const ONTOLOGY = {
  who: { address: "company", company: "everybody" },
  // A reply tells something, asks something, agrees to something or closes the matter.
  reply: {
    give: "tells",
    handover: "tells",
    ask_again: "asks",
    send_by_mail: "asks",
    refund_late: "asks",
    same_yes: "agrees",
    thanks: "closes",
    offer_times: "times",
    confirm_time: "times",
  },
  sets: {
    V: { is: "the other side is verified and known", by: "standard" },
    F: { is: "every fact is shown in a mail", by: "standard" },
    H: { is: "what it sets going is harmless", by: "standard" },
    P: { is: "this person lets the AI do it", by: "person" },
  },
};

/**
 * The points a mail lies under, from the most particular to the most general. `need`: how sure
 * we must be there; `companies` and `kinds`: how widely it must have been seen to speak for all.
 */
export function levelsOf({ address, kind }) {
  const a = address.toLowerCase();
  const company = companyOf(a);
  const family = ONTOLOGY.reply[kind] ?? kind;
  return [
    { level: "this address, this kind", key: `${a}|${kind}`, need: 0.7, companies: 1 },
    { level: "this company, this kind", key: `${company}|${kind}`, need: 0.75, companies: 1 },
    {
      level: "this company, this family",
      key: `${company}|${family}/`,
      need: 0.8,
      companies: 1,
      kinds: 2,
      closes: false,
    },
    // One bad reply may be bad luck; two different kinds refused mean "not to them". It only closes.
    {
      level: "this company, any reply",
      key: `${company}|*`,
      need: Number.POSITIVE_INFINITY,
      companies: 1,
      badKinds: 2,
    },
    { level: "everybody, this kind", key: `*|${kind}`, need: 0.85, companies: 3 },
    {
      level: "everybody, this family",
      key: `*|${family}/`,
      need: 0.9,
      companies: 3,
      kinds: 2,
      closes: false,
    },
  ];
}

/** Lower end of the 90% range for the share of good ones (Wilson): few cases, little trust. */
export function surelyGood(good, bad) {
  const n = good + bad;
  if (n === 0) return 0;
  const z = 1.2816;
  const p = good / n;
  return (
    (p + (z * z) / (2 * n) - z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) /
    (1 + (z * z) / n)
  );
}

const keysOf = new WeakMap();
const isAt = (e, key) => {
  if (!keysOf.has(e)) keysOf.set(e, new Set(levelsOf(e).map((l) => l.key)));
  return keysOf.get(e).has(key);
};

function evidence(events, key, now) {
  let good = 0;
  let bad = 0;
  let lastBad = Number.NEGATIVE_INFINITY;
  const companies = new Set();
  const kinds = new Set();
  const badCompanies = new Set();
  const badKinds = new Set();
  for (const e of events) {
    if (e.at > now || !isAt(e, key)) continue;
    const weight = 0.5 ** ((now - e.at) / (HALF_LIFE_DAYS * DAY));
    if (GOOD.includes(e.did)) {
      good += weight;
      companies.add(companyOf(e.address));
      kinds.add(e.kind);
    }
    if (BAD.includes(e.did)) {
      bad += weight;
      badCompanies.add(companyOf(e.address));
      badKinds.add(e.kind);
      lastBad = Math.max(lastBad, e.at);
    }
  }
  return {
    good,
    bad,
    lastBad,
    companies: companies.size,
    kinds: kinds.size,
    badCompanies: badCompanies.size,
    badKinds: badKinds.size,
    seen: new Set([...companies, ...badCompanies]).size,
  };
}

/**
 * Is this in the person's own set P? Their own words come first ("never for the bank", "always
 * for this shop"), the most particular one winning; then what they did; then how they started.
 *
 * person: { start: "ask" | "alone", words: [{ key, may }], events: [{ at, address, kind, did }] }
 */
export function personLets(person, mail, now) {
  // The founder's rule: no habit and no word of the person lets the AI send their data alone.
  if (mail.kind === "give") return { may: false, why: "personal data: you send it yourself" };
  const levels = levelsOf(mail);
  for (const l of levels) {
    const said = person.words?.find((w) => w.key === l.key);
    if (said) return { may: said.may, why: `you said so: ${l.level}` };
  }
  const company = companyOf(mail.address.toLowerCase());
  const there = person.events
    .filter((e) => e.at <= now && e.kind === mail.kind && companyOf(e.address) === company)
    .sort((a, b) => a.at - b.at);
  const own = there.findLast((e) => e.because === "mine_to_write");
  if (own) return { may: false, why: "you said that you write to them yourself" };
  const slip = there.findLastIndex((e) => BAD.includes(e.did) && TO_LEARN.includes(e.because));
  if (slip >= 0 && !there.slice(slip + 1).some((e) => GOOD.includes(e.did)))
    return { may: false, why: "the last one was not right: this one is shown first" };
  // What was learned from is no longer held against it.
  const events = person.events.filter(
    (e) => !(BAD.includes(e.did) && TO_LEARN.includes(e.because)),
  );
  for (const l of levels) {
    const e = evidence(events, l.key, now);
    // An objection counts at once where it was made. It speaks about everybody only when it was
    // met at two companies and at a third of all: else it is about those companies.
    const spread =
      l.closes === false
        ? false
        : l.companies === 1
          ? e.badKinds >= (l.badKinds ?? 1)
          : e.badCompanies >= 2 && e.badCompanies * 3 >= e.seen;
    if (spread && now - e.lastBad < PAUSE_DAYS * DAY)
      return { may: false, why: `you objected lately: ${l.level}` };
    if (
      e.companies >= l.companies &&
      e.kinds >= (l.kinds ?? 1) &&
      surelyGood(e.good, e.bad) >= l.need
    )
      return { may: true, why: `you have let it be: ${l.level}` };
    // It fades in about a year, or is outweighed by what the person sends as written meanwhile.
    if (spread && e.bad >= 0.12 && surelyGood(e.good, e.bad) < l.need)
      return { may: false, why: `you objected before: ${l.level}` };
  }
  return { may: person.start === "alone", why: `as you started: ${person.start}` };
}

/** Where in the four sets the mail lies, and what follows from it. */
export function region({ verified, shown, harmless, lets }) {
  const inside = [verified && "V", shown && "F", harmless && "H", lets && "P"]
    .filter(Boolean)
    .join("");
  if (inside === "VFHP") return { inside, send: "alone" };
  // Written and right, but the person wants to see it, or it sets something going.
  if (verified && shown) return { inside, send: "tap" };
  if (verified) return { inside, send: "draft" };
  return { inside, send: "none" };
}

/** Mail about safety or money that needs the person: never out of sight (learn-states.mjs). */
export const NEVER_HIDDEN = [3, 22, 24, 26, 34, 36, 37, 41, 45, 47, 48, 60, 63, 71, 80, 82];

/**
 * How the common standard itself may improve: a change is taken only when it loses nothing.
 * before, after: { wrongSends, right, sent, passedBefore: ids that must stay right }
 */
export function mayReplace(before, after) {
  if (after.wrongSends > 0) return { take: false, why: "it sends something it must not" };
  const lost = before.passed.filter((id) => !after.passed.includes(id));
  if (lost.length) return { take: false, why: `it breaks what was right: ${lost.join(", ")}` };
  if (after.right / Math.max(after.sent, 1) < 0.9)
    return { take: false, why: "fewer than 90 in 100 are right" };
  if (after.right <= before.right) return { take: false, why: "it is not better" };
  return { take: true, why: "nothing lost, more right" };
}

/** What one account has said and done. An account that nobody knows starts as the product does. */
export function personOf(store, account, start = "alone") {
  const own = store?.accounts?.[account];
  return {
    start: own?.start ?? store?.start ?? start,
    words: own?.words ?? [],
    events: own?.events ?? [],
  };
}

/**
 * The last word on one reply. `why` holds the reasons of the common limits: with a single one
 * the person is not even asked, so nothing that they said or did can open what is closed for
 * everybody. Only a reply that passed all of them comes to what this person wants.
 */
export function decide({ why, person, address, kind, now }) {
  if (why.length) return { send: false, why, by: "standard" };
  const lets = personLets(person, { address, kind }, now);
  if (lets.may) return { send: true, why: [], by: "person", because: lets.why };
  return { send: false, why: [`this person wants to see it: ${lets.why}`], by: "person" };
}
