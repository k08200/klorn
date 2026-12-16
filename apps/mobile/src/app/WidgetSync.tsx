/**
 * Feeds the home screen widgets (platform/widget-data.ts) from the queries the
 * app already runs: the PUSH count and approvals (as the tab and icon badges)
 * and the rest of today's meetings (as Today's "next meeting"). Numbers and
 * times only. Mounted while signed in; signing out tells the widget to ask
 * for the app. Renders nothing.
 */
import { useEffect, useMemo, useState } from "react";
import { useEvents, useLaneCounts, useMe, usePendingApprovals } from "../api/queries";
import { publishWidget, SIGNED_OUT, WIDGET_MEETINGS } from "../platform/widget-data";
import { dayRangeInZone, isKnownZone, remainingEvents } from "../screens/today/model";

const TICK_MS = 5 * 60_000;

function deviceZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
}

export function WidgetSync() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = window.setInterval(() => setNow(new Date()), TICK_MS);
    return () => window.clearInterval(id);
  }, []);

  const userZone = useMe().data?.timezone;
  const zone = isKnownZone(userZone) ? userZone : deviceZone();
  const range = dayRangeInZone(now, zone);
  const counts = useLaneCounts().data;
  const approvals = usePendingApprovals().data;
  const events = useEvents(range.start, range.end).data;

  const meetings = useMemo(
    () =>
      events
        ? remainingEvents(events, now)
            .slice(0, WIDGET_MEETINGS)
            .map((e) => ({ start: e.startTime, end: e.endTime }))
        : null,
    [events, now],
  );
  const push = counts?.counts.PUSH.total;
  const waiting = approvals?.length;
  const key =
    push === undefined || waiting === undefined || meetings === null
      ? null
      : JSON.stringify([push, waiting, meetings]);

  // Written when what the widget shows changes, not on every tick.
  useEffect(() => {
    if (key === null) return;
    const [p, a, m] = JSON.parse(key) as [number, number, { start: string; end: string }[]];
    void publishWidget({
      signedIn: true,
      push: p,
      approvals: a,
      meetings: m,
      updatedAt: new Date().toISOString(),
    });
  }, [key]);

  useEffect(
    () => () => void publishWidget({ ...SIGNED_OUT, updatedAt: new Date().toISOString() }),
    [],
  );
  return null;
}
