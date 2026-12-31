"use client";

import type { MailNotesResponse } from "@klorn/contract";
import { useQuery } from "@tanstack/react-query";
import { apiFetch } from "./api";
import { useAuth } from "./auth";

export const MAIL_NOTES_KEY = ["mail-notes"] as const;

/** What Klorn itself says about one mail; asked for only while /me opens it. */
export function useMailNotes(emailId: string | null): MailNotesResponse | undefined {
  const { user } = useAuth();
  const enabled = user?.mailNotes === true && emailId !== null && emailId !== "";
  const { data } = useQuery({
    queryKey: [...MAIL_NOTES_KEY, emailId],
    queryFn: () =>
      apiFetch<MailNotesResponse>(`/api/email/${encodeURIComponent(emailId ?? "")}/notes`),
    enabled,
    // A line that is missing is not worth an error on the mail itself.
    retry: false,
    staleTime: Number.POSITIVE_INFINITY,
  });
  return enabled ? data : undefined;
}
