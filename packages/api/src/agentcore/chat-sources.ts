/**
 * Sources of a chat turn (CHAT_SOURCES_ENABLED; chat-assistant.md §12 A2).
 *
 * While a turn runs, every mail that list_emails / read_email / read_thread
 * returns gets a short ref ("S1" … "S20") written into the tool result the
 * model reads, and the system prompt asks it to cite those refs inline
 * ("… due Friday [S2]"). When the turn ends, the reply's citations are
 * normalized (a ref the turn never handed out is dropped, "[S1, S3]" becomes
 * "[S1][S3]") and each collected mail is stored in `metadata.sources` with
 * `cited` true or false — read-but-not-cited mails are the Sources "+N".
 *
 * Only metadata is kept: ids, inbox, sender, subject, date. Never a body.
 */

import type { ChatSource } from "@klorn/contract";
import { stripUntrusted } from "../untrusted.js";

/** Sources kept per turn; a mail past this gets no ref and cannot be cited. */
export const MAX_CHAT_SOURCES = 20;

/** The tools whose results carry mails. */
export const SOURCE_TOOL_NAMES: ReadonlySet<string> = new Set([
  "list_emails",
  "read_email",
  "read_thread",
]);

const MAX_FROM_CHARS = 200;
const MAX_SUBJECT_CHARS = 300;

/** Appended to the system prompt while sources are on. */
export const CHAT_SOURCES_PROMPT = `## Citing mail (sources)
Mail returned by list_emails, read_email and read_thread carries a \`ref\` ("S1", "S2", …).
- When a statement relies on a specific mail, end it with that mail's ref in square brackets, e.g. "The invoice is due Friday [S2]." Several: "[S1][S3]".
- Cite only refs that appear in tool results this turn. Never invent a ref, and never cite a mail you did not use.
- A mail without a ref can still be mentioned by sender and date; just do not cite it.`;

type JsonObject = Record<string, unknown>;

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(value: unknown, max: number): string {
  if (typeof value !== "string") return "";
  const plain = stripUntrusted(value).replace(/\s+/g, " ").trim();
  return plain.length > max ? `${plain.slice(0, max - 1)}…` : plain;
}

function optionalId(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

/** Collects the mails one turn read and hands out their refs. */
export class ChatSourceCollector {
  private readonly byEmailId = new Map<string, ChatSource>();
  private readonly ordered: ChatSource[] = [];

  get size(): number {
    return this.ordered.length;
  }

  /** The sources so far, nothing cited yet (for progress events). */
  snapshot(): ChatSource[] {
    return this.ordered.map((s) => ({ ...s }));
  }

  /** The ref for this mail: an existing one, a new one, or null once the cap is reached. */
  private refFor(mail: JsonObject, inherited: { threadId: string | null; account: string | null }) {
    const emailId = optionalId(mail.id);
    if (!emailId) return null;
    const known = this.byEmailId.get(emailId);
    if (known) return known.ref;
    if (this.ordered.length >= MAX_CHAT_SOURCES) return null;
    const source: ChatSource = {
      ref: `S${this.ordered.length + 1}`,
      emailId,
      threadId: optionalId(mail.threadId) ?? inherited.threadId,
      account: optionalId(mail.account) ?? inherited.account,
      from: text(mail.from, MAX_FROM_CHARS),
      subject: text(mail.subject, MAX_SUBJECT_CHARS),
      date: typeof mail.date === "string" ? mail.date : "",
      cited: false,
    };
    this.byEmailId.set(emailId, source);
    this.ordered.push(source);
    return source.ref;
  }

  /** The mail with its ref as the first key, so the model sees it next to the id. */
  private withRef(
    mail: unknown,
    inherited: { threadId: string | null; account: string | null },
  ): unknown {
    if (!isObject(mail)) return mail;
    const ref = this.refFor(mail, inherited);
    return ref ? { ref, ...mail } : mail;
  }

  /**
   * A source tool's raw JSON result with refs written in. Anything that is not
   * a source tool, not JSON, or an error result comes back unchanged.
   */
  annotate(toolName: string, raw: string): string {
    if (!SOURCE_TOOL_NAMES.has(toolName)) return raw;
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return raw;
    }
    if (!isObject(parsed) || "error" in parsed) return raw;
    const none = { threadId: null, account: null };

    if (toolName === "list_emails") {
      if (!Array.isArray(parsed.emails)) return raw;
      return JSON.stringify({
        ...parsed,
        emails: parsed.emails.map((m) => this.withRef(m, none)),
      });
    }
    if (toolName === "read_thread") {
      if (!Array.isArray(parsed.messages)) return raw;
      const inherited = {
        threadId: optionalId(parsed.threadId),
        account: optionalId(parsed.account),
      };
      return JSON.stringify({
        ...parsed,
        messages: parsed.messages.map((m) => this.withRef(m, inherited)),
      });
    }
    // read_email: one mail at the top level.
    return JSON.stringify(this.withRef(parsed, none));
  }

  /**
   * The reply with its citations normalized, and every source marked cited or
   * not. A ref this turn never handed out is removed from the text.
   */
  finalize(reply: string): { reply: string; sources: ChatSource[] } {
    const known = new Set(this.ordered.map((s) => s.ref));
    const cited = new Set<string>();
    const normalized = reply.replace(
      /([ \t]*)\[\s*(S\d{1,3}(?:\s*[,;]\s*S\d{1,3})*)\s*\]/g,
      (_match, lead: string, group: string) => {
        const refs = group
          .split(/[,;]/)
          .map((r) => r.trim())
          .filter((r) => known.has(r));
        for (const r of refs) cited.add(r);
        // A dropped citation takes its leading space with it ("word [S9]." → "word.").
        return refs.length === 0 ? "" : `${lead}${refs.map((r) => `[${r}]`).join("")}`;
      },
    );
    return {
      reply: normalized,
      sources: this.ordered.map((s) => ({ ...s, cited: cited.has(s.ref) })),
    };
  }
}
