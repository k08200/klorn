import { sourceGlyph } from "../../lib/source-provider";
import { NaverMark } from "../auth/provider-marks";

/**
 * A mail service's mark in its own colours, in one 20px box: Gmail's M,
 * Naver's green tile, Klorn's mark, and a tile in the service's colour with
 * its monogram for the rest. A service we do not know stays neutral.
 * Named for a screen reader, so the service is never told by colour alone.
 */
const TILE: Readonly<Record<string, string>> = {
  OUTLOOK: "bg-[#0f6cbd] text-white",
  ICLOUD: "bg-[#1f7ae0] text-white",
  DAUM: "bg-[#2f6bff] text-white",
  KAKAO: "bg-[#fee500] text-[#191919]",
  YAHOO: "bg-[#6001d2] text-white",
  AOL: "bg-[#111111] text-white",
  FASTMAIL: "bg-[#0067b9] text-white",
  ZOHO: "bg-[#d8232a] text-white",
  ZOHOPRO: "bg-[#d8232a] text-white",
};

function GmailMark() {
  return (
    <span
      aria-hidden="true"
      className="flex size-5 shrink-0 items-center justify-center rounded-[4px] border border-hairline bg-white"
    >
      <svg aria-hidden="true" className="h-2.5 w-3.5" viewBox="52 42 88 66">
        <path fill="#4285f4" d="M58 108h14V74L52 59v43c0 3.32 2.69 6 6 6" />
        <path fill="#34a853" d="M120 108h14c3.32 0 6-2.69 6-6V59l-20 15" />
        <path fill="#fbbc04" d="M120 48v26l20-15v-8c0-7.42-8.47-11.65-14.4-7.2" />
        <path fill="#ea4335" d="M72 74V48l24 18 24-18v26L96 92" />
        <path fill="#c5221f" d="M52 51v8l20 15V48l-5.6-4.2c-5.94-4.45-14.4-.22-14.4 7.2" />
      </svg>
    </span>
  );
}

/**
 * Naver's green is under 3:1 on the light sidebar, so its tile has an edge in
 * a darker green; the mark itself stays Naver's.
 */
const NAVER_EDGE = "rounded-[5px] ring-1 ring-inset ring-[#00803a]";

function MarkArt({ provider }: { provider: string }) {
  const key = provider.toUpperCase();
  if (key === "GOOGLE") return <GmailMark />;
  if (key === "NAVER") {
    return (
      <span className="relative flex">
        <NaverMark />
        <span className={`absolute inset-0 ${NAVER_EDGE}`} />
      </span>
    );
  }
  if (key === "KLORN") {
    return <img src="/brand/mark.svg?v=matte2" alt="" className="size-5 rounded-[4px]" />;
  }
  const { glyph } = sourceGlyph(provider);
  return (
    <span
      aria-hidden="true"
      className={`flex size-5 shrink-0 items-center justify-center overflow-hidden rounded-[4px] text-role-caption font-semibold leading-none ${
        TILE[key] ?? "border border-hairline bg-surface-panel text-ink-2"
      }`}
    >
      {/* A 20px tile holds two letters: AOL is A, IMAP is @. */}
      {glyph.length > 2 ? (key === "IMAP" ? "@" : glyph.slice(0, 1)) : glyph}
    </span>
  );
}

export function ProviderMark({ provider }: { provider: string }) {
  return (
    <span role="img" aria-label={sourceGlyph(provider).name} className="flex shrink-0">
      <MarkArt provider={provider} />
    </span>
  );
}
