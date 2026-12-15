import { describe, expect, it } from "vitest";
import { withSessionPoolerConnectionLimit, withUtcSessionTimeZone } from "../db-url.js";

describe("withUtcSessionTimeZone", () => {
  it("appends the UTC timezone option to a bare postgres URL", () => {
    expect(withUtcSessionTimeZone("postgresql://u:p@host:5432/db")).toBe(
      "postgresql://u:p@host:5432/db?options=-c%20timezone%3DUTC",
    );
  });

  it("uses & when the URL already has a query string", () => {
    expect(withUtcSessionTimeZone("postgres://h/db?sslmode=require")).toBe(
      "postgres://h/db?sslmode=require&options=-c%20timezone%3DUTC",
    );
  });

  it("is a no-op when options or a timezone is already set", () => {
    const withOptions = "postgresql://h/db?options=-c%20search_path%3Dapp";
    expect(withUtcSessionTimeZone(withOptions)).toBe(withOptions);
    const withTz = "postgresql://h/db?timezone=UTC";
    expect(withUtcSessionTimeZone(withTz)).toBe(withTz);
  });

  it("is a no-op for non-postgres / empty URLs", () => {
    expect(withUtcSessionTimeZone(undefined)).toBeUndefined();
    expect(withUtcSessionTimeZone("")).toBe("");
    expect(withUtcSessionTimeZone("mysql://h/db")).toBe("mysql://h/db");
  });
});

describe("withSessionPoolerConnectionLimit", () => {
  const SESSION =
    "postgresql://postgres.ref:pw@aws-1-ap-northeast-2.pooler.supabase.com:5432/postgres";

  it("caps a Supabase session-pooler URL without connection_limit at 7", () => {
    expect(withSessionPoolerConnectionLimit(SESSION)).toBe(`${SESSION}?connection_limit=7`);
    expect(withSessionPoolerConnectionLimit(`${SESSION}?sslmode=require`)).toBe(
      `${SESSION}?sslmode=require&connection_limit=7`,
    );
  });

  it("keeps an explicit connection_limit", () => {
    const explicit = `${SESSION}?connection_limit=12`;
    expect(withSessionPoolerConnectionLimit(explicit)).toBe(explicit);
    const upper = `${SESSION}?sslmode=require&CONNECTION_LIMIT=3`;
    expect(withSessionPoolerConnectionLimit(upper)).toBe(upper);
  });

  it("leaves the transaction pooler, other hosts and empty URLs alone", () => {
    const txn =
      "postgresql://u:p@aws-1-ap-northeast-2.pooler.supabase.com:6543/postgres?pgbouncer=true";
    expect(withSessionPoolerConnectionLimit(txn)).toBe(txn);
    const local = "postgresql://klorn:pw@localhost:5432/klorn";
    expect(withSessionPoolerConnectionLimit(local)).toBe(local);
    const direct = "postgresql://postgres:pw@db.ref.supabase.co:5432/postgres";
    expect(withSessionPoolerConnectionLimit(direct)).toBe(direct);
    const lookalike = "postgresql://u:p@pooler.supabase.com.evil.test:5432/db";
    expect(withSessionPoolerConnectionLimit(lookalike)).toBe(lookalike);
    expect(withSessionPoolerConnectionLimit(undefined)).toBeUndefined();
    expect(withSessionPoolerConnectionLimit("")).toBe("");
    expect(withSessionPoolerConnectionLimit("not a url")).toBe("not a url");
  });

  it("treats a session-pooler URL with no port as the session port", () => {
    const noPort = "postgresql://u:p@aws-1-ap-northeast-2.pooler.supabase.com/postgres";
    expect(withSessionPoolerConnectionLimit(noPort)).toBe(`${noPort}?connection_limit=7`);
  });

  it("composes with the UTC session option", () => {
    expect(withUtcSessionTimeZone(withSessionPoolerConnectionLimit(SESSION))).toBe(
      `${SESSION}?connection_limit=7&options=-c%20timezone%3DUTC`,
    );
  });
});
