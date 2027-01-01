import type { google } from "googleapis";
import { BackgroundStoppedError, stopOrder, untilBrokenOff } from "../handover/stop-signal.js";

type Client = InstanceType<typeof google.auth.OAuth2>;

/**
 * Lets a stop break off what background work is reading from Google with this
 * client (handover/stop-signal.ts). Reads only: a send, a move or a label change
 * that has begun always gets its answer.
 */
export function endReadsOnStop(client: Client): Client {
  // A test's stand-in may have no transport of its own.
  if (typeof client?.request !== "function") return client;
  const request = client.request.bind(client);
  const reading: Client["request"] = (options) => {
    const order = stopOrder();
    if (!order || (options.method ?? "GET").toUpperCase() !== "GET") return request(options);
    if (order.signal.aborted) return Promise.reject(new BackgroundStoppedError());
    const signal = options.signal ? AbortSignal.any([options.signal, order.signal]) : order.signal;
    return untilBrokenOff(request({ ...options, signal }), order);
  };
  client.request = reading;
  return client;
}
