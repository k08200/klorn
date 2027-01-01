import { EventEmitter } from "node:events";
import { createServer, request } from "node:http";
import type { AddressInfo, Socket } from "node:net";
import { describe, expect, it } from "vitest";
import {
  DestinationCounter,
  destinationLine,
  destinationOf,
  egressLine,
  egressMeterEnabled,
  LOUD_MINUTE_BYTES,
  loudMinuteLine,
  parseProcNetDev,
  takeDestinationBytes,
  trackSockets,
} from "../ops/egress-meter.js";

const PROC_NET_DEV = `Inter-|   Receive                                                |  Transmit
 face |bytes    packets errs drop fifo frame compressed multicast|bytes    packets errs drop fifo colls carrier compressed
    lo: 9000000    1000    0    0    0     0          0         0  9000000    1000    0    0    0     0       0          0
  eth0: 5000000    4000    0    0    0     0          0         0  2000000    3000    0    0    0     0       0          0
  eth1: 1000000     100    0    0    0     0          0         0   500000      50    0    0    0     0       0          0
`;

describe("egress meter", () => {
  it("is off unless EGRESS_METER_ENABLED=true", () => {
    expect(egressMeterEnabled({})).toBe(false);
    expect(egressMeterEnabled({ EGRESS_METER_ENABLED: "1" })).toBe(false);
    expect(egressMeterEnabled({ EGRESS_METER_ENABLED: "true" })).toBe(true);
  });

  it("sums received and sent bytes of every interface but loopback", () => {
    expect(parseProcNetDev(PROC_NET_DEV)).toEqual({ rxBytes: 6_000_000, txBytes: 2_500_000 });
  });

  it("returns null when there is no interface line", () => {
    expect(parseProcNetDev("")).toBeNull();
    expect(parseProcNetDev("Inter-|   Receive\n face |bytes\n")).toBeNull();
  });

  it("prints the hour's sent and received megabytes, never a negative after a reset", () => {
    const start = { rxBytes: 1_000_000, txBytes: 2_000_000 };
    expect(egressLine(start, { rxBytes: 31_000_000, txBytes: 14_500_000 })).toBe(
      "[EGRESS] last hour: sent=12.5 MB received=30.0 MB",
    );
    expect(egressLine(start, { rxBytes: 0, txBytes: 0 })).toBe(
      "[EGRESS] last hour: sent=0.0 MB received=0.0 MB",
    );
  });
});

describe("egress meter by destination", () => {
  it("buckets a host by its domain and never by a look-alike", () => {
    expect(destinationOf("gmail.googleapis.com")).toBe("google");
    expect(destinationOf("oauth2.googleapis.com.")).toBe("google");
    expect(destinationOf("api.anthropic.com")).toBe("llm");
    expect(destinationOf("api.openai.com")).toBe("llm");
    expect(destinationOf("o1.ingest.us.sentry.io")).toBe("sentry");
    expect(destinationOf("api.resend.com")).toBe("mail");
    expect(destinationOf("notgoogleapis.com")).toBe("other");
    expect(destinationOf("googleapis.com.evil.test")).toBe("other");
    expect(destinationOf(undefined)).toBe("other");
  });

  it("counts a socket's bytes once, live sockets at take() and the rest at close", () => {
    const socket = Object.assign(new EventEmitter(), { bytesWritten: 0, bytesRead: 0 });
    const counter = new DestinationCounter();
    counter.add(socket as unknown as Socket);
    socket.emit("lookup", null, "203.0.113.1", 4, "api.anthropic.com");
    socket.bytesWritten = 1000;
    socket.bytesRead = 200;
    expect(counter.take().llm).toEqual({ sent: 1000, received: 200 });
    socket.bytesWritten = 1500;
    socket.bytesRead = 260;
    socket.emit("close");
    const next = counter.take();
    expect(next.llm).toEqual({ sent: 500, received: 60 });
    expect(counter.take().llm).toEqual({ sent: 0, received: 0 });
  });

  it("puts what Node's sockets did not carry under rest", () => {
    const bytes = {
      google: { sent: 1_000_000, received: 4_000_000 },
      llm: { sent: 2_000_000, received: 500_000 },
      sentry: { sent: 0, received: 0 },
      mail: { sent: 0, received: 0 },
      answers: { sent: 300_000, received: 100_000 },
      websockets: { sent: 100_000, received: 100_000 },
      other: { sent: 100_000, received: 100_000 },
    };
    expect(
      destinationLine(
        { rxBytes: 0, txBytes: 0 },
        { rxBytes: 10_000_000, txBytes: 5_000_000 },
        bytes,
      ),
    ).toBe(
      "[EGRESS] by destination, sent/received MB: google 1.0/4.0, llm 2.0/0.5, sentry 0.0/0.0, mail 0.0/0.0, answers 0.3/0.1, websockets 0.1/0.1, other 0.1/0.1, rest 1.5/5.2",
    );
  });

  it("names the receivers of a minute at once only when it sent much", () => {
    const counter = new DestinationCounter();
    const line = Object.assign(new EventEmitter(), { bytesWritten: 1_000_000, bytesRead: 0 });
    counter.add(line as unknown as Socket, "answers");
    counter.turnInto(line as unknown as Socket, "websockets");
    line.bytesWritten = 9_000_000;
    const bytes = counter.take();
    const start = { rxBytes: 0, txBytes: 0 };
    expect(loudMinuteLine(start, { rxBytes: 0, txBytes: LOUD_MINUTE_BYTES }, bytes)).toBeNull();
    expect(loudMinuteLine(start, { rxBytes: 0, txBytes: 10_000_000 }, bytes)).toMatch(
      /^\[EGRESS\] loud minute, by destination.* answers 1\.0\/0\.0, websockets 8\.0\/0\.0,.* rest 1\.0\/0\.0$/,
    );
  });

  it("counts real outbound sockets by the host they looked up", async () => {
    const server = createServer((_req, res) => res.end("x".repeat(5000)));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as AddressInfo).port;
    trackSockets({ EGRESS_METER_ENABLED: "true" });
    const before = takeDestinationBytes();
    expect(before).not.toBeNull();
    await new Promise<void>((resolve, reject) => {
      request({ host: "localhost", port, agent: false }, (res) => {
        res.resume();
        res.on("end", resolve);
      })
        .on("error", reject)
        .end();
    });
    server.close();
    await new Promise((r) => setTimeout(r, 50));
    const taken = takeDestinationBytes();
    expect(taken?.answers.sent).toBeGreaterThan(5000);
    const other = taken?.other;
    expect(other?.received).toBeGreaterThan(5000);
    expect(other?.sent).toBeGreaterThan(0);
  });
});
