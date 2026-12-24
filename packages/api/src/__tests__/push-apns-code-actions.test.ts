/**
 * sendApnsPush picks the body per device: the Copy code category goes only to a
 * token registered with `codeActions: true`. iOS shows no buttons at all for a
 * category the installed app does not know, so every other device must keep the
 * one it has.
 */
import { generateKeyPairSync } from "node:crypto";
import { EventEmitter } from "node:events";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const sent = vi.hoisted(() => new Map<string, { aps: { category?: string } }>());

vi.mock("node:http2", () => ({
  default: {
    connect: () =>
      Object.assign(new EventEmitter(), {
        close: () => {},
        request: (headers: Record<string, string>) => {
          const req = Object.assign(new EventEmitter(), {
            setEncoding: () => {},
            setTimeout: () => {},
            close: () => {},
            end: (body: string) => {
              sent.set((headers[":path"] ?? "").split("/").pop() ?? "", JSON.parse(body));
              queueMicrotask(() => {
                req.emit("response", { ":status": 200 });
                req.emit("end");
              });
            },
          });
          return req;
        },
      }),
  },
}));
vi.mock("../db.js", () => ({
  prisma: {
    devicePushToken: {
      findMany: vi.fn(async () => [
        { token: "new-app", codeActions: true },
        { token: "old-app", codeActions: false },
      ]),
      deleteMany: vi.fn(async () => ({ count: 0 })),
    },
  },
}));
vi.mock("../sentry.js", () => ({ captureError: vi.fn() }));

let sendApnsPush: typeof import("../notify/push-apns.js").sendApnsPush;

beforeAll(async () => {
  // Read once at module load, like production. A throwaway key made here.
  const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  process.env.APNS_KEY_P8 = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  process.env.APNS_KEY_ID = "TESTKEYID1";
  process.env.APNS_TEAM_ID = "TESTTEAM01";
  ({ sendApnsPush } = await import("../notify/push-apns.js"));
});

beforeEach(() => sent.clear());

const MAIL = { title: "Alice", body: "Your code", emailId: "e1", lane: "PUSH" as const };
const categories = () => [sent.get("new-app")?.aps.category, sent.get("old-app")?.aps.category];

describe("sendApnsPush, a mail with a sign-in code", () => {
  it("sends Copy code to the app that has it and the known buttons to the older one", async () => {
    const codeExpiresAt = "2026-12-24T10:10:00.000Z";
    const result = await sendApnsPush(
      "u1",
      { ...MAIL, presentation: { kind: "push", codeExpiresAt } },
      "email_urgent",
    );
    expect(result).toMatchObject({ status: "sent", accepted: 2 });
    expect(categories()).toEqual(["KLORN_PUSH_CODE", "KLORN_PUSH_MAIL"]);
  });

  it("sends every device the same buttons for a mail without one", async () => {
    await sendApnsPush("u1", { ...MAIL, presentation: { kind: "push" } }, "email_urgent");
    expect(categories()).toEqual(["KLORN_PUSH_MAIL", "KLORN_PUSH_MAIL"]);
  });
});
