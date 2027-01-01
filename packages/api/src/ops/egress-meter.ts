/**
 * Egress meter: one log line per hour with the bytes this instance's network
 * interfaces sent and received in that hour.
 *
 * Render bills a Hobby workspace for outbound bandwidth above 5 GB a month, and
 * its dashboard shows one total. The total does not say whether it moved with
 * the bytes the API sends (query text, Google and LLM requests) or with the
 * bytes it receives (query results, fetched mail), which decides which fix pays.
 * This meter reads both counters from /proc/net/dev (Linux; loopback excluded),
 * so an hour's line can be set against the dashboard and against a deploy.
 *
 * A second line splits the hour by destination. Every outbound TCP socket the
 * Node process opens (Google, the LLM provider, Sentry, mail and push
 * services) is counted by the host it looked up. A TLS socket counts the bytes
 * of the requests and responses themselves; handshakes and record framing
 * (a few percent, more for short connections) are not in them. Prisma's query
 * engine opens its database connections outside Node, so the database is what
 * remains: "rest" is the interface total minus every Node socket, and it also
 * holds that TLS overhead. "answers" is what the API was asked and answered,
 * "websockets" the lines it keeps to open apps.
 *
 * A minute that sends more than LOUD_MINUTE_BYTES gets the same split in a line
 * of its own at once: an hour's total does not say when it happened.
 *
 * Counts only, never addresses or payloads: a host is reported only as its
 * bucket name. OFF by default: set EGRESS_METER_ENABLED=true. A host without
 * /proc/net/dev logs nothing.
 */

import diagnosticsChannel from "node:diagnostics_channel";
import { readFile } from "node:fs/promises";
import type { Socket } from "node:net";
import { newWork } from "../work-context.js";

export interface InterfaceCounters {
  rxBytes: number;
  txBytes: number;
}

const MINUTE_MS = 60 * 1000;
const MINUTES_PER_HOUR = 60;
/** Several times what a busy minute sends. */
export const LOUD_MINUTE_BYTES = 3_000_000;

export function egressMeterEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.EGRESS_METER_ENABLED === "true";
}

/**
 * Sums the receive and transmit byte counters of every interface but loopback.
 * Returns null when the text has no interface lines.
 */
export function parseProcNetDev(text: string): InterfaceCounters | null {
  let rxBytes = 0;
  let txBytes = 0;
  let seen = false;
  for (const line of text.split("\n")) {
    const colon = line.indexOf(":");
    if (colon < 0) continue;
    const name = line.slice(0, colon).trim();
    if (!name || name === "lo" || name.includes("|")) continue;
    const fields = line
      .slice(colon + 1)
      .trim()
      .split(/\s+/)
      .map(Number);
    // Receive: bytes packets errs drop fifo frame compressed multicast; then transmit.
    if (fields.length < 16 || !Number.isFinite(fields[0]) || !Number.isFinite(fields[8])) continue;
    rxBytes += fields[0];
    txBytes += fields[8];
    seen = true;
  }
  return seen ? { rxBytes, txBytes } : null;
}

/** The hour's line: megabytes (10^6 bytes) sent and received since `previous`. */
export function egressLine(previous: InterfaceCounters, current: InterfaceCounters): string {
  // A counter that went backwards (interface reset) restarts the window.
  const tx = Math.max(0, current.txBytes - previous.txBytes);
  const rx = Math.max(0, current.rxBytes - previous.rxBytes);
  return `[EGRESS] last hour: sent=${(tx / 1e6).toFixed(1)} MB received=${(rx / 1e6).toFixed(1)} MB`;
}

async function readCounters(): Promise<InterfaceCounters | null> {
  try {
    return parseProcNetDev(await readFile("/proc/net/dev", "utf8"));
  } catch {
    return null;
  }
}

/** Where a Node socket's bytes are reported. The database is not here: see the header. */
export const DESTINATIONS = [
  "google",
  "llm",
  "sentry",
  "mail",
  "answers",
  "websockets",
  "other",
] as const;
export type Destination = (typeof DESTINATIONS)[number];

/** The bucket for a looked-up host name. Only the bucket is ever logged. */
export function destinationOf(host: string | undefined): Destination {
  const h = (host ?? "").toLowerCase().replace(/\.$/, "");
  const under = (...domains: string[]) => domains.some((d) => h === d || h.endsWith(`.${d}`));
  if (under("googleapis.com", "google.com", "gmail.com", "googleusercontent.com")) return "google";
  if (under("anthropic.com", "openai.com", "openrouter.ai")) return "llm";
  if (under("sentry.io")) return "sentry";
  if (under("resend.com", "office.com", "outlook.com", "microsoft.com", "icloud.com", "me.com"))
    return "mail";
  return "other";
}

export type DestinationBytes = Record<Destination, { sent: number; received: number }>;

function emptyBytes(): DestinationBytes {
  return {
    google: { sent: 0, received: 0 },
    llm: { sent: 0, received: 0 },
    sentry: { sent: 0, received: 0 },
    mail: { sent: 0, received: 0 },
    answers: { sent: 0, received: 0 },
    websockets: { sent: 0, received: 0 },
    other: { sent: 0, received: 0 },
  };
}

interface Tracked {
  destination: Destination;
  written: number;
  read: number;
}

/**
 * Counts the bytes of every outbound socket by destination. A socket's
 * counters are read when it closes and, for long-lived ones (keep-alive
 * agents), at every take(), so each byte lands in exactly one hour.
 */
export class DestinationCounter {
  private readonly live = new Map<Socket, Tracked>();
  private hour = emptyBytes();

  /** Starts counting a socket; its bucket follows the host it looks up, if any. */
  add(socket: Socket, destination: Destination = "other"): void {
    const entry: Tracked = { destination, written: 0, read: 0 };
    this.live.set(socket, entry);
    socket.on("lookup", (_err: Error | null, _address: string, _family: unknown, host: string) => {
      entry.destination = destinationOf(host);
    });
    socket.once("close", () => {
      this.collect(socket, entry);
      this.live.delete(socket);
    });
  }

  /** From now on the socket's bytes are `destination`'s; those before keep their bucket. */
  turnInto(socket: Socket, destination: Destination): void {
    const entry = this.live.get(socket);
    if (!entry) return;
    this.collect(socket, entry);
    entry.destination = destination;
  }

  private collect(socket: Socket, entry: Tracked): void {
    const written = socket.bytesWritten ?? 0;
    const read = socket.bytesRead ?? 0;
    const bucket = this.hour[entry.destination];
    bucket.sent += Math.max(0, written - entry.written);
    bucket.received += Math.max(0, read - entry.read);
    entry.written = written;
    entry.read = read;
  }

  /** The bytes since the last take(), live sockets included; starts a new window. */
  take(): DestinationBytes {
    for (const [socket, entry] of this.live) this.collect(socket, entry);
    const out = this.hour;
    this.hour = emptyBytes();
    return out;
  }
}

const mb = (bytes: number) => (bytes / 1e6).toFixed(1);

/**
 * The hour by destination. "rest" is the interface total minus every Node
 * socket: the database (Prisma's engine).
 */
export function destinationLine(
  previous: InterfaceCounters,
  current: InterfaceCounters,
  bytes: DestinationBytes,
): string {
  const tx = Math.max(0, current.txBytes - previous.txBytes);
  const rx = Math.max(0, current.rxBytes - previous.rxBytes);
  let nodeSent = 0;
  let nodeReceived = 0;
  const parts = DESTINATIONS.map((d) => {
    nodeSent += bytes[d].sent;
    nodeReceived += bytes[d].received;
    return `${d} ${mb(bytes[d].sent)}/${mb(bytes[d].received)}`;
  });
  parts.push(`rest ${mb(Math.max(0, tx - nodeSent))}/${mb(Math.max(0, rx - nodeReceived))}`);
  return `[EGRESS] by destination, sent/received MB: ${parts.join(", ")}`;
}

/** The line of a minute that sent more than LOUD_MINUTE_BYTES; null for any other. */
export function loudMinuteLine(
  previous: InterfaceCounters,
  current: InterfaceCounters,
  bytes: DestinationBytes,
): string | null {
  if (current.txBytes - previous.txBytes <= LOUD_MINUTE_BYTES) return null;
  return destinationLine(previous, current, bytes).replace("[EGRESS]", "[EGRESS] loud minute,");
}

function addBytes(sum: DestinationBytes, more: DestinationBytes): void {
  for (const d of DESTINATIONS) {
    sum[d].sent += more[d].sent;
    sum[d].received += more[d].received;
  }
}

let counter: DestinationCounter | null = null;

/**
 * Subscribes to every socket Node opens or accepts. Call it as early as
 * possible, before clients open their first keep-alive connections; it does
 * nothing unless the flag is on, and nothing twice.
 */
export function trackSockets(env: NodeJS.ProcessEnv = process.env): void {
  if (counter || !egressMeterEnabled(env)) return;
  const c = new DestinationCounter();
  counter = c;
  diagnosticsChannel.subscribe("net.client.socket", (message) => {
    const socket = (message as { socket?: Socket }).socket;
    if (socket) c.add(socket);
  });
  diagnosticsChannel.subscribe("net.server.socket", (message) => {
    const socket = (message as { socket?: Socket }).socket;
    if (socket) c.add(socket, "answers");
  });
}

/** An accepted socket became a web socket. */
export function countAsWebSocket(socket: Socket): void {
  counter?.turnInto(socket, "websockets");
}

/** The by-destination bytes since the last call, or null when not tracking. */
export function takeDestinationBytes(): DestinationBytes | null {
  return counter ? counter.take() : null;
}

/** Starts the hourly lines when the flag is on and the counters are readable. */
export async function startEgressMeter(): Promise<void> {
  if (!egressMeterEnabled()) return;
  trackSockets();
  let previous = await readCounters();
  if (!previous) return;
  // Start the by-destination window with the interface window.
  counter?.take();
  let hourStart = previous;
  let hour = emptyBytes();
  let minutes = 0;
  const tick = async (): Promise<void> => {
    minutes++;
    const current = await readCounters();
    if (!current || !previous) return;
    const minute = counter?.take() ?? emptyBytes();
    const loud = loudMinuteLine(previous, current, minute);
    if (loud) console.log(loud);
    previous = current;
    addBytes(hour, minute);
    if (minutes < MINUTES_PER_HOUR) return;
    console.log(egressLine(hourStart, current));
    console.log(destinationLine(hourStart, current, hour));
    hourStart = current;
    hour = emptyBytes();
    minutes = 0;
  };
  const timer = setInterval(newWork(tick), MINUTE_MS);
  timer.unref();
}
