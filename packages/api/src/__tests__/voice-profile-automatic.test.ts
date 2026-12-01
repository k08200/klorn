import { beforeEach, describe, expect, it, vi } from "vitest";

// The voice profile learns how the USER writes from the live Sent folder.
// Klorn's unattended replies are in that folder too, under the user's address:
// learning from them would teach Klorn its own style as the user's.

const list = vi.hoisted(() => vi.fn());
const get = vi.hoisted(() => vi.fn());
const createCompletion = vi.hoisted(() => vi.fn());

vi.mock("../db.js", () => ({
  prisma: {
    userToken: { findUnique: vi.fn(async () => ({ accessToken: "a", refreshToken: "r" })) },
    memory: { findUnique: vi.fn(async () => null) },
  },
}));
vi.mock("googleapis", () => ({
  google: {
    auth: {
      OAuth2: class {
        setCredentials() {}
      },
    },
    gmail: () => ({ users: { messages: { list, get } } }),
  },
}));
vi.mock("../crypto-tokens.js", () => ({
  decryptToken: vi.fn(() => "refresh"),
  decryptOptional: vi.fn(),
}));
vi.mock("../learning/memory.js", () => ({ remember: vi.fn() }));
vi.mock("../llm/openai.js", () => ({ createCompletion, MODEL: "test-model" }));

import { extractVoiceProfile } from "../learning/voice-profile-extractor.js";

const HUMAN = "I wrote this one myself, and it is long enough to be sampled.";
const KLORN = "Klorn wrote this one for the user, and it is long enough too.";

function message(text: string, headers: { name: string; value: string }[] = []) {
  return {
    data: {
      payload: {
        mimeType: "text/plain",
        headers,
        body: { data: Buffer.from(text).toString("base64") },
      },
    },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  createCompletion.mockResolvedValue({ choices: [{ message: { content: "{}" } }] });
});

describe("extractVoiceProfile — only what the user wrote", () => {
  it("leaves out automatic replies, whatever the header's case or repeats", async () => {
    const ids = Array.from({ length: 12 }, (_, i) => `m${i}`);
    list.mockResolvedValue({ data: { messages: ids.map((id) => ({ id })) } });
    get.mockImplementation(async ({ id }: { id: string }) =>
      id === "m1"
        ? message(KLORN, [
            { name: "Auto-Submitted", value: "no" },
            { name: "auto-submitted", value: "auto-replied" },
          ])
        : message(`${HUMAN} ${id}`),
    );

    await extractVoiceProfile("u1");

    const prompt = JSON.stringify(createCompletion.mock.calls);
    expect(prompt).toContain(`${HUMAN} m0`);
    expect(prompt).not.toContain(KLORN);
  });
});
