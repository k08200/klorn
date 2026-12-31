import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { DOOR_HOST, openDoor } from "../handover/door.js";
import { liveProcessSeen } from "../handover/live-lease.js";
import { _resetRoleForTests, manageRole, readStartRole, setRole } from "../handover/role.js";
import { databaseChecks, warmUp, warmUpReads, warmUpUserId } from "../handover/warm-up.js";
import { buildSchedulerHealthReport } from "../scheduler-heartbeat.js";

const findUser = vi.hoisted(() => vi.fn());
vi.mock("../db-tenant.js", () => ({
  withSystem: (read: (db: object) => unknown) => read({ user: { findUnique: findUser } }),
}));

const orders = {
  stopBackground: vi.fn(),
  takeOver: vi.fn(),
  warmUp: vi.fn(),
  closeConnections: vi.fn(async () => 3),
};
let server: Server;
let base = "";

beforeAll(async () => {
  server = await openDoor(
    { ...orders, handOver: orders, connections: () => 3 },
    0, // any free port
  );
  const address = server.address() as AddressInfo;
  expect(address.address).toBe(DOOR_HOST);
  base = `http://${DOOR_HOST}:${address.port}`;
});
afterAll(() => void server.close());
beforeEach(() => {
  vi.clearAllMocks();
  manageRole("standby");
});
afterEach(() => _resetRoleForTests());

const post = async (path: string) => {
  const res = await fetch(`${base}${path}`, { method: "POST" });
  return { status: res.status, body: await res.json() };
};

describe("the inside door", () => {
  it("listens on this machine's own address only", () => {
    expect(DOOR_HOST).toBe("127.0.0.1");
  });

  it("names the role and what runs", async () => {
    const res = await fetch(`${base}/role`);
    expect(await res.json()).toMatchObject({
      role: "standby",
      connections: 3,
      background: [],
      requests: [],
    });
  });

  it("answers 200 only when the order was carried out", async () => {
    orders.stopBackground.mockResolvedValueOnce({ stopped: true });
    expect((await post("/stop-background?waitSeconds=30")).status).toBe(200);
    expect(orders.stopBackground).toHaveBeenCalledWith(30_000);
    orders.stopBackground.mockResolvedValueOnce({ stopped: false, reason: "still_running" });
    expect((await post("/stop-background")).status).toBe(409);
    orders.takeOver.mockResolvedValueOnce({ live: false });
    expect((await post("/take-over")).status).toBe(409);
    orders.warmUp.mockResolvedValueOnce({ ok: false, steps: [] });
    expect((await post("/warm-up")).status).toBe(409);
  });

  it("refuses a wait that is not a number, too long, or an unknown order", async () => {
    for (const wait of ["-1", "abc", "9999", "1.5"]) {
      expect((await post(`/stop-background?waitSeconds=${wait}`)).status, wait).toBe(400);
    }
    expect(orders.stopBackground).not.toHaveBeenCalled();
    expect((await post("/restart")).status).toBe(404);
    expect((await fetch(`${base}/take-over`)).status).toBe(404);
  });

  it("does not send the apps away from the live process", async () => {
    setRole("live");
    expect((await post("/close-connections")).status).toBe(409);
    expect(orders.closeConnections).not.toHaveBeenCalled();
    setRole("stopped");
    expect(await post("/close-connections?overSeconds=5")).toEqual({
      status: 200,
      body: { closed: 3 },
    });
    expect(orders.closeConnections).toHaveBeenCalledWith(5_000);
  });
});

describe("API_START_ROLE", () => {
  it("is off when unset, and a typo stops the start", () => {
    expect(readStartRole({})).toBeNull();
    expect(readStartRole({ API_START_ROLE: " " })).toBeNull();
    expect(readStartRole({ API_START_ROLE: "standby" })).toBe("standby");
    expect(() => readStartRole({ API_START_ROLE: "stand-by" })).toThrow("API_START_ROLE");
  });
});

describe("the health answer", () => {
  it("names the role, and rings after two minutes without the background work", () => {
    const at = (name: string, forMs: number) =>
      buildSchedulerHealthReport({ disabled: false, role: { name, forMs } });
    expect(at("stopped", 119_000)).toEqual({
      statusCode: 200,
      body: { status: "ok", role: "stopped" },
    });
    expect(at("stopped", 121_000)).toEqual({
      statusCode: 503,
      body: { status: "not_live", role: "stopped" },
    });
    expect(at("standby", 121_000).statusCode).toBe(503);
  });

  it("says nothing of a role while the setting is off", () => {
    expect(buildSchedulerHealthReport({ disabled: true, role: null }).body).toEqual({
      status: "disabled",
    });
  });
});

describe("the speed check", () => {
  it("counts the second time, and one slow or failed read fails it", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const clock = [0, 9_000, 9_000, 9_100, 0, 100, 100, 3_200];
    vi.spyOn(performance, "now").mockImplementation(() => clock.shift() ?? 0);
    const report = await warmUp({
      today: async () => {},
      firewall: async () => {},
      broken: async () => {
        throw new Error("no");
      },
    });
    vi.restoreAllMocks();
    expect(report).toEqual({
      ok: false,
      limitMs: 3_000,
      steps: [
        { name: "today", firstMs: 9_000, secondMs: 100, ok: true },
        { name: "firewall", firstMs: 100, secondMs: 3_100, ok: false },
        { name: "broken", firstMs: null, secondMs: null, ok: false },
      ],
    });
  });

  it("fails when no user is named, rather than checking less", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(warmUpUserId({})).toBeNull();
    expect(warmUpUserId({ ROLLOUT_COHORT_USER_IDS: "u1, u2" })).toBe("u1");
    expect(warmUpUserId({ API_WARM_UP_USER_ID: "u9", ROLLOUT_COHORT_USER_IDS: "u1" })).toBe("u9");
    const app = { inject: vi.fn(async () => ({ statusCode: 200 })) };
    const report = await warmUp(warmUpReads(app as never, null));
    vi.restoreAllMocks();
    expect(report.steps.map(({ name, ok }) => [name, ok])).toEqual([
      ["today", false],
      ["customer-replies", false],
      ["firewall", false],
      ["sort-a-mail", true],
    ]);
    expect(report.ok).toBe(false);
  });

  it("fails when its user is not in this database: it may be the wrong one", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const today = vi.fn(async () => {});
    const checked = (seen: boolean, id: string | null = "u1") =>
      warmUp(
        { today },
        databaseChecks(id, async () => seen),
      );
    findUser.mockResolvedValue(null);
    expect((await checked(true)).ok).toBe(false);
    findUser.mockResolvedValue({ id: "u1" });
    expect((await checked(true, null)).ok).toBe(false);
    expect((await checked(false)).ok).toBe(false);
    expect(today).not.toHaveBeenCalled();
    const report = await checked(true);
    expect(report.ok).toBe(true);
    expect(report.steps.map((step) => step.name)).toEqual(["user", "live-process", "today"]);
    vi.restoreAllMocks();
  });

  it("sees the live process only when its row moves", async () => {
    const waits = { everyMs: 1, atMostMs: 5 };
    const ends = (...times: (number | null)[]) => {
      let at = -1;
      return async () => {
        at = Math.min(at + 1, times.length - 1);
        const time = times[at] ?? null;
        return time === null ? null : new Date(time);
      };
    };
    expect(await liveProcessSeen(ends(1_000, 1_000, 31_000), waits)).toBe(true);
    expect(await liveProcessSeen(ends(1_000), waits)).toBe(false); // a copy stands still
    expect(await liveProcessSeen(ends(null), waits)).toBe(false); // empty, or run out
    expect(await liveProcessSeen(ends(1_000, null), waits)).toBe(false); // it went away
  });

  const sort = async (statusCode: number) => {
    const app = { inject: vi.fn(async () => ({ statusCode })) };
    return warmUp({ "sort-a-mail": warmUpReads(app as never, "u1")["sort-a-mail"] });
  };

  // Off, used up, no budget known, no answer from the provider: our code ran.
  it.each([200, 401, 429, 502, 503])("passes a made-up mail answered with %i", async (code) => {
    const report = await sort(code);
    expect(report.ok).toBe(true);
    expect(report.steps[0]).toMatchObject({ name: "sort-a-mail", answered: code });
  });

  it.each([400, 404, 500])("fails a made-up mail answered with %i", async (code) => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect((await sort(code)).ok).toBe(false);
    vi.restoreAllMocks();
  });

  it("does not judge how long the provider takes, only the three reads", async () => {
    const clock = [0, 9_000, 9_000, 18_000, 0, 9_000, 9_000, 18_000];
    vi.spyOn(performance, "now").mockImplementation(() => clock.shift() ?? 0);
    const report = await warmUp({ "sort-a-mail": async () => 200, today: async () => {} });
    vi.restoreAllMocks();
    expect(report.steps.map(({ name, ok }) => [name, ok])).toEqual([
      ["sort-a-mail", true],
      ["today", false],
    ]);
  });
});
