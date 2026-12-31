/**
 * Every AI call made for a user runs on that user's own key when they have one
 * (BYOK). A call site that passes a userId and no credentials silently runs on
 * Klorn's key instead and uses up the user's daily limit, which is how seven
 * surfaces worked until 2026-12-31.
 */

import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CALL = /(?<![\w.])(createCompletion|createVisionCompletion|judgeEmail)\(/g;

/** Call sites that pass their options as a variable, or run for no user. */
const ALLOWED: Readonly<Record<string, string>> = {
  "agentcore/chat-engine.ts": "the closing answer reuses the turn's options, credentials included",
  "mail/reply-draft-writer.ts": "its routes pass the options, credentials included",
  "pim/commitment-refiner.ts": "completionOptions reads the credentials",
  "learning/correction-eval.ts": "Klorn's own quality measurement: not the user's to pay for",
  "routes/playground.ts": "the public demo has no user",
  "judge/poc-judge.ts": "judgeEmails is the offline accuracy script's batch",
  "eval-v3/extract.ts": "offline eval",
  "eval-v3/lane-runner.ts": "offline eval",
  "eval-v3/runner.ts": "offline eval",
};

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "__tests__" ? [] : sourceFiles(full);
    return entry.name.endsWith(".ts") ? [full] : [];
  });
}

/** The text of a call from its opening parenthesis to the matching one. */
function callText(source: string, open: number): string {
  let depth = 0;
  for (let i = open; i < source.length; i++) {
    if (source[i] === "(") depth++;
    if (source[i] === ")" && --depth === 0) return source.slice(open, i + 1);
  }
  return source.slice(open);
}

/** Call sites whose kind of work is named elsewhere, or that have none. */
const WORK_ALLOWED: Readonly<Record<string, string>> = {
  "agentcore/chat-engine.ts": "the turn's options say chat",
  "pim/commitment-refiner.ts": "completionOptions says summaries",
  "routes/email-attachments.ts": "reading pictures has its own pinned model",
  "judge/v3/playground-facts.ts": "the public demo has no user",
  "eval-v3/extract.ts": "offline eval",
};

function sitesWithout(word: RegExp, calls: RegExp): string[] {
  const found: string[] = [];
  for (const file of sourceFiles(SRC)) {
    const name = path.relative(SRC, file).split(path.sep).join("/");
    if (name.startsWith("llm/")) continue;
    const source = readFileSync(file, "utf8").replace(/^\s*(\*|\/\/).*$/gm, "");
    for (const match of source.matchAll(calls)) {
      if (/function\s+$/.test(source.slice(0, match.index))) continue;
      const text = callText(source, match.index + match[0].length - 1);
      if (!word.test(text)) found.push(name);
    }
  }
  return [...new Set(found)];
}

describe("AI calls made for a user", () => {
  it("pass the user's credentials, or say here why not", () => {
    const unexplained = sitesWithout(/credentials/i, CALL).filter((n) => !(n in ALLOWED));
    expect(unexplained).toEqual([]);
  });

  it("name the kind of work, so the user's pick of model reaches them", () => {
    const direct = /(?<![\w.])(createCompletion|createVisionCompletion)\(/g;
    const unexplained = sitesWithout(/\bwork: "/, direct).filter((n) => !(n in WORK_ALLOWED));
    expect(unexplained).toEqual([]);
  });
});

describe("an automatic reply", () => {
  it("is written on the user's own key", async () => {
    const createCompletion = vi.fn(async () => ({
      choices: [{ message: { content: "Thanks." } }],
    }));
    const own = { anthropicApiKey: "own", quotaScope: "u1" };
    vi.doMock("../db.js", () => ({ prisma: {}, db: {} }));
    vi.doMock("../providers/index.js", () => ({ hasLlmProvider: () => true }));
    vi.doMock("../learning/reply-tone.js", () => ({ buildReplyToneHint: async () => "" }));
    vi.doMock("../llm/openai.js", () => ({ createCompletion, DRAFT_MODEL: "m" }));
    vi.doMock("../llm/llm-credentials.js", () => ({ getUserLlmCredentials: async () => own }));
    const { generateSmartReply } = await import("../mail/email-reply.js");
    await generateSmartReply("t", { from: "a@b.c", subject: "s", body: "b" }, "u1");
    expect(createCompletion.mock.calls[0]).toMatchObject([
      {},
      { userId: "u1", priority: "background", credentials: own, work: "drafts" },
    ]);
  });
});
