/**
 * A mail service's mark in its own colours (the web's
 * components/ui/provider-mark.tsx): Gmail's M, Naver's green tile, and a tile
 * in the service's colour with its letters for the rest. A service we do not
 * know stays neutral. Named for a screen reader, so the service is never told
 * by colour alone.
 */
import "./provider-mark.css";

interface Service {
  name: string;
  letters: string;
}

const SERVICES: Readonly<Record<string, Service>> = {
  GOOGLE: { name: "Google", letters: "G" },
  NAVER: { name: "Naver", letters: "N" },
  OUTLOOK: { name: "Microsoft", letters: "M" },
  ICLOUD: { name: "iCloud", letters: "iC" },
  DAUM: { name: "Daum", letters: "D" },
  KAKAO: { name: "Kakao", letters: "Ka" },
  YAHOO: { name: "Yahoo", letters: "Y" },
  AOL: { name: "AOL", letters: "A" },
  FASTMAIL: { name: "Fastmail", letters: "F" },
  ZOHO: { name: "Zoho", letters: "Z" },
  ZOHOPRO: { name: "Zoho", letters: "Z" },
  IMAP: { name: "IMAP", letters: "@" },
  KLORN: { name: "Klorn", letters: "K" },
};

function Art({ service, letters }: { service: string; letters: string }) {
  if (service === "GOOGLE") {
    return (
      <svg aria-hidden="true" width="14" height="10.5" viewBox="52 42 88 66">
        <path className="pm-g1" d="M58 108h14V74L52 59v43c0 3.32 2.69 6 6 6" />
        <path className="pm-g2" d="M120 108h14c3.32 0 6-2.69 6-6V59l-20 15" />
        <path className="pm-g3" d="M120 48v26l20-15v-8c0-7.42-8.47-11.65-14.4-7.2" />
        <path className="pm-g4" d="M72 74V48l24 18 24-18v26L96 92" />
        <path className="pm-g5" d="M52 51v8l20 15V48l-5.6-4.2c-5.94-4.45-14.4-.22-14.4 7.2" />
      </svg>
    );
  }
  if (service === "NAVER") {
    return (
      <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24">
        <path className="pm-n" d="M13.9 6.5v5.4L10.1 6.5H6.5v11h3.6v-5.4l3.8 5.4h3.6v-11z" />
      </svg>
    );
  }
  return <span aria-hidden="true">{letters}</span>;
}

export function ProviderMark({ provider }: { provider: string }) {
  const key = provider.toUpperCase();
  const service = SERVICES[key] ?? { name: provider, letters: "@" };
  return (
    <span
      className="provider-mark"
      role="img"
      aria-label={service.name}
      data-service={SERVICES[key] ? key : undefined}
    >
      <Art service={key} letters={service.letters} />
    </span>
  );
}
