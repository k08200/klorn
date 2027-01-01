import Fastify from "fastify";
import { describe, expect, it, vi } from "vitest";
import { signToken } from "../auth.js";
import { decryptToken } from "../crypto-tokens.js";
import { CURATED_MODEL_IDS } from "../llm/model-catalog.js";

vi.mock("../mail/email.js", () => ({
  sendVerificationEmail: vi.fn(),
  sendPasswordResetEmail: vi.fn(),
}));
vi.mock("../mail/gmail.js", () => ({
  getAuthUrl: vi.fn(),
  getLoginAuthUrl: vi.fn(),
  getAuthedClient: vi.fn(),
  getGoogleUserInfo: vi.fn(),
  getOAuth2Client: vi.fn(),
  GMAIL_TOOLS: [],
}));

vi.mock("../billing/verify-provider-key.js", () => ({
  // Default "valid" so key-set tests pass; individual tests override per call.
  verifyAnthropicKey: vi.fn(async () => "valid"),
}));

vi.mock("../billing/stripe.js", () => ({
  stripe: {
    checkout: {
      sessions: { create: vi.fn(async () => ({ url: "https://checkout.stripe.com/test" })) },
    },
    billingPortal: {
      sessions: { create: vi.fn(async () => ({ url: "https://billing.stripe.com/test" })) },
    },
    customers: { list: vi.fn(async () => ({ data: [] })) },
  },
  getEffectivePlan: vi.fn(() => ({
    name: "FREE",
    messageLimit: 50,
    tokenLimit: 100000,
    deviceLimit: 3,
  })),
  PLANS: { PRO: { priceId: "price_pro" }, TEAM: { priceId: "price_team" } },
  PAID_PLANS: new Set(["PRO", "MAX", "TEAM", "ENTERPRISE"]),
  PLAN_FEATURES: { FREE: new Set(["basic"]) },
  isEntitled: vi.fn(() => true),
  isWebCheckoutAvailable: vi.fn(() => true),
}));

vi.mock("../sentry.js", () => ({ captureError: vi.fn() }));

// GET /status reports a Free user's daily AI allowance from the cost gate
// (paid-launch B1); the gate's own behaviour is covered in free-ai-allowance.test.ts.
const allowance = vi.hoisted(() => ({ read: vi.fn(async (): Promise<unknown> => null) }));
vi.mock("../billing/cost-guard.js", () => ({ readFreeAllowance: allowance.read }));

vi.mock("../billing/paddle.js", () => ({
  // Default unconfigured so existing checkout/portal tests stay on the Stripe
  // path; the cancel tests flip isPaddleConfigured per call.
  isPaddleConfigured: vi.fn(() => false),
  createPaddleCheckout: vi.fn(async () => "https://buy.paddle.com/txn_1"),
  createPaddlePortalUrl: vi.fn(async () => "https://customer-portal.paddle.com/x"),
  cancelPaddleSubscription: vi.fn(async () => ({ effectiveAt: "2026-09-21T00:00:00.000Z" })),
  undoPaddleCancellation: vi.fn(async () => ({ renewsAt: "2026-10-21T00:00:00.000Z" })),
}));

vi.mock("../db.js", () => {
  const prisma = {
    user: {
      findUnique: vi.fn(async () => ({
        id: "user-1",
        email: "t@e.com",
        plan: "FREE",
        role: "USER",
        stripeId: null,
        chatModel: "google/gemini-2.5-flash",
      })),
      update: vi.fn(async () => ({})),
    },
    message: { count: vi.fn(async () => 10) },
    device: {
      findUnique: vi.fn(async () => ({ id: "d1" })),
      findMany: vi.fn(async () => []),
      count: vi.fn(async () => 1),
      update: vi.fn(async () => ({})),
    },
  };
  const db = {
    ...prisma,
    tokenUsage: {
      aggregate: vi.fn(async () => ({ _sum: { totalTokens: 500, estimatedCost: 0.01 } })),
    },
  };
  return { prisma, db };
});

const TOKEN = signToken({ userId: "user-1", email: "t@e.com" });
const auth = () => ({ authorization: `Bearer ${TOKEN}` });

async function buildApp() {
  const { billingRoutes } = await import("../routes/billing.js");
  const app = Fastify();
  await app.register(billingRoutes, { prefix: "/api/billing" });
  return app;
}

describe("billing routes", () => {
  it("rejects unauthenticated with 401", async () => {
    const app = await buildApp();
    expect((await app.inject({ method: "GET", url: "/api/billing/status" })).statusCode).toBe(401);
    await app.close();
  });

  it("returns billing status", async () => {
    const app = await buildApp();
    const res = await app.inject({ method: "GET", url: "/api/billing/status", headers: auth() });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toHaveProperty("plan");
    expect(res.json()).toHaveProperty("messageLimit");
    expect(res.json()).toHaveProperty("tokenUsage");
    // Drives the web paywall's disabled state when Stripe is unconfigured.
    expect(res.json()).toHaveProperty("webCheckoutAvailable", true);
    await app.close();
  });

  it("offers in-app purchase only while MOBILE_PURCHASES_ENABLED reaches the user", async () => {
    const app = await buildApp();
    const open = async () =>
      (await app.inject({ method: "GET", url: "/api/billing/status", headers: auth() })).json()
        .mobilePurchasesOpen;
    try {
      expect(await open()).toBe(false);
      vi.stubEnv("MOBILE_PURCHASES_ENABLED", "true");
      expect(await open()).toBe(true);
      vi.stubEnv("MOBILE_PURCHASES_ENABLED", "cohort");
      vi.stubEnv("ROLLOUT_COHORT_USER_IDS", "someone-else");
      expect(await open()).toBe(false);
      vi.stubEnv("ROLLOUT_COHORT_USER_IDS", "someone-else user-1");
      expect(await open()).toBe(true);
    } finally {
      vi.unstubAllEnvs();
      await app.close();
    }
  });

  it("returns plan features", async () => {
    const app = await buildApp();
    const res = await app.inject({ method: "GET", url: "/api/billing/features", headers: auth() });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toHaveProperty("plan");
    expect(res.json()).toHaveProperty("features");
    await app.close();
  });

  it("returns active model and BYOK key status", async () => {
    const app = await buildApp();
    const res = await app.inject({ method: "GET", url: "/api/billing/models", headers: auth() });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body).toHaveProperty("activeModel");
    // Default mock user stores no key.
    expect(body.hasAnthropicApiKey).toBe(false);
    expect(body.hasGeminiApiKey).toBe(false);
    // The retired proxy key's flag is gone from the contract.
    expect(body).not.toHaveProperty("hasOpenRouterApiKey");
    expect(body).not.toHaveProperty("chatModels");
    expect(body).not.toHaveProperty("agentModels");
    await app.close();
  });

  it("GET /models reports a stored Anthropic or Gemini key by presence only", async () => {
    const { prisma } = await import("../db.js");
    const findMock = prisma.user.findUnique as ReturnType<typeof vi.fn>;
    findMock.mockResolvedValueOnce({ sessionsInvalidatedAt: null }); // auth call
    findMock.mockResolvedValueOnce({
      id: "user-1",
      email: "t@e.com",
      plan: "PRO",
      role: "USER",
      stripeId: null,
      chatModel: null,
      anthropicApiKey: "v1:stored-anthropic-ciphertext",
      geminiApiKey: "v1:stored-gemini-ciphertext",
    });
    const app = await buildApp();
    const res = await app.inject({ method: "GET", url: "/api/billing/models", headers: auth() });
    expect(res.statusCode).toBe(200);
    expect(res.json().hasAnthropicApiKey).toBe(true);
    expect(res.json().hasGeminiApiKey).toBe(true);
    expect(res.body).not.toContain("stored-anthropic-ciphertext");
    await app.close();
  });

  it("creates checkout session", async () => {
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/billing/checkout",
      headers: auth(),
      payload: { plan: "PRO" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().url).toContain("stripe.com");
    await app.close();
  });

  it("rejects invalid plan", async () => {
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/billing/checkout",
      headers: auth(),
      payload: { plan: "INVALID" },
    });
    expect(res.statusCode).toBe(400);
    await app.close();
  });

  it("GET /models lists the frontier catalog and selectedModel from user", async () => {
    const app = await buildApp();
    const res = await app.inject({ method: "GET", url: "/api/billing/models", headers: auth() });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(Array.isArray(body.availableModels)).toBe(true);
    expect(body.availableModels.map((m: { id: string }) => m.id)).toEqual(CURATED_MODEL_IDS);
    // Default mock user's stored model is a legacy id → treated as unset.
    expect(body.selectedModel).toBeNull();
    await app.close();
  });

  it("PATCH /models with a curated chatModel persists it", async () => {
    const { prisma } = await import("../db.js");
    const findMock = prisma.user.findUnique as ReturnType<typeof vi.fn>;
    // requireAuth → sessionRevokedForToken calls findUnique first (select: sessionsInvalidatedAt).
    // The billing handler then calls findUnique again for the full user record.
    // Queue two one-time responses so each call gets the right shape.
    findMock.mockResolvedValueOnce({ sessionsInvalidatedAt: null }); // auth call
    findMock.mockResolvedValueOnce({
      id: "user-1",
      email: "t@e.com",
      plan: "FREE",
      role: "USER",
      stripeId: null,
      chatModel: "google/gemini-2.5-flash",
      anthropicApiKey: "v1:stored-anthropic-ciphertext",
      geminiApiKey: null,
    });
    const app = await buildApp();
    const res = await app.inject({
      method: "PATCH",
      url: "/api/billing/models",
      headers: auth(),
      payload: { chatModel: "claude-sonnet-5" },
    });
    expect(res.statusCode).toBe(200);
    // A model change leaves the stored key alone and still reports it.
    expect(res.json()).toEqual({ success: true, hasAnthropicApiKey: true, hasGeminiApiKey: false });
    expect(
      (prisma.user.update as ReturnType<typeof vi.fn>).mock.calls.some(
        (call) =>
          call[0]?.data?.chatModel === "claude-sonnet-5" &&
          !("anthropicApiKey" in (call[0]?.data ?? {})),
      ),
    ).toBe(true);
    await app.close();
  });

  it.each([
    "some/unknown-model",
    // Retired catalog ids from the proxy era: no longer selectable.
    "openai/gpt-5.4",
    "anthropic/claude-sonnet-5",
  ])("PATCH /models with a non-curated chatModel %s returns 400 and does not persist", async (chatModel) => {
    const { prisma } = await import("../db.js");
    const updateMock = prisma.user.update as ReturnType<typeof vi.fn>;
    updateMock.mockClear();
    const app = await buildApp();
    const res = await app.inject({
      method: "PATCH",
      url: "/api/billing/models",
      headers: auth(),
      payload: { chatModel },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toBe("Unsupported model");
    expect(updateMock).not.toHaveBeenCalled();
    await app.close();
  });

  it.each([
    "claude-sonnet-5",
    "claude-opus-4-8",
  ])("PATCH /models refuses %s for a non-entitled user with 403 ENTITLEMENT_REQUIRED", async (chatModel) => {
    // LOCKED tiers: Free chat is Haiku. The PATCH is the write gate; the read
    // path (llm-credentials.ts) ignores a Pro model stored before.
    const { isEntitled } = await import("../billing/stripe.js");
    (isEntitled as ReturnType<typeof vi.fn>).mockReturnValue(false);
    const { prisma } = await import("../db.js");
    const updateMock = prisma.user.update as ReturnType<typeof vi.fn>;
    updateMock.mockClear();
    const app = await buildApp();
    const res = await app.inject({
      method: "PATCH",
      url: "/api/billing/models",
      headers: auth(),
      payload: { chatModel },
    });
    (isEntitled as ReturnType<typeof vi.fn>).mockReturnValue(true);
    expect(res.statusCode).toBe(403);
    expect(res.json().code).toBe("ENTITLEMENT_REQUIRED");
    expect(updateMock).not.toHaveBeenCalled();
    await app.close();
  });

  it("PATCH /models lets a non-entitled user pick Haiku", async () => {
    const { isEntitled } = await import("../billing/stripe.js");
    (isEntitled as ReturnType<typeof vi.fn>).mockReturnValue(false);
    const { prisma } = await import("../db.js");
    const updateMock = prisma.user.update as ReturnType<typeof vi.fn>;
    updateMock.mockClear();
    const app = await buildApp();
    try {
      const res = await app.inject({
        method: "PATCH",
        url: "/api/billing/models",
        headers: auth(),
        payload: { chatModel: "claude-haiku-5-5" },
      });
      expect(res.statusCode).toBe(200);
      expect(
        updateMock.mock.calls.some((call) => call[0]?.data?.chatModel === "claude-haiku-5-5"),
      ).toBe(true);
    } finally {
      (isEntitled as ReturnType<typeof vi.fn>).mockReturnValue(true);
      await app.close();
    }
  });

  it("GET /models marks which models are Pro", async () => {
    const app = await buildApp();
    const res = await app.inject({ method: "GET", url: "/api/billing/models", headers: auth() });
    expect(res.statusCode).toBe(200);
    expect(
      res
        .json()
        .availableModels.map((m: { id: string; requiresPro: boolean }) => [m.id, m.requiresPro]),
    ).toEqual(CURATED_MODEL_IDS.map((id) => [id, id !== "claude-haiku-5-5"]));
    await app.close();
  });

  it("PATCH /models chatModel WITHOUT any provider key persists (entitled user)", async () => {
    const { prisma } = await import("../db.js");
    const updateMock = prisma.user.update as ReturnType<typeof vi.fn>;
    updateMock.mockClear();
    // Default mock user has no keys (anthropicApiKey/geminiApiKey absent = falsy)
    const app = await buildApp();
    const res = await app.inject({
      method: "PATCH",
      url: "/api/billing/models",
      headers: auth(),
      payload: { chatModel: "claude-opus-4-8" },
    });
    expect(res.statusCode).toBe(200);
    expect(
      updateMock.mock.calls.some((call) => call[0]?.data?.chatModel === "claude-opus-4-8"),
    ).toBe(true);
    await app.close();
  });

  it("GET /models returns selectedModel: null for a non-curated chatModel", async () => {
    const { prisma } = await import("../db.js");
    const findMock = prisma.user.findUnique as ReturnType<typeof vi.fn>;
    // requireAuth → sessionRevokedForToken calls findUnique first; billing GET handler second.
    findMock.mockResolvedValueOnce({ sessionsInvalidatedAt: null }); // auth call
    findMock.mockResolvedValueOnce({
      id: "user-1",
      email: "t@e.com",
      plan: "FREE",
      role: "USER",
      stripeId: null,
      chatModel: "google/gemma-4-31b-it:free",
      anthropicApiKey: null,
      geminiApiKey: null,
    });
    const app = await buildApp();
    const res = await app.inject({ method: "GET", url: "/api/billing/models", headers: auth() });
    expect(res.statusCode).toBe(200);
    expect(res.json().selectedModel).toBeNull();
    await app.close();
  });
  it.each([
    // Single-key policy (2026-07-16 outage): no new Gemini keys.
    ["geminiApiKey", { geminiApiKey: "AIza-legacy-key" }],
    // The retired proxy key field is not part of the body schema any more.
    ["openRouterApiKey", { openRouterApiKey: "sk-or-v1-retired" }],
    ["clearOpenRouterApiKey", { clearOpenRouterApiKey: true }],
  ])("PATCH /models rejects a %s write at the schema (additionalProperties: false)", async (_field, payload) => {
    const { verifyAnthropicKey } = await import("../billing/verify-provider-key.js");
    (verifyAnthropicKey as ReturnType<typeof vi.fn>).mockClear();
    const { prisma } = await import("../db.js");
    const updateMock = prisma.user.update as ReturnType<typeof vi.fn>;
    updateMock.mockClear();
    const app = await buildApp();
    const res = await app.inject({
      method: "PATCH",
      url: "/api/billing/models",
      headers: auth(),
      payload,
    });
    expect(res.statusCode).toBe(400);
    expect(verifyAnthropicKey).not.toHaveBeenCalled();
    expect(updateMock).not.toHaveBeenCalled();
    await app.close();
  });

  it("clearGeminiApiKey still clears the legacy slot", async () => {
    const { prisma } = await import("../db.js");
    const updateMock = prisma.user.update as ReturnType<typeof vi.fn>;
    updateMock.mockClear();
    const app = await buildApp();
    const res = await app.inject({
      method: "PATCH",
      url: "/api/billing/models",
      headers: auth(),
      payload: { clearGeminiApiKey: true },
    });
    expect(res.statusCode).toBe(200);
    expect(updateMock.mock.calls.some((call) => call[0]?.data?.geminiApiKey === null)).toBe(true);
    expect(res.json().hasGeminiApiKey).toBe(false);
    await app.close();
  });

  it("clearAnthropicApiKey nulls the stored Anthropic key without a verify call", async () => {
    const { verifyAnthropicKey } = await import("../billing/verify-provider-key.js");
    (verifyAnthropicKey as ReturnType<typeof vi.fn>).mockClear();
    const { prisma } = await import("../db.js");
    const findMock = prisma.user.findUnique as ReturnType<typeof vi.fn>;
    findMock.mockResolvedValueOnce({ sessionsInvalidatedAt: null }); // auth call
    findMock.mockResolvedValueOnce({
      id: "user-1",
      email: "t@e.com",
      plan: "PRO",
      role: "USER",
      stripeId: null,
      chatModel: null,
      anthropicApiKey: "v1:stored-anthropic-ciphertext",
      geminiApiKey: null,
    });
    const updateMock = prisma.user.update as ReturnType<typeof vi.fn>;
    updateMock.mockClear();
    const app = await buildApp();
    const res = await app.inject({
      method: "PATCH",
      url: "/api/billing/models",
      headers: auth(),
      payload: { clearAnthropicApiKey: true },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      success: true,
      hasAnthropicApiKey: false,
      hasGeminiApiKey: false,
    });
    expect(updateMock.mock.calls.some((call) => call[0]?.data?.anthropicApiKey === null)).toBe(
      true,
    );
    expect(verifyAnthropicKey).not.toHaveBeenCalled();
    await app.close();
  });

  it("rejects a string that cannot be an Anthropic key with 400 and stores nothing", async () => {
    const { verifyAnthropicKey } = await import("../billing/verify-provider-key.js");
    (verifyAnthropicKey as ReturnType<typeof vi.fn>).mockResolvedValueOnce("malformed");
    const { prisma } = await import("../db.js");
    const findMock = prisma.user.findUnique as ReturnType<typeof vi.fn>;
    findMock.mockResolvedValueOnce({ sessionsInvalidatedAt: null }); // auth call
    findMock.mockResolvedValueOnce({
      id: "user-1",
      email: "t@e.com",
      plan: "PRO",
      role: "USER",
      stripeId: null,
      chatModel: "",
      anthropicApiKey: null,
      geminiApiKey: null,
    });
    const updateMock = prisma.user.update as ReturnType<typeof vi.fn>;
    updateMock.mockClear();
    const app = await buildApp();
    const res = await app.inject({
      method: "PATCH",
      url: "/api/billing/models",
      headers: auth(),
      payload: { anthropicApiKey: "not-a-key" },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toMatch(/sk-ant-/);
    expect(updateMock).not.toHaveBeenCalled();
  });

  it("stores a verified Anthropic key encrypted, never as plaintext", async () => {
    const { verifyAnthropicKey } = await import("../billing/verify-provider-key.js");
    const verifyMock = verifyAnthropicKey as ReturnType<typeof vi.fn>;
    verifyMock.mockClear();
    const { prisma } = await import("../db.js");
    const findMock = prisma.user.findUnique as ReturnType<typeof vi.fn>;
    findMock.mockResolvedValueOnce({ sessionsInvalidatedAt: null }); // auth call
    findMock.mockResolvedValueOnce({
      id: "user-1",
      email: "t@e.com",
      plan: "PRO",
      role: "USER",
      stripeId: null,
      chatModel: null,
      anthropicApiKey: null,
      geminiApiKey: null,
    });
    const updateMock = prisma.user.update as ReturnType<typeof vi.fn>;
    updateMock.mockClear();
    const plaintext = "sk-ant-api03-user-owned-key-0123456789";
    const app = await buildApp();
    const res = await app.inject({
      method: "PATCH",
      url: "/api/billing/models",
      headers: auth(),
      payload: { anthropicApiKey: `  ${plaintext}  ` },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ success: true, hasAnthropicApiKey: true, hasGeminiApiKey: false });
    // Verified upstream with the trimmed key before anything is written.
    expect(verifyMock).toHaveBeenCalledWith(plaintext);
    expect(verifyMock.mock.invocationCallOrder[0]).toBeLessThan(
      updateMock.mock.invocationCallOrder[0] ?? Number.POSITIVE_INFINITY,
    );
    const stored = updateMock.mock.calls[0]?.[0]?.data?.anthropicApiKey;
    expect(typeof stored).toBe("string");
    expect(stored).not.toContain(plaintext);
    expect(decryptToken(stored)).toBe(plaintext);
    expect(updateMock.mock.calls[0]?.[0]?.where).toEqual({ id: "user-1" });
    await app.close();
  });

  it("refuses a BYOK key for a non-entitled user with the ENTITLEMENT_REQUIRED code", async () => {
    // Clients detect an entitlement refusal by `code`, not by the error text —
    // without it the BYOK refusal read as a generic failure (paywall on, FREE).
    const { isEntitled } = await import("../billing/stripe.js");
    (isEntitled as ReturnType<typeof vi.fn>).mockReturnValue(false);
    const { verifyAnthropicKey } = await import("../billing/verify-provider-key.js");
    (verifyAnthropicKey as ReturnType<typeof vi.fn>).mockClear();
    const { prisma } = await import("../db.js");
    const updateMock = prisma.user.update as ReturnType<typeof vi.fn>;
    updateMock.mockClear();
    const app = await buildApp();
    const res = await app.inject({
      method: "PATCH",
      url: "/api/billing/models",
      headers: auth(),
      payload: { anthropicApiKey: "sk-ant-api03-test" },
    });
    (isEntitled as ReturnType<typeof vi.fn>).mockReturnValue(true);
    expect(res.statusCode).toBe(403);
    expect(res.json()).toEqual({
      error: "BYOK requires an active subscription",
      code: "ENTITLEMENT_REQUIRED",
    });
    // Refused before the key ever leaves Klorn for verification.
    expect(verifyAnthropicKey).not.toHaveBeenCalled();
    expect(updateMock).not.toHaveBeenCalled();
    await app.close();
  });

  it("a dead Anthropic key is rejected upstream-verified, never stored silently", async () => {
    const { verifyAnthropicKey } = await import("../billing/verify-provider-key.js");
    (verifyAnthropicKey as ReturnType<typeof vi.fn>).mockResolvedValueOnce("invalid");
    const { prisma } = await import("../db.js");
    const findMock = prisma.user.findUnique as ReturnType<typeof vi.fn>;
    findMock.mockResolvedValueOnce({ sessionsInvalidatedAt: null });
    findMock.mockResolvedValueOnce({
      id: "user-1",
      email: "t@e.com",
      plan: "PRO",
      role: "USER",
      stripeId: null,
      chatModel: null,
      anthropicApiKey: null,
      geminiApiKey: null,
    });
    const updateMock = prisma.user.update as ReturnType<typeof vi.fn>;
    updateMock.mockClear();
    const app = await buildApp();
    const res = await app.inject({
      method: "PATCH",
      url: "/api/billing/models",
      headers: auth(),
      payload: { anthropicApiKey: "sk-ant-api03-dead" },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toBe(
      "That Anthropic key was rejected by the provider — check it at platform.claude.com/settings/keys and try again.",
    );
    // The key itself is never echoed back.
    expect(res.body).not.toContain("sk-ant-api03-dead");
    expect(updateMock).not.toHaveBeenCalled();
    await app.close();
  });

  it("status exposes subscription detail fields (renewsAt/cancelAt/status/canCancelInApp)", async () => {
    const { prisma } = await import("../db.js");
    const { isPaddleConfigured } = await import("../billing/paddle.js");
    (isPaddleConfigured as ReturnType<typeof vi.fn>).mockReturnValue(true);
    const findMock = prisma.user.findUnique as ReturnType<typeof vi.fn>;
    findMock.mockResolvedValueOnce({ sessionsInvalidatedAt: null }); // auth call
    findMock.mockResolvedValueOnce({
      id: "user-1",
      email: "t@e.com",
      plan: "PRO",
      role: "USER",
      stripeId: null,
      paddleCustomerId: "ctm_1",
      paddleSubscriptionId: "sub_1",
      subscriptionStatus: "active",
      subscriptionRenewsAt: new Date("2026-09-21T00:00:00Z"),
      subscriptionCancelAt: null,
    });
    const app = await buildApp();
    const res = await app.inject({ method: "GET", url: "/api/billing/status", headers: auth() });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.subscriptionStatus).toBe("active");
    expect(body.renewsAt).toBe("2026-09-21T00:00:00.000Z");
    expect(body.cancelAt).toBeNull();
    expect(body.canCancelInApp).toBe(true);
    (isPaddleConfigured as ReturnType<typeof vi.fn>).mockReturnValue(false);
    await app.close();
  });

  it("status carries the trial length checkout grants, so the app never hard-codes it", async () => {
    const app = await buildApp();
    const res = await app.inject({ method: "GET", url: "/api/billing/status", headers: auth() });
    const { TRIAL_DAYS } = await import("../config.js");
    expect(res.json().trialDays).toBe(TRIAL_DAYS);
    await app.close();
  });

  it("status reports a Free user's daily AI allowance as the cost gate reads it", async () => {
    const reading = {
      usedCents: 10,
      limitCents: 10,
      exhausted: true,
      resetsAt: "2026-12-09T00:00:00.000Z",
    };
    allowance.read.mockResolvedValueOnce(reading);
    const { isEntitled } = await import("../billing/stripe.js");
    (isEntitled as ReturnType<typeof vi.fn>).mockReturnValue(false);
    const app = await buildApp();
    const res = await app.inject({ method: "GET", url: "/api/billing/status", headers: auth() });
    (isEntitled as ReturnType<typeof vi.fn>).mockReturnValue(true);
    expect(res.statusCode).toBe(200);
    expect(res.json().aiAllowance).toEqual(reading);
    expect(allowance.read).toHaveBeenLastCalledWith("user-1");
    await app.close();
  });

  it("status never reads the ledger for an entitled user (Pro, trial, admin, paywall off)", async () => {
    allowance.read.mockClear();
    const app = await buildApp();
    const res = await app.inject({ method: "GET", url: "/api/billing/status", headers: auth() });
    expect(res.statusCode).toBe(200);
    expect(res.json().aiAllowance).toBeNull();
    expect(allowance.read).not.toHaveBeenCalled();
    await app.close();
  });

  it("status carries aiAllowance null when the gate has no Free allowance (Pro, paywall off)", async () => {
    allowance.read.mockResolvedValueOnce(null);
    const app = await buildApp();
    const res = await app.inject({ method: "GET", url: "/api/billing/status", headers: auth() });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.aiAllowance).toBeNull();
    // Everything else the page reads is unchanged.
    expect(body).toHaveProperty("plan");
    expect(body).toHaveProperty("messageLimit");
    expect(body).toHaveProperty("webCheckoutAvailable", true);
    await app.close();
  });

  it("a failed allowance read never fails the billing page", async () => {
    allowance.read.mockRejectedValueOnce(new Error("ledger unavailable"));
    const { isEntitled } = await import("../billing/stripe.js");
    (isEntitled as ReturnType<typeof vi.fn>).mockReturnValue(false);
    const app = await buildApp();
    const res = await app.inject({ method: "GET", url: "/api/billing/status", headers: auth() });
    (isEntitled as ReturnType<typeof vi.fn>).mockReturnValue(true);
    expect(allowance.read).toHaveBeenCalled();
    expect(res.statusCode).toBe(200);
    expect(res.json().aiAllowance).toBeNull();
    await app.close();
  });

  it("POST /cancel with no Paddle subscription returns 400 and calls nothing", async () => {
    const { cancelPaddleSubscription } = await import("../billing/paddle.js");
    (cancelPaddleSubscription as ReturnType<typeof vi.fn>).mockClear();
    const app = await buildApp();
    const res = await app.inject({ method: "POST", url: "/api/billing/cancel", headers: auth() });
    expect(res.statusCode).toBe(400);
    expect(cancelPaddleSubscription).not.toHaveBeenCalled();
    await app.close();
  });

  it("POST /cancel schedules a period-end cancel and persists the end date", async () => {
    const { prisma } = await import("../db.js");
    const { isPaddleConfigured, cancelPaddleSubscription } = await import("../billing/paddle.js");
    (isPaddleConfigured as ReturnType<typeof vi.fn>).mockReturnValue(true);
    (cancelPaddleSubscription as ReturnType<typeof vi.fn>).mockClear();
    const findMock = prisma.user.findUnique as ReturnType<typeof vi.fn>;
    findMock.mockResolvedValueOnce({ sessionsInvalidatedAt: null }); // auth call
    findMock.mockResolvedValueOnce({
      id: "user-1",
      plan: "PRO",
      paddleSubscriptionId: "sub_1",
      subscriptionCancelAt: null,
    });
    const updateMock = prisma.user.update as ReturnType<typeof vi.fn>;
    updateMock.mockClear();
    const app = await buildApp();
    const res = await app.inject({ method: "POST", url: "/api/billing/cancel", headers: auth() });
    expect(res.statusCode).toBe(200);
    expect(res.json().cancelAt).toBe("2026-09-21T00:00:00.000Z");
    expect(cancelPaddleSubscription).toHaveBeenCalledWith("sub_1");
    expect(
      updateMock.mock.calls.some(
        (call) =>
          call[0]?.data?.subscriptionCancelAt instanceof Date &&
          call[0].data.subscriptionCancelAt.toISOString() === "2026-09-21T00:00:00.000Z",
      ),
    ).toBe(true);
    (isPaddleConfigured as ReturnType<typeof vi.fn>).mockReturnValue(false);
    await app.close();
  });

  it("POST /cancel/undo removes the scheduled cancel and clears the end date", async () => {
    const { prisma } = await import("../db.js");
    const { isPaddleConfigured, undoPaddleCancellation } = await import("../billing/paddle.js");
    (isPaddleConfigured as ReturnType<typeof vi.fn>).mockReturnValue(true);
    (undoPaddleCancellation as ReturnType<typeof vi.fn>).mockClear();
    const findMock = prisma.user.findUnique as ReturnType<typeof vi.fn>;
    findMock.mockResolvedValueOnce({ sessionsInvalidatedAt: null }); // auth call
    findMock.mockResolvedValueOnce({
      id: "user-1",
      plan: "PRO",
      paddleSubscriptionId: "sub_1",
      subscriptionCancelAt: new Date("2026-09-21T00:00:00Z"),
    });
    const updateMock = prisma.user.update as ReturnType<typeof vi.fn>;
    updateMock.mockClear();
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/billing/cancel/undo",
      headers: auth(),
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().renewsAt).toBe("2026-10-21T00:00:00.000Z");
    expect(undoPaddleCancellation).toHaveBeenCalledWith("sub_1");
    expect(
      updateMock.mock.calls.some(
        (call) =>
          call[0]?.data?.subscriptionCancelAt === null &&
          call[0]?.data?.subscriptionRenewsAt instanceof Date,
      ),
    ).toBe(true);
    (isPaddleConfigured as ReturnType<typeof vi.fn>).mockReturnValue(false);
    await app.close();
  });

  it("POST /cancel/undo with no scheduled cancel returns 400", async () => {
    const { isPaddleConfigured, undoPaddleCancellation } = await import("../billing/paddle.js");
    (isPaddleConfigured as ReturnType<typeof vi.fn>).mockReturnValue(true);
    (undoPaddleCancellation as ReturnType<typeof vi.fn>).mockClear();
    const { prisma } = await import("../db.js");
    const findMock = prisma.user.findUnique as ReturnType<typeof vi.fn>;
    findMock.mockResolvedValueOnce({ sessionsInvalidatedAt: null }); // auth call
    findMock.mockResolvedValueOnce({
      id: "user-1",
      plan: "PRO",
      paddleSubscriptionId: "sub_1",
      subscriptionCancelAt: null,
    });
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/billing/cancel/undo",
      headers: auth(),
    });
    expect(res.statusCode).toBe(400);
    expect(undoPaddleCancellation).not.toHaveBeenCalled();
    (isPaddleConfigured as ReturnType<typeof vi.fn>).mockReturnValue(false);
    await app.close();
  });

  it("POST /cancel is idempotent — an already-scheduled cancel does not re-call Paddle", async () => {
    const { prisma } = await import("../db.js");
    const { isPaddleConfigured, cancelPaddleSubscription } = await import("../billing/paddle.js");
    (isPaddleConfigured as ReturnType<typeof vi.fn>).mockReturnValue(true);
    (cancelPaddleSubscription as ReturnType<typeof vi.fn>).mockClear();
    const findMock = prisma.user.findUnique as ReturnType<typeof vi.fn>;
    findMock.mockResolvedValueOnce({ sessionsInvalidatedAt: null }); // auth call
    findMock.mockResolvedValueOnce({
      id: "user-1",
      plan: "PRO",
      paddleSubscriptionId: "sub_1",
      subscriptionCancelAt: new Date("2026-09-21T00:00:00Z"),
    });
    const app = await buildApp();
    const res = await app.inject({ method: "POST", url: "/api/billing/cancel", headers: auth() });
    expect(res.statusCode).toBe(200);
    expect(res.json().cancelAt).toBe("2026-09-21T00:00:00.000Z");
    expect(cancelPaddleSubscription).not.toHaveBeenCalled();
    (isPaddleConfigured as ReturnType<typeof vi.fn>).mockReturnValue(false);
    await app.close();
  });

  it("POST /cancel reports the provider/DB drift when the local write fails", async () => {
    const { prisma } = await import("../db.js");
    const { isPaddleConfigured, cancelPaddleSubscription } = await import("../billing/paddle.js");
    const { captureError } = await import("../sentry.js");
    (isPaddleConfigured as ReturnType<typeof vi.fn>).mockReturnValue(true);
    (cancelPaddleSubscription as ReturnType<typeof vi.fn>).mockClear();
    (captureError as ReturnType<typeof vi.fn>).mockClear();
    const findMock = prisma.user.findUnique as ReturnType<typeof vi.fn>;
    findMock.mockResolvedValueOnce({ sessionsInvalidatedAt: null }); // auth call
    findMock.mockResolvedValueOnce({
      id: "user-1",
      plan: "PRO",
      paddleSubscriptionId: "sub_1",
      subscriptionCancelAt: null,
    });
    const updateMock = prisma.user.update as ReturnType<typeof vi.fn>;
    updateMock.mockRejectedValueOnce(new Error("db down"));
    const app = await buildApp();
    const res = await app.inject({ method: "POST", url: "/api/billing/cancel", headers: auth() });
    // Paddle already scheduled the cancel, so the user is NOT told it failed;
    // the divergence is reported for a human and the webhook reconciles it.
    expect(res.statusCode).toBe(200);
    expect(captureError).toHaveBeenCalled();
    (isPaddleConfigured as ReturnType<typeof vi.fn>).mockReturnValue(false);
    await app.close();
  });

  it("provider unreachable → fail-open: the key stores (never block a save on provider noise)", async () => {
    const { verifyAnthropicKey } = await import("../billing/verify-provider-key.js");
    (verifyAnthropicKey as ReturnType<typeof vi.fn>).mockResolvedValueOnce("unreachable");
    const { prisma } = await import("../db.js");
    const findMock = prisma.user.findUnique as ReturnType<typeof vi.fn>;
    findMock.mockResolvedValueOnce({ sessionsInvalidatedAt: null });
    findMock.mockResolvedValueOnce({
      id: "user-1",
      email: "t@e.com",
      plan: "PRO",
      role: "USER",
      stripeId: null,
      chatModel: null,
      anthropicApiKey: null,
      geminiApiKey: null,
    });
    const updateMock = prisma.user.update as ReturnType<typeof vi.fn>;
    updateMock.mockClear();
    const app = await buildApp();
    const res = await app.inject({
      method: "PATCH",
      url: "/api/billing/models",
      headers: auth(),
      payload: { anthropicApiKey: "sk-ant-api03-fine" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().hasAnthropicApiKey).toBe(true);
    const stored = updateMock.mock.calls[0]?.[0]?.data?.anthropicApiKey;
    expect(typeof stored).toBe("string");
    expect(decryptToken(stored)).toBe("sk-ant-api03-fine");
    await app.close();
  });
});

describe("POST /api/billing/checkout — one subscription per account", () => {
  // A second checkout for someone who already has a subscription opens a
  // second Paddle subscription: a double charge, and the webhook overwrites
  // paddleSubscriptionId so the first one becomes an orphan nobody can cancel
  // in-app. The route refuses before any provider call.
  async function checkoutAs(user: Record<string, unknown>, priceCents: unknown = 1999) {
    const { prisma } = await import("../db.js");
    const { isPaddleConfigured, createPaddleCheckout } = await import("../billing/paddle.js");
    (isPaddleConfigured as ReturnType<typeof vi.fn>).mockReturnValue(true);
    (createPaddleCheckout as ReturnType<typeof vi.fn>).mockClear();
    const findMock = prisma.user.findUnique as ReturnType<typeof vi.fn>;
    findMock.mockResolvedValueOnce({ sessionsInvalidatedAt: null }); // auth call
    findMock.mockResolvedValueOnce({ id: "user-1", email: "t@e.com", role: "USER", ...user });
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/billing/checkout",
      headers: auth(),
      payload: { plan: "PRO", priceCents },
    });
    await app.close();
    (isPaddleConfigured as ReturnType<typeof vi.fn>).mockReturnValue(false);
    return { res, createPaddleCheckout: createPaddleCheckout as ReturnType<typeof vi.fn> };
  }

  for (const status of ["active", "trialing", "past_due", "paused"]) {
    it(`answers 409 ALREADY_SUBSCRIBED for a ${status} subscription and calls no provider`, async () => {
      const { res, createPaddleCheckout } = await checkoutAs({
        plan: status === "active" || status === "trialing" ? "PRO" : "FREE",
        paddleSubscriptionId: "sub_1",
        subscriptionStatus: status,
      });
      expect(res.statusCode).toBe(409);
      expect(res.json().code).toBe("ALREADY_SUBSCRIBED");
      expect(createPaddleCheckout).not.toHaveBeenCalled();
    });
  }

  it("answers 409 for a paid plan billed elsewhere (app store, comp) with no Paddle subscription", async () => {
    const { res, createPaddleCheckout } = await checkoutAs({
      plan: "PRO",
      paddleSubscriptionId: null,
      subscriptionStatus: null,
    });
    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe("ALREADY_SUBSCRIBED");
    expect(createPaddleCheckout).not.toHaveBeenCalled();
  });

  it("allows a checkout when the account has no subscription", async () => {
    const { res, createPaddleCheckout } = await checkoutAs({
      plan: "FREE",
      paddleSubscriptionId: null,
      subscriptionStatus: null,
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ url: "https://buy.paddle.com/txn_1", priceCents: 1999 });
    expect(createPaddleCheckout).toHaveBeenCalledTimes(1);
  });

  it("asks a page with another price, or none, to come back later and calls no provider", async () => {
    for (const quoted of [2999, undefined, null, "1999"]) {
      const { res, createPaddleCheckout } = await checkoutAs(
        { plan: "FREE", paddleSubscriptionId: null, subscriptionStatus: null },
        quoted === undefined ? null : quoted,
      );
      expect(res.statusCode).toBe(503);
      expect(res.json().code).toBe("CHECKOUT_NOT_READY");
      expect(createPaddleCheckout).not.toHaveBeenCalled();
    }
  });

  it("answers the same when Paddle refuses the price", async () => {
    const paddle = await import("../billing/paddle.js");
    vi.mocked(paddle.createPaddleCheckout).mockRejectedValueOnce(new Error("archived"));
    const { res } = await checkoutAs({
      plan: "FREE",
      paddleSubscriptionId: null,
      subscriptionStatus: null,
    });
    expect(res.statusCode).toBe(503);
    expect(res.json().code).toBe("CHECKOUT_NOT_READY");
  });

  it("allows a checkout when the last subscription is canceled", async () => {
    const { res, createPaddleCheckout } = await checkoutAs({
      plan: "FREE",
      paddleSubscriptionId: null,
      subscriptionStatus: "canceled",
    });
    expect(res.statusCode).toBe(200);
    expect(createPaddleCheckout).toHaveBeenCalledTimes(1);
  });
});
