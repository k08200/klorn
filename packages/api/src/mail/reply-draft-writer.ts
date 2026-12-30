/**
 * Writes one reply draft for the user to review: the prompt, the model call,
 * nothing else. No database here, so scripts/reply-draft-bench.ts measures
 * the same code the routes run (routes/email-replies.ts gathers the facts).
 */

import { type CompletionOptions, createCompletion, DRAFT_MODEL } from "../llm/openai.js";
import { logLlmFailure } from "../llm/report-llm-failure.js";
import { wrapUntrusted } from "../untrusted.js";
import type { AttachmentCandidateProfile } from "./email-attachments.js";
import {
  findUnsupportedClaims,
  honestReplyDraftsEnabled,
  rewriteRequest,
} from "./reply-draft-claims.js";
import { buildReplySystemPrompt } from "./reply-prompt.js";

export interface ReplyDraftInput {
  from: string;
  subject: string;
  body: string | null;
  summary: string | null;
  actionItems: string[];
  candidateProfile: AttachmentCandidateProfile | null;
  intent?: string;
  calendarFacts?: string | null;
  senderContext?: string | null;
  /** Thread reasoning: why they wrote NOW, what is owed either way. */
  threadBrief?: string | null;
  /** File names on the mail. Used only when `honest`. */
  attachments?: readonly string[] | null;
  voiceHint: string;
  toneHint: string;
}

function candidateBlock(profile: AttachmentCandidateProfile | null): string {
  if (!profile) return "Candidate profile: none";
  return `Candidate profile:
Summary: ${profile.summary}
Next action: ${profile.nextAction}
Missing fields: ${profile.missingFields.join(", ") || "none"}
Manual review files: ${
    profile.manualReviewFiles.map((file) => `${file.filename} (${file.reason})`).join(", ") ||
    "none"
  }
Evidence files: ${
    profile.evidenceFiles
      .map((file) =>
        [file.filename, file.category, file.analysisStatus, file.reviewReason]
          .filter(Boolean)
          .join(" / "),
      )
      .join(", ") || "none"
  }`;
}

function filesLine(names: readonly string[] | null | undefined): string {
  if (!names) return "";
  const listed = names.length > 0 ? wrapUntrusted(names.join(", "), "email:files") : "none";
  return `\nFiles on this email: ${listed}`;
}

export function buildReplyDraftMessages(input: ReplyDraftInput, honest = false) {
  return [
    {
      role: "system" as const,
      content: buildReplySystemPrompt({
        voiceHint: input.voiceHint,
        toneHint: input.toneHint,
        honest,
      }),
    },
    {
      role: "user" as const,
      content: `User intent: ${wrapUntrusted(input.intent || "Draft a helpful reply.", "reply:intent")}
From: ${wrapUntrusted(input.from, "email:from")}
Subject: ${wrapUntrusted(input.subject, "email:subject")}
Klorn summary: ${wrapUntrusted(input.summary || "", "email:summary")}
Action items: ${wrapUntrusted(input.actionItems.join("; "), "email:actions")}
${wrapUntrusted(candidateBlock(input.candidateProfile), "email:candidate")}${honest ? filesLine(input.attachments) : ""}
${input.calendarFacts ? `\n${input.calendarFacts}\n` : ""}${input.senderContext ? `\n${input.senderContext}\n` : ""}${input.threadBrief ? `\nThread context (why this arrived now — answer THIS, not just the last message):\n${wrapUntrusted(input.threadBrief, "thread-brief")}\n` : ""}
Email body:
${wrapUntrusted((input.body || "").slice(0, 3000), "email:body")}`,
    },
  ];
}

export async function writeReplyDraft(
  input: ReplyDraftInput,
  options: CompletionOptions,
  honest = honestReplyDraftsEnabled(),
): Promise<string> {
  const messages = buildReplyDraftMessages(input, honest);
  const ask = async (extra: { role: "assistant" | "user"; content: string }[] = []) => {
    const response = await createCompletion(
      { model: DRAFT_MODEL, temperature: 0.25, messages: [...messages, ...extra] },
      options,
    );
    return response.choices[0]?.message?.content?.trim() || "";
  };
  const draft = await ask();
  if (!honest || !draft) return draft;

  const claims = findUnsupportedClaims(draft, {
    subject: input.subject,
    body: input.body,
    attachments: input.attachments ?? null,
    intent: input.intent,
  });
  if (claims.length === 0) return draft;
  try {
    // One rewrite, only for a draft the scan caught.
    const again = await ask([
      { role: "assistant", content: draft },
      { role: "user", content: rewriteRequest(claims) },
    ]);
    return again || draft;
  } catch (err) {
    // The user still gets the first draft to edit.
    logLlmFailure("[REPLY-DRAFT] rewrite failed", err, {
      ids: options.userId ? { userId: options.userId } : {},
    });
    return draft;
  }
}
