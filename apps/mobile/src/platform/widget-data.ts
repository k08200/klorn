/**
 * Home screen widgets (stage 3): what the app hands the native widgets — iOS
 * WidgetKit (ios/App/KlornWidgets) through the App Group, Android
 * AppWidgetProvider (widget/KlornWidgetProvider) through SharedPreferences.
 *
 * Numbers and times only (founder decision, 2026-12-16): a widget shows on
 * the home and lock screen without the app lock, so it never carries a mail
 * subject, a sender, an approval's text or a meeting title — just how many
 * PUSH mails, how many approvals, and when the next meetings start.
 *
 * Native: the app's own KlornWidget plugin (registered in the shells). A
 * browser has no widget; the last snapshot is kept on window.__klornWidget so
 * e2e can read what the widget would show. Never throws.
 */
import { registerPlugin } from "@capacitor/core";
import { hasPlugin, isNative } from "./native";

export interface WidgetSnapshot {
  /** false after sign-out: the widget asks to open the app. */
  signedIn: boolean;
  push: number;
  approvals: number;
  /** The rest of today's timed meetings, start/end as ISO instants, soonest first. */
  meetings: { start: string; end: string }[];
  /** When the app wrote this, ISO. */
  updatedAt: string;
}

export const SIGNED_OUT: Omit<WidgetSnapshot, "updatedAt"> = {
  signedIn: false,
  push: 0,
  approvals: 0,
  meetings: [],
};

/** At most this many meetings ride along — enough for the widget to step through a day. */
export const WIDGET_MEETINGS = 6;

interface KlornWidgetPlugin {
  publish(options: { snapshot: string }): Promise<void>;
}

const KlornWidget = registerPlugin<KlornWidgetPlugin>("KlornWidget");

/** Only the allowed fields, clamped — whatever the caller passed. */
export function widgetPayload(s: WidgetSnapshot): WidgetSnapshot {
  const count = (n: number) => (Number.isFinite(n) ? Math.max(0, Math.floor(n)) : 0);
  return {
    signedIn: s.signedIn,
    push: count(s.push),
    approvals: count(s.approvals),
    meetings: s.meetings
      .filter((m) => !Number.isNaN(Date.parse(m.start)) && !Number.isNaN(Date.parse(m.end)))
      .slice(0, WIDGET_MEETINGS)
      .map((m) => ({ start: m.start, end: m.end })),
    updatedAt: s.updatedAt,
  };
}

export async function publishWidget(snapshot: WidgetSnapshot): Promise<void> {
  const payload = widgetPayload(snapshot);
  if (!isNative()) {
    if (typeof window !== "undefined") {
      (window as unknown as { __klornWidget?: WidgetSnapshot }).__klornWidget = payload;
    }
    return;
  }
  if (!hasPlugin("KlornWidget")) return;
  try {
    await KlornWidget.publish({ snapshot: JSON.stringify(payload) });
  } catch {
    // An older native shell without the plugin: no widget to feed.
  }
}
