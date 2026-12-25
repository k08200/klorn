/**
 * One approved mail is one request on the wire, with the real googleapis client.
 *
 * The mocked tests (mail-send-once.test.ts) cannot see a repeat made inside the
 * library. Here it talks to a server on 127.0.0.1 that reads the whole request and
 * then loses the answer. The client is built with that server as its root, and every
 * other host is refused at the socket, so this can never reach Google.
 */

import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import net, { type AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";

const wire = vi.hoisted(() => ({ root: "" }));

vi.mock("googleapis", async (importOriginal) => {
  const real = await importOriginal<typeof import("googleapis")>();
  return {
    ...real,
    google: {
      auth: real.google.auth,
      calendar: () => ({}),
      gmail: (options: object) => {
        if (!wire.root) throw new Error("no local server: refusing to build a Gmail client");
        return real.google.gmail({ ...options, version: "v1", rootUrl: wire.root });
      },
    },
  };
});
vi.mock("../db.js", () => {
  const prisma = {
    userToken: {
      findFirst: async () => ({
        id: "t1",
        accessToken: "a",
        refreshToken: "r",
        expiresAt: new Date(Date.now() + 3_600_000),
      }),
    },
  };
  return { prisma, db: prisma };
});
vi.mock("../crypto-tokens.js", () => ({
  decryptToken: (v: string) => v,
  decryptOptional: (v: string | null) => v,
  encryptToken: (v: string) => v,
  encryptOptional: (v: string | null) => v,
}));

import { sendEmail } from "../mail/gmail.js";

const requests: string[] = [];
const refusedHosts: string[] = [];
let lose: (res: ServerResponse, req: IncomingMessage) => void = () => {};
let server: Server;

beforeAll(async () => {
  const connect = net.Socket.prototype.connect;
  vi.spyOn(net.Socket.prototype, "connect").mockImplementation(function (
    this: net.Socket,
    ...args: unknown[]
  ) {
    // node passes [options, callback] as one array, or the options themselves.
    const first = Array.isArray(args[0]) ? args[0][0] : args[0];
    const host = (first as { host?: string } | undefined)?.host ?? "unknown";
    if (host !== "127.0.0.1") {
      refusedHosts.push(host);
      throw new Error(`this test may only talk to 127.0.0.1, not ${host}`);
    }
    return Reflect.apply(connect, this, args);
  } as never);
  server = createServer((req, res) => {
    let size = 0;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
    });
    req.on("end", () => {
      requests.push(`${req.method} ${req.url} ${size > 0 ? "with a mail" : "empty"}`);
      lose(res, req);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  wire.root = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  vi.restoreAllMocks();
});

beforeEach(() => {
  requests.length = 0;
});

const send = () => sendEmail("u-1", "boss@corp.com", "Re: hi", "sounds good");
const answer = (status: number) => (res: ServerResponse) => {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify({ error: { code: status, message: "x" } }));
};

it.each<[string, typeof lose]>([
  ["drops the connection", (_res, req) => req.socket.resetAndDestroy()],
  [
    "cuts the answer off",
    (res, req) => {
      res.writeHead(200, { "content-type": "application/json", "content-length": "500" });
      res.write('{"id":"g1"');
      setTimeout(() => req.socket.destroy(), 20);
    },
  ],
  ["answers 408", answer(408)],
  ["answers 500", answer(500)],
  ["answers 503", answer(503)],
])("a server that takes the mail and %s gets it once", async (_name, how) => {
  lose = how;
  await expect(send()).rejects.toMatchObject({ name: "SendOutcomeUnknownError" });
  // Longer than the library's first retry delay (100 ms).
  await new Promise((resolve) => setTimeout(resolve, 400));
  expect(requests).toEqual(["POST /gmail/v1/users/me/messages/send with a mail"]);
  expect(refusedHosts).toEqual([]);
});

it("a normal answer is one request too", async () => {
  lose = (res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ id: "g1", threadId: "t1" }));
  };
  expect(await send()).toMatchObject({ success: true, messageId: "g1" });
  expect(requests).toHaveLength(1);
});
