import type { ShownMailState } from "@klorn/contract";

/**
 * A state's sign, the same everywhere: a filled disc (mine), a clock (waiting), a ring with
 * a dot (to read), a ring with a tick (done). Always beside the word, never instead of it.
 * What is put off or not read yet has none.
 */
export function StateGlyph({ state, size = 14 }: { state: ShownMailState; size?: number }) {
  if (state === "later" || state === "unsorted") return null;
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth="2.4"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="ms-glyph"
      data-state={state}
    >
      {state === "mine" ? (
        <circle cx="12" cy="12" r="8" fill="currentColor" />
      ) : (
        <circle cx="12" cy="12" r="9" />
      )}
      {state === "waiting" && <path d="M12 7v5l3.2 2" />}
      {state === "see" && <circle cx="12" cy="12" r="3" fill="currentColor" stroke="none" />}
      {state === "done" && <path d="m8 12.4 2.7 2.6L16 9.6" />}
    </svg>
  );
}
