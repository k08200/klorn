/**
 * The exit of the only process (API_START_ROLE unset): what runs may end first,
 * and nothing new begins meanwhile.
 */
import { connect } from "node:net";
import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const calls = vi.hoisted(() => [] as string[]);
vi.mock("../mail/send-queue.js", () => ({
  startSendQueue: () => calls.push("queue on"),
  stopSendQueue: () => calls.push("queue off"),
}));
vi.mock("../handover/schedulers.js", () => ({
  startSchedulers: async () => void calls.push("schedulers on"),
  stopSchedulers: () => calls.push("schedulers off"),
}));
vi.mock("../websocket.js", () => ({
  closeAllClients: vi.fn(),
  getClientCount: () => 0,
  dropAllClients: async () => void calls.push("connections closed"),
}));

const { beforeExit, EXIT_LIMIT_MS, EXIT_WORK_LIMIT_MS, exitLimitMs, startBackgroundWork } =
  await import("../handover/index.js");
const { _resetRoleForTests, currentRole, mayStartBackgroundWork } = await import(
  "../handover/role.js"
);
const { _resetLastSecondsForTests, closeServer, registerLastSeconds } = await import(
  "../handover/last-seconds.js"
);
const { track } = await import("../handover/running-work.js");

beforeEach(() => {
  vi.useFakeTimers();
  calls.length = 0;
  _resetRoleForTests();
  _resetLastSecondsForTests();
});
afterEach(() => void vi.useRealTimers());

const start = () =>
  startBackgroundWork({ startRole: null, brake: false, app: {} as FastifyInstance });

describe("the exit without a role", () => {
  it("closes the connections only after a running send has ended, and starts nothing more", async () => {
    await start();
    await vi.advanceTimersByTimeAsync(60_000);
    let sent!: () => void;
    void track("held-send", new Promise<void>((resolve) => (sent = resolve)));
    calls.length = 0;
    let over = false;
    void beforeExit().then(() => {
      over = true;
    });
    await vi.advanceTimersByTimeAsync(8_000);
    expect(calls).toEqual(["queue off", "schedulers off"]);
    expect(mayStartBackgroundWork()).toBe(false);
    // /api/health still shows no role: there is only this one process.
    expect(currentRole()).toBeNull();
    sent();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(calls).toEqual(["queue off", "schedulers off", "connections closed"]);
    expect(over).toBe(true);
  });

  it("goes at once when nothing runs, and a start not yet due never comes", async () => {
    await start();
    void beforeExit();
    await vi.advanceTimersByTimeAsync(500);
    expect(calls.at(-1)).toBe("connections closed");
    await vi.advanceTimersByTimeAsync(120_000);
    expect(calls).not.toContain("schedulers on");
  });

  it("does not wait for ever, says what it cuts off, and fits in the hosts' 30 s", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    let end!: () => void;
    void track("sort-new-mail", new Promise<void>((resolve) => (end = resolve)));
    void beforeExit();
    await vi.advanceTimersByTimeAsync(EXIT_WORK_LIMIT_MS - 1_000);
    expect(calls).not.toContain("connections closed");
    await vi.advanceTimersByTimeAsync(2_000);
    expect(calls).toContain("connections closed");
    expect(warn).toHaveBeenCalledWith("[SHUTDOWN] exit cuts off: sort-new-mail");
    end();
    expect(exitLimitMs()).toBe(EXIT_LIMIT_MS);
    expect(EXIT_LIMIT_MS).toBeGreaterThan(EXIT_WORK_LIMIT_MS + 5_000);
    expect(EXIT_LIMIT_MS).toBeLessThan(30_000);
  });
});

describe("somebody presses Send in the last seconds", () => {
  /** A send route: Gmail takes the mail after a moment, then the user gets the answer. */
  async function server() {
    const mails: string[] = [];
    const app = Fastify();
    registerLastSeconds(app);
    app.post("/send", async (request) => {
      await new Promise((resolve) => setTimeout(resolve, 3_000));
      mails.push((request.body as { text: string }).text);
      return { sent: true };
    });
    app.get("/mail", async () => ({ ok: true }));
    await app.ready();
    const send = (text: string) => app.inject({ method: "POST", url: "/send", payload: { text } });
    return { app, mails, send };
  }

  beforeEach(() => void vi.useRealTimers());

  it("before the order: wholly sent, once, with its answer", async () => {
    const { app, mails } = await server();
    await app.listen({ port: 0, host: "127.0.0.1" });
    const { port } = app.server.address() as { port: number };
    const pressed = fetch(`http://127.0.0.1:${port}/send`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text: "early" }),
    });
    await new Promise((resolve) => setTimeout(resolve, 200));
    const orderedAt = performance.now();
    await beforeExit();
    await closeServer(app);
    // The front keeps its connection open; the exit does not wait for that.
    expect(performance.now() - orderedAt).toBeLessThan(6_000);
    const answer = await pressed;
    expect(answer.status).toBe(200);
    expect(await answer.json()).toEqual({ sent: true });
    expect(mails).toEqual(["early"]);
  });

  it("a connection on which nothing was ever asked does not hold the exit", async () => {
    const { app } = await server();
    await app.listen({ port: 0, host: "127.0.0.1" });
    const { port } = app.server.address() as { port: number };
    const spare = connect(port, "127.0.0.1");
    const gone = new Promise((resolve) => spare.once("close", resolve));
    await new Promise((resolve) => spare.once("connect", resolve));
    const orderedAt = performance.now();
    await closeServer(app);
    expect(performance.now() - orderedAt).toBeLessThan(3_000);
    await gone;
  });

  it("after the order: refused before anything began, and sent once when pressed again", async () => {
    const { app, mails, send } = await server();
    let end!: () => void;
    void track("sort-new-mail", new Promise<void>((resolve) => (end = resolve)));
    const exit = beforeExit();
    const refused = await send("late");
    expect(refused.statusCode).toBe(503);
    expect(refused.json()).toMatchObject({ code: "RESTARTING" });
    expect((await app.inject("/mail")).statusCode).toBe(200);
    expect(mails).toEqual([]);
    end();
    await exit;
    await app.close();

    _resetLastSecondsForTests();
    const next = await server();
    expect((await next.send("late")).statusCode).toBe(200);
    expect(next.mails).toEqual(["late"]);
    await next.app.close();
  });
});
