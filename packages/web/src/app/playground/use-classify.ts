"use client";

/**
 * The playground's two calls: classify — one inference, either on Klorn's own
 * account (key-free demo) or on the visitor's key — and the "Wrong lane?"
 * feedback. Errors come back as i18n keys plus an optional upstream detail, so
 * the page renders them in the visitor's language; the server's own English
 * message is never shown.
 *
 * The request body and the refusal mapping live in classify-wire.ts, pure and
 * unit-tested; this hook is the React shell around them.
 */

import type { LiveTier, Tier } from "@klorn/contract";
import { useCallback, useState } from "react";
import { API_BASE } from "@/lib/api";
import {
  type ClassifyRequest,
  classifyErrorFor,
  classifyRequestBody,
  modelThatRan,
  type WireError,
} from "./classify-wire";
import type { DecidedBy } from "./decided";
import { type FactsVerdict, parseFactsVerdict } from "./facts-result";

export interface Features {
  confidence: number;
  senderTrust: number;
  reversibility: number;
  urgency: number;
}

export interface ClassifyResult {
  tier: Tier;
  reason: string;
  features: Features;
  source: string;
  decidedBy?: DecidedBy;
  /**
   * The model the server actually ran, reported by the demo path. Absent on
   * the BYOK path (we chose that model, so we already know it) and absent from
   * any server older than this field — hence optional, with a fallback.
   */
  model?: string;
}

export interface SortedResult extends ClassifyResult {
  model: string;
  seconds: number;
  /** The subject that was classified — feedback reports this, not a later edit. */
  subject: string;
}

/** A key-free sort on a server that decides from facts (facts-result.ts). */
export interface SortedFacts extends FactsVerdict {
  seconds: number;
  subject: string;
}

/** What the "Wrong lane?" report needs, from either kind of result. */
export type FeedbackSubject = Pick<SortedResult, "tier" | "source" | "subject"> & {
  model: string | null;
};

/** Same ceiling the old page used: a stalled model fails fast, not forever. */
export const CLASSIFY_TIMEOUT_SECONDS = 40;
const CLASSIFY_TIMEOUT_MS = CLASSIFY_TIMEOUT_SECONDS * 1000;

/** The browser's IANA zone; undefined where it cannot be read (the server then uses UTC). */
function browserTimeZone(): string | undefined {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || undefined;
  } catch {
    return undefined;
  }
}

function isResult(data: unknown): data is ClassifyResult {
  if (!data || typeof data !== "object") return false;
  const d = data as Partial<ClassifyResult>;
  return typeof d.tier === "string" && typeof d.features === "object" && d.features !== null;
}

/** The answer with what the card needs besides it, or null when it is no verdict. */
function sortedFrom(
  data: unknown,
  input: ClassifyRequest,
  seconds: number,
): SortedResult | SortedFacts | null {
  const subject = input.subject.trim();
  const facts = parseFactsVerdict(data);
  if (facts) return { ...facts, seconds, subject };
  if (!isResult(data)) return null;
  return { ...data, model: modelThatRan(input, data.model), seconds, subject };
}

export function useClassify() {
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<SortedResult | SortedFacts | null>(null);
  const [error, setError] = useState<WireError | null>(null);

  const reset = useCallback(() => {
    setResult(null);
    setError(null);
  }, []);

  const classify = useCallback(async (input: ClassifyRequest): Promise<boolean> => {
    setLoading(true);
    setError(null);
    setResult(null);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), CLASSIFY_TIMEOUT_MS);
    const started = performance.now();
    try {
      const res = await fetch(`${API_BASE}/api/playground/classify`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: controller.signal,
        body: JSON.stringify(classifyRequestBody(input, browserTimeZone())),
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => null)) as unknown;
        setError(classifyErrorFor(res.status, data, input.mode));
        return false;
      }
      const data: unknown = await res.json();
      const seconds = Math.round((performance.now() - started) / 100) / 10;
      const sorted = sortedFrom(data, input, seconds);
      if (!sorted) {
        // A 200 whose body is not a verdict is the same class of failure as a
        // 5xx, so it reads by mode too.
        setError(classifyErrorFor(res.status, null, input.mode));
        return false;
      }
      setResult(sorted);
      return true;
    } catch (err) {
      const timedOut = err instanceof DOMException && err.name === "AbortError";
      if (!timedOut) {
        setError({ key: "playground.error.network" });
      } else {
        // The BYOK timeout copy says to pick a faster model; in demo mode there
        // is no model to pick, so it would point at a control that isn't there.
        setError({
          key: input.mode === "demo" ? "playground.error.demoTimeout" : "playground.error.timeout",
        });
      }
      return false;
    } finally {
      clearTimeout(timer);
      setLoading(false);
    }
  }, []);

  return { loading, result, error, setError, classify, reset };
}

export type FeedbackState =
  | { status: "idle" }
  | { status: "sending"; tier: LiveTier }
  | { status: "sent"; tier: LiveTier }
  | { status: "error" };

/** Thanks only once the server accepted it; a failure says so. */
export async function sendFeedback(
  result: FeedbackSubject,
  correctTier: LiveTier,
): Promise<boolean> {
  try {
    const res = await fetch(`${API_BASE}/api/playground/feedback`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        subject: result.subject,
        predictedTier: result.tier,
        correctTier,
        ...(result.model ? { model: result.model.slice(0, 120) } : {}),
        source: result.source.slice(0, 40),
      }),
    });
    return res.ok;
  } catch {
    // Network failure: the caller shows the error state.
    return false;
  }
}
