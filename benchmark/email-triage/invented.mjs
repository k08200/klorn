// Real companies → invented ones, from brands.json. The repository is public
// and every mail is made up, so none of them may stand under a real company's
// domain, name or phone number.
import { readFileSync } from "node:fs";

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const longest = (keys) => [...keys].sort((a, b) => b.length - a.length || (a < b ? -1 : 1));
const HOST_END = "(?![a-z0-9-]|\\.[a-z0-9])";

export function loadBrands(path = "benchmark/email-triage/brands.json") {
  return JSON.parse(readFileSync(path, "utf8"));
}

/** `(mail text, all the text of that mail) → text` with every known real name replaced in one pass. */
export function inventor(brands) {
  const hosts = new Map(Object.entries({ ...brands.hosts, ...brands.fakeHosts }));
  const words = new Map(Object.entries({ ...brands.footers, ...brands.phones, ...brands.names }));
  const hostPattern = `(?<![a-z0-9-])(?:${longest(hosts.keys()).map(esc).join("|")})${HOST_END}`;
  const wordPattern = (keys) =>
    longest(keys)
      .map((k) => {
        const start = /^[a-z]/i.test(k) ? "(?<![A-Za-z])" : /^\d/.test(k) ? "(?<![\\d-])" : "";
        const end = /[a-z]$/i.test(k) ? "(?![A-Za-z])" : /\d$/.test(k) ? "(?![\\d-])" : "";
        return start + esc(k) + end;
      })
      .join("|");
  const host = new RegExp(hostPattern, "gi");
  return (text, whole) => {
    if (typeof text !== "string") return text;
    const known = new Map(words);
    for (const [word, { to, hosts: only }] of Object.entries(brands.scoped)) {
      if (only.some((h) => whole.includes(h))) known.set(word, to);
    }
    // Hosts first, held out of the way so that no name matches inside a new one.
    const held = [];
    const kept = text.replace(host, (h) => `\u0000${held.push(hosts.get(h.toLowerCase())) - 1}\u0000`);
    return kept
      .replace(new RegExp(wordPattern(known.keys()), "g"), (w) => known.get(w))
      .replace(/\u0000(\d+)\u0000/g, (_, i) => held[Number(i)]);
  };
}
