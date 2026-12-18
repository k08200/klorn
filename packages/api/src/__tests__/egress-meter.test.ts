import { describe, expect, it } from "vitest";
import { egressLine, egressMeterEnabled, parseProcNetDev } from "../ops/egress-meter.js";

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
