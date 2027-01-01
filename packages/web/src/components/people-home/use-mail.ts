"use client";

/** The reads behind Home's sheet: one mail, its thread, its answers. */

import type {
  AnswerChoicesResponse,
  MailCautionResponse,
  MeetingQuestionsResponse,
} from "@klorn/contract";
import { useQuery } from "@tanstack/react-query";
import type { EmailDetail } from "../../app/email/[id]/types";
import { apiFetch } from "../../lib/api";
import { useAuth } from "../../lib/auth";
import { apiErrorStatus, isEntitlementRefusal } from "../../lib/entitlement";
import { useT } from "../../lib/i18n";
import { fourStatesOn } from "../../lib/mail-state";
import { queryKeys } from "../../lib/query-keys";
import { captureClientError } from "../../lib/sentry";

const MAIL_STALE_MS = 5 * 60_000;
const root = [...queryKeys.email.all, "people-home"] as const;
const path = (id: string) => `/api/email/${encodeURIComponent(id)}`;

/** Home opens the first person by itself, so this read is not counted as an open. */
export function useMail(emailId: string) {
  return useQuery({
    queryKey: [...root, "mail", emailId],
    queryFn: async () => {
      const mail = await apiFetch<EmailDetail | { error: string }>(
        `${path(emailId)}?purpose=people-home`,
      );
      if ("error" in mail) throw new Error(mail.error);
      return mail;
    },
    staleTime: MAIL_STALE_MS,
  });
}

export interface ThreadMessage {
  id: string;
  from: string;
  subject: string;
  snippet: string | null;
  date: string;
}

export function useThread(threadId: string | null | undefined) {
  return useQuery({
    queryKey: [...root, "thread", threadId],
    queryFn: async () => {
      const thread = await apiFetch<{ messages?: ThreadMessage[] }>(
        `/api/email/thread/${encodeURIComponent(threadId ?? "")}`,
      );
      return thread.messages ?? [];
    },
    enabled: Boolean(threadId),
    staleTime: MAIL_STALE_MS,
  });
}

/** A mail the user sent, read live from the account it left from. */
export function useSentMail(gmailId: string, inbox: string) {
  return useQuery({
    queryKey: [...root, "sent", inbox, gmailId],
    queryFn: async () => {
      const mail = await apiFetch<{ data: { body: string | null; snippet: string | null } }>(
        `/api/email/live/${encodeURIComponent(gmailId)}?inbox=${encodeURIComponent(inbox)}`,
      );
      return mail.data;
    },
    staleTime: Number.POSITIVE_INFINITY,
    retry: false,
  });
}

export function useCaution(emailId: string) {
  return useQuery({
    queryKey: ["people-home", "caution", emailId],
    queryFn: () => apiFetch<MailCautionResponse>(`${path(emailId)}/caution`),
    staleTime: Number.POSITIVE_INFINITY,
  });
}

/**
 * What the other side asked by mail before this event; null when nothing was
 * asked, the server does not offer it, or it could not be read: the page then
 * says nothing about questions.
 */
export function useMeetingQuestions(eventId: string | undefined) {
  const query = useQuery({
    queryKey: ["people-home", "meeting-questions"],
    queryFn: () => apiFetch<MeetingQuestionsResponse>("/api/briefing/meeting-questions"),
    enabled: eventId !== undefined,
    staleTime: 5 * 60_000,
    retry: false,
  });
  return query.data?.meetings.find((m) => m.eventId === eventId)?.asked ?? null;
}

/** What to say when answers did not come; null when they did, or need a plan. */
export function answersFailureKey(error: unknown): string | null {
  if (!error || isEntitlementRefusal(error)) return null;
  return apiErrorStatus(error) === 429 ? "peopleHome.choices.limited" : "peopleHome.choices.failed";
}

/**
 * What the mail asks and the answers to pick. A model call, so it is asked once
 * per mail and never repeated by new mail (its key is outside `email.all`).
 */
export function useAnswerChoices(
  emailId: string,
  userOpened: boolean,
  /** Nothing to answer, or not known yet: the model is not asked. */
  held = false,
) {
  const { locale } = useT();
  const { user } = useAuth();
  // With the states what only the user knows comes as an open field (lib/open-fields.ts).
  const fields = fourStatesOn(user) ? "&fields=1" : "";
  const caution = useCaution(emailId);
  // A mail Home opened by itself shows its answers too, on a plan that has them.
  // The server keeps them for hours, so coming back costs no second call. A
  // suspicious mail is never read for answers unasked.
  const byItself = user?.entitled === true && caution.data?.caution === null;
  // Free has no ready answers: "Draft reply" writes one there instead.
  const enabled = !held && user?.entitled !== false && (userOpened || byItself);
  const query = useQuery({
    queryKey: ["people-home", "answers", emailId, locale],
    queryFn: async () => {
      try {
        return await apiFetch<AnswerChoicesResponse>(
          `${path(emailId)}/answer-choices?lang=${encodeURIComponent(locale)}${fields}`,
          { method: "POST" },
        );
      } catch (err) {
        if (!isEntitlementRefusal(err) && apiErrorStatus(err) !== 429)
          captureClientError(err, { scope: "peopleHome.answers" });
        throw err;
      }
    },
    enabled,
    staleTime: Number.POSITIVE_INFINITY,
    retry: false,
  });
  return { ...query, wanted: enabled };
}
