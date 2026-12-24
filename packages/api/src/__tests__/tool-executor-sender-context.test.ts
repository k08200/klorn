/**
 * sender_context chat tool — "what were we discussing with this person".
 * Focus: it is exposed to chat, dispatches to getSenderDossier with a
 * normalized address, and degrades to structured errors (never a throw the
 * chat engine would surface as a bare failure).
 */

import { describe, expect, it, vi } from "vitest";

const getSenderDossier = vi.hoisted(() => vi.fn());
vi.mock("../mail/sender-dossier.js", () => ({ getSenderDossier }));
vi.mock("../mail/gmail.js", () => ({
  classifyEmails: vi.fn(),
  listEmails: vi.fn(),
  readEmail: vi.fn(),
  GMAIL_TOOLS: [],
  createEmailDraft: vi.fn(),
  sendEmail: vi.fn(),
}));
vi.mock("../db.js", () => {
  const prisma = {
    automationConfig: { findUnique: async () => ({ notificationLanguage: "ko" }) },
  };
  return { prisma, db: prisma };
});
vi.mock("../sentry.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../sentry.js")>()),
  captureError: vi.fn(),
}));

import { CHAT_TOOL_NAMES } from "../agentcore/chat-engine.js";
import { ALL_TOOLS, executeToolCall } from "../agentcore/tool-executor.js";
import { captureError } from "../sentry.js";
import {
  callText,
  exhaustedOverQuotingError,
  LLM_CANARY,
  providerErrorQuotingMail,
} from "./helpers/canary.js";

const call = (args: Record<string, unknown>) => executeToolCall("user-1", "sender_context", args);

describe("sender_context tool", () => {
  it("is registered and reachable from chat", () => {
    expect(ALL_TOOLS.some((t) => t.function.name === "sender_context")).toBe(true);
    expect(CHAT_TOOL_NAMES.has("sender_context")).toBe(true);
  });

  it("returns the dossier for a normalized sender address, written in the user's language", async () => {
    getSenderDossier.mockResolvedValueOnce({
      summary: "Paddle support agent on your KYC case.",
      openThreads: ["KYC review"],
      lastPromise: null,
      emailCount: 4,
      lastEmailAt: null,
      fresh: false,
    });
    const out = JSON.parse(await call({ sender_email: "  Sellers@Paddle.com " }));
    expect(out.summary).toContain("KYC");
    expect(getSenderDossier).toHaveBeenCalledWith("user-1", "sellers@paddle.com", "ko", {
      anyLanguage: true,
    });
  });

  it("answers structured errors for junk input and empty history", async () => {
    const bad = JSON.parse(await call({ sender_email: "not-an-address" }));
    expect(bad.error).toMatch(/email address/);

    getSenderDossier.mockResolvedValueOnce({
      summary: "",
      openThreads: [],
      lastPromise: null,
      emailCount: 0,
      lastEmailAt: null,
      fresh: false,
    });
    const empty = JSON.parse(await call({ sender_email: "new@nowhere.com" }));
    expect(empty.info).toMatch(/No stored mail/);
  });
});

describe("sender_context tool failure", () => {
  it("hands the model the classification, and Sentry the facts only", async () => {
    vi.mocked(captureError).mockClear();
    getSenderDossier.mockRejectedValueOnce(exhaustedOverQuotingError());

    const out = JSON.parse(await call({ sender_email: "sellers@paddle.com" }));

    // The exhausted chain's cause is the 429 it ended on.
    expect(out).toEqual({
      error: "Tool failed: provider rate limited",
      code: "PROVIDER_RATE_LIMITED",
    });
    expect(captureError).toHaveBeenCalledWith(
      expect.any(Error),
      expect.objectContaining({ tags: { area: "tool_executor", tool: "sender_context" } }),
    );
    expect(callText(vi.mocked(captureError))).not.toContain(LLM_CANARY);
  });
});

describe("tool failure text handed to the model", () => {
  it("never carries a provider error's text, only its classification", async () => {
    getSenderDossier.mockRejectedValueOnce(providerErrorQuotingMail());
    const raw = await call({ sender_email: "sellers@paddle.com" });
    expect(raw).not.toContain(LLM_CANARY);
    expect(JSON.parse(raw)).toEqual({
      error: "Tool failed: provider rate limited",
      code: "PROVIDER_RATE_LIMITED",
    });
  });

  it("keeps a missing argument's Klorn-written message so the model can retry", async () => {
    expect(JSON.parse(await call({}))).toEqual({
      error: "Missing or invalid parameter: sender_email",
      code: "INVALID_ARGUMENT",
    });
  });
});
