/**
 * The state of the user's own AI key, next to the key in Settings → Assistant.
 * The API sends it only while the notice is switched on for the user
 * (packages/api/src/llm/own-key-status.ts); absent or null, the row looks as
 * it did before.
 */

export type OwnKeyFailure = "rejected" | "no_credit" | "limit";

export type OwnKeyState =
  | { state: "working" }
  | { state: "failing"; since: string; reason: OwnKeyFailure };

export interface OwnKeyView {
  status: "connected" | "failed";
  labelKey: string;
  /** Why it does not work and what happens meanwhile; null while it works. */
  trouble: { reasonKey: string; nextKey: string; since: string } | null;
}

export function ownKeyView(state: OwnKeyState | null | undefined): OwnKeyView {
  if (!state) return { status: "connected", labelKey: "byok.usingYourKey", trouble: null };
  if (state.state === "working") {
    return { status: "connected", labelKey: "byok.key.working", trouble: null };
  }
  return {
    status: "failed",
    labelKey: "byok.key.failing",
    trouble: {
      reasonKey: `byok.key.why.${state.reason}`,
      nextKey: `byok.key.next.${state.reason}`,
      since: state.since,
    },
  };
}
