/**
 * Writes one reply draft for the user to review: the prompt, the model call,
 * nothing else. No database here, so scripts/reply-draft-bench.ts measures
 * the same code the routes run (routes/email-replies.ts gathers the facts).
 */

import { type CompletionOptions, createCompletion, DRAFT_MODEL } from "../llm/openai.js";
import { logLlmFailure } from "../llm/report-llm-failure.js";
import type { ProviderCredentials } from "../providers/index.js";
import { wrapUntrusted } from "../untrusted.js";
import {
  type AnswerSheet,
  type AnswerSheetInput,
  buildAnswerMessages,
  readAnswerSheet,
} from "./answer-choices.js";
import type { AttachmentCandidateProfile } from "./email-attachments.js";
import { withoutProductSignature } from "./product-signature.js";
import {
  findUnsupportedClaims,
  honestReplyDraftsEnabled,
  rewriteRequest,
  withoutTaskNotes,
} from "./reply-draft-claims.js";
import { buildReplySystemPrompt, filesLine } from "./reply-prompt.js";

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
  /** File names on the mail, null when not known (knownFileNames). Used only when honest. */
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

export function buildReplyDraftMessages(input: ReplyDraftInput, honest = false) {
  return [
    {
      role: "system" as const,
      content: buildReplySystemPrompt({
        voiceHint: input.voiceHint,
        toneHint: input.toneHint,
        honest,
        decided: Boolean(input.intent),
      }),
    },
    {
      role: "user" as const,
      content: `User intent: ${wrapUntrusted(input.intent || "Draft a helpful reply.", "reply:intent")}
From: ${wrapUntrusted(input.from, "email:from")}
Subject: ${wrapUntrusted(input.subject, "email:subject")}
Klorn summary: ${wrapUntrusted(input.summary || "", "email:summary")}
Action items: ${wrapUntrusted(input.actionItems.join("; "), "email:actions")}
${wrapUntrusted(candidateBlock(input.candidateProfile), "email:candidate")}${honest ? `\n${filesLine(input.attachments)}` : ""}
${input.calendarFacts ? `\n${input.calendarFacts}\n` : ""}${input.senderContext ? `\n${input.senderContext}\n` : ""}${input.threadBrief ? `\nThread context (why this arrived now — answer THIS, not just the last message):\n${wrapUntrusted(input.threadBrief, "thread-brief")}\n` : ""}
Email body:
${wrapUntrusted((input.body || "").slice(0, 3000), "email:body")}`,
    },
  ];
}

/**
 * The model a draft is written by. Free: the one model Free has, whatever
 * DRAFT_MODEL says and whatever the account picked while it was on Pro. Their
 * credentials carry it with no key scope (getUserLlmCredentials); every other
 * plan has a scope, and keeps the pin.
 */
export function draftModelFor(credentials: ProviderCredentials | undefined): string {
  const onFree = credentials?.userModel !== undefined && credentials.quotaScope === undefined;
  return onFree ? (credentials.userModel as string) : DRAFT_MODEL;
}

export async function writeReplyDraft(
  input: ReplyDraftInput,
  options: CompletionOptions,
  honest = honestReplyDraftsEnabled(),
): Promise<string> {
  const messages = buildReplyDraftMessages(input, honest);
  const ask = async (extra: { role: "assistant" | "user"; content: string }[] = []) => {
    const response = await createCompletion(
      {
        model: draftModelFor(options.credentials),
        temperature: 0.25,
        messages: [...messages, ...extra],
      },
      options,
    );
    const text = response.choices[0]?.message?.content?.trim() || "";
    return withoutProductSignature(honest ? withoutTaskNotes(text) : text, [
      input.from,
      input.subject,
      input.body,
      input.intent,
      input.voiceHint,
    ]);
  };
  const draft = await ask();
  if (!honest || !draft) return draft;

  const claims = findUnsupportedClaims(draft, {
    from: input.from,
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

/**
 * The ready answers on Home, one call. With `honest`, a sheet in which the
 * scan finds an unsupported claim is written once more, and an answer it still
 * catches is left out while two others remain. Throws on non-JSON.
 */
export async function writeAnswerSheet(
  input: AnswerSheetInput,
  options: CompletionOptions,
): Promise<AnswerSheet> {
  const messages = buildAnswerMessages(input);
  const ask = async (extra: { role: "assistant" | "user"; content: string }[] = []) => {
    const response = await createCompletion(
      {
        model: draftModelFor(options.credentials),
        temperature: 0.2,
        response_format: { type: "json_object" },
        messages: [...messages, ...extra],
      },
      options,
    );
    return response.choices[0]?.message?.content ?? "";
  };
  const read = (raw: string): AnswerSheet => {
    const known = [input.subject, input.calendarFacts, input.threadBrief].filter(Boolean);
    const sheet = readAnswerSheet(raw, input.body, input.openFields ? known.join("\n") : null);
    const said = [input.from, input.subject, input.body, input.voiceHint];
    return {
      ...sheet,
      choices: sheet.choices.map((choice) => ({
        ...choice,
        reply: withoutProductSignature(choice.reply, said),
      })),
    };
  };
  const raw = await ask();
  const sheet = read(raw);
  if (!input.honest) return sheet;

  const claimsIn = ({ label, reply }: AnswerSheet["choices"][number]) =>
    findUnsupportedClaims(reply, {
      from: input.from,
      subject: input.subject,
      body: input.body,
      attachments: input.attachments,
      intent: label,
    });
  const claims = sheet.choices.flatMap((choice) =>
    claimsIn(choice).map((claim) => `${choice.label}: ${claim}`),
  );
  if (claims.length === 0) return sheet;
  try {
    const again = read(
      await ask([
        { role: "assistant", content: raw },
        {
          role: "user",
          content: rewriteRequest(claims, "Return the whole JSON again, with the same labels."),
        },
      ]),
    );
    const kept = again.choices.length >= sheet.choices.length ? again : sheet;
    // An answer still caught is not offered, as long as two others remain.
    const clean = kept.choices.filter((choice) => claimsIn(choice).length === 0);
    return clean.length >= 2 ? { ...kept, choices: clean } : kept;
  } catch (err) {
    // The user still gets the first answers to edit.
    logLlmFailure("[ANSWER-CHOICES] rewrite failed", err, {
      ids: options.userId ? { userId: options.userId } : {},
    });
    return sheet;
  }
}
