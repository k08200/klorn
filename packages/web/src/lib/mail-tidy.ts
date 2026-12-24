/**
 * Auto-delete on the web: the wire shapes of /api/email/tidy and its calls, shared
 * by Settings, Home and Mail. Shown only while the server opened it to this user
 * (/me user.mailAutoTidy).
 */

import { apiFetch } from "./api";

const BASE = "/api/email/tidy";
export const MAIL_TIDY_KEY = ["mail-tidy"] as const;

export type SenderChoice = "DELETE" | "KEEP";

export interface TidySettings {
  promotions: boolean;
  codes: boolean;
}

export interface TidySender {
  id: string;
  address: string;
  name: string | null;
  topic: string;
}

export interface TidyQuestion extends TidySender {
  count: number;
  subjects: string[];
}

export interface TidyMoved {
  batchId: string;
  movedAt: string;
  reason: string | null;
  name: string | null;
  address: string | null;
  subject: string | null;
  restored: boolean;
}

export interface TidyOverview {
  settings: TidySettings;
  stoppedAt: string | null;
  questions: TidyQuestion[];
  senders: Array<TidySender & { action: SenderChoice }>;
  moved: TidyMoved[];
  movedLastDay: number;
}

interface Envelope<T> {
  success: boolean;
  data: T;
}

export function mailTidyVisible(user: { mailAutoTidy?: boolean } | null | undefined): boolean {
  return user?.mailAutoTidy === true;
}

async function send<T>(path: string, method: "GET" | "PUT" | "POST", body?: unknown): Promise<T> {
  const reply = await apiFetch<Envelope<T>>(`${BASE}${path}`, {
    method,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return reply.data;
}

export const loadTidy = () => send<TidyOverview>("", "GET");
export const saveTidySettings = (change: Partial<TidySettings>) =>
  send<TidySettings>("/settings", "PUT", change);
export const chooseTidySender = (id: string, choice: SenderChoice) =>
  send<{ id: string; choice: SenderChoice }>(`/senders/${encodeURIComponent(id)}`, "POST", {
    choice,
  });
export const restoreTidied = (batchId: string) =>
  send<{ keptSender: boolean; stopped: boolean }>(
    `/moved/${encodeURIComponent(batchId)}/restore`,
    "POST",
    {},
  );

export const senderLabel = (sender: { name: string | null; address: string | null }): string =>
  sender.name || sender.address || "";

/** The toast after a restore: it says when the sender is kept, and when auto-delete stopped. */
export function restoredKey(result: { keptSender: boolean; stopped: boolean }): string {
  if (result.stopped) return "mailTidy.restored.stopped";
  return result.keptSender ? "mailTidy.restored.kept" : "mailTidy.restored";
}
