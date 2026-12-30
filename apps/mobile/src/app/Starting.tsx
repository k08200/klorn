/**
 * The start, while the app waits for the phone's own storage: the plain boot
 * surface, and if no answer comes, words and a button instead of an empty
 * screen. An answer that still arrives goes on by itself. Its words live here,
 * not in the catalogs: loading a catalog is one of the things that can fail.
 */
import { Component, type ReactNode, useEffect, useRef, useState } from "react";
import { deviceLocale, type Locale } from "../i18n";
import { Icon } from "../ui/Icon";
import "../ui/states.css";
import "./app-lock.css";

/** Far above a slow phone's normal start. */
export const START_LIMIT_MS = 8000;

export const START_TEXT: Record<Locale, { title: string; body: string; retry: string }> = {
  en: {
    title: "Klorn didn't open",
    body: "Try again. If it still doesn't open, close Klorn completely and open it once more.",
    retry: "Try again",
  },
  ko: {
    title: "Klorn을 열지 못했어요",
    body: "다시 시도해 주세요. 그래도 열리지 않으면 앱을 완전히 닫았다가 다시 열어 주세요.",
    retry: "다시 시도",
  },
  ja: {
    title: "Klornを開けませんでした",
    body: "もう一度お試しください。それでも開かない場合は、アプリを完全に終了してから開き直してください。",
    retry: "もう一度試す",
  },
  zh: {
    title: "未能打开 Klorn",
    body: "请重试。如果仍然打不开，请完全关闭应用后再重新打开。",
    retry: "重试",
  },
  es: {
    title: "Klorn no se ha abierto",
    body: "Inténtalo de nuevo. Si sigue sin abrirse, cierra Klorn por completo y vuelve a abrirlo.",
    retry: "Reintentar",
  },
  fr: {
    title: "Klorn ne s'est pas ouvert",
    body: "Réessayez. Si le problème persiste, fermez complètement Klorn, puis rouvrez-le.",
    retry: "Réessayer",
  },
  de: {
    title: "Klorn wurde nicht geöffnet",
    body: "Versuch es noch einmal. Wenn es weiterhin nicht klappt, schließ Klorn ganz und öffne es erneut.",
    retry: "Erneut versuchen",
  },
};

export function StartTrouble() {
  const locale = deviceLocale();
  const text = START_TEXT[locale];
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => title.current?.focus(), []);
  return (
    <main className="app-lock app-lock--start" lang={locale}>
      <span className="app-lock__mark">
        <Icon name="refresh" size={28} />
      </span>
      <h1 ref={title} className="app-lock__title" tabIndex={-1}>
        {text.title}
      </h1>
      <p className="app-lock__body">{text.body}</p>
      <button
        type="button"
        className="button button--primary app-lock__unlock"
        onClick={() => window.location.reload()}
      >
        {text.retry}
      </button>
    </main>
  );
}

/** `children` while waiting (default: the boot surface), then StartTrouble. */
export function Starting({ children }: { children?: ReactNode }) {
  const [late, setLate] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setLate(true), START_LIMIT_MS);
    return () => clearTimeout(timer);
  }, []);
  if (late) return <StartTrouble />;
  return children ?? <div className="boot" aria-busy="true" />;
}

/** Around the whole app: what ScreenBoundary does not hold would leave nothing on screen. */
export class StartBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  override render() {
    return this.state.failed ? <StartTrouble /> : this.props.children;
  }
}
