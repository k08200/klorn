import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// auth.ts imports db/stripe with load-time side effects; stub them so we can
// unit-test the JWT-secret gate in isolation.
vi.mock("../db.js", () => ({ db: {}, prisma: {} }));
vi.mock("../billing/stripe.js", () => ({ getEffectivePlan: () => "FREE" }));

import { isDemoAccessEnabled, resolveEffectiveJwtSecret } from "../auth.js";

const ORIGINAL_ENV = { ...process.env };

function reset() {
  process.env = { ...ORIGINAL_ENV };
  delete process.env.JWT_SECRET;
  delete process.env.ENABLE_DEMO_USER;
  process.env.NODE_ENV = "test";
}

describe("resolveEffectiveJwtSecret", () => {
  beforeEach(reset);
  afterEach(() => {
    process.env = { ...ORIGINAL_ENV };
  });

  it("returns the configured secret in any environment", () => {
    process.env.NODE_ENV = "production";
    process.env.JWT_SECRET = "a-real-configured-secret";
    expect(resolveEffectiveJwtSecret()).toBe("a-real-configured-secret");
  });

  it("uses the dev secret only in development/test when JWT_SECRET is unset", () => {
    for (const env of ["development", "test"]) {
      process.env.NODE_ENV = env;
      expect(resolveEffectiveJwtSecret()).toContain("dev-secret");
    }
  });

  it("throws (never signs with the public dev secret) outside dev/test with no JWT_SECRET", () => {
    for (const env of ["production", "staging", "prod", "Production"]) {
      process.env.NODE_ENV = env;
      expect(() => resolveEffectiveJwtSecret()).toThrow(/JWT_SECRET must be set/);
    }
    delete process.env.NODE_ENV;
    expect(() => resolveEffectiveJwtSecret()).toThrow(/JWT_SECRET must be set/);
  });

  describe("example placeholder values", () => {
    const PLACEHOLDERS = [
      "change-me-in-production", // .env.example
      "change-me-long-random-string", // .env.selfhost.example
      "klorn-dev-secret-do-not-use-in-production", // public dev fallback
    ];

    it("refuses every shipped placeholder outside dev/test", () => {
      for (const env of ["production", "staging", "prod"]) {
        process.env.NODE_ENV = env;
        for (const value of PLACEHOLDERS) {
          process.env.JWT_SECRET = value;
          expect(() => resolveEffectiveJwtSecret()).toThrow(
            /JWT_SECRET.*example value.*openssl rand -hex 32/s,
          );
        }
      }
      delete process.env.NODE_ENV;
      process.env.JWT_SECRET = PLACEHOLDERS[0];
      expect(() => resolveEffectiveJwtSecret()).toThrow(/example value/);
    });

    it("refuses a placeholder with surrounding whitespace", () => {
      process.env.NODE_ENV = "production";
      process.env.JWT_SECRET = `  ${PLACEHOLDERS[1]}\n`;
      expect(() => resolveEffectiveJwtSecret()).toThrow(/example value/);
    });

    it("refuses a placeholder in other letter case", () => {
      process.env.NODE_ENV = "production";
      process.env.JWT_SECRET = "Change-Me-In-Production";
      expect(() => resolveEffectiveJwtSecret()).toThrow(/example value/);
    });

    it("accepts a real random value (and returns it unchanged)", () => {
      process.env.NODE_ENV = "production";
      const real = "9f2c1d7a5b8e4f60a3c9d2e1b7f84a65c0d3e9a1b2c4d5e6f708192a3b4c5d6e";
      process.env.JWT_SECRET = real;
      expect(resolveEffectiveJwtSecret()).toBe(real);
    });

    it("leaves dev/test behaviour unchanged for placeholders", () => {
      for (const env of ["development", "test"]) {
        process.env.NODE_ENV = env;
        for (const value of PLACEHOLDERS) {
          process.env.JWT_SECRET = value;
          expect(resolveEffectiveJwtSecret()).toBe(value);
        }
      }
    });

    it("never puts the secret value in the error message", () => {
      process.env.NODE_ENV = "production";
      for (const value of PLACEHOLDERS) {
        process.env.JWT_SECRET = `  ${value} `;
        let message = "";
        try {
          resolveEffectiveJwtSecret();
        } catch (err) {
          message = (err as Error).message;
        }
        expect(message).not.toBe("");
        expect(message).not.toContain(value);
      }
    });
  });
});

describe("isDemoAccessEnabled", () => {
  beforeEach(reset);
  afterEach(() => {
    process.env = { ...ORIGINAL_ENV };
  });

  it("is enabled only in dev/test with the explicit opt-in", () => {
    process.env.ENABLE_DEMO_USER = "true";
    process.env.NODE_ENV = "development";
    expect(isDemoAccessEnabled()).toBe(true);
    process.env.NODE_ENV = "test";
    expect(isDemoAccessEnabled()).toBe(true);
  });

  it("is disabled (fail-closed) for staging/prod-typo/unset even with the opt-in set", () => {
    process.env.ENABLE_DEMO_USER = "true";
    for (const env of ["production", "staging", "prod", "Production"]) {
      process.env.NODE_ENV = env;
      expect(isDemoAccessEnabled()).toBe(false);
    }
    delete process.env.NODE_ENV;
    expect(isDemoAccessEnabled()).toBe(false);
  });

  it("is disabled in dev/test without the opt-in", () => {
    process.env.NODE_ENV = "development";
    delete process.env.ENABLE_DEMO_USER;
    expect(isDemoAccessEnabled()).toBe(false);
  });
});
