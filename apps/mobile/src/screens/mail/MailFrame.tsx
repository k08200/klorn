/**
 * The mail body as the sender designed it, without letting it touch the app
 * (the mobile twin of the web reader's MailHtmlBody, #1455):
 *
 *  - <iframe sandbox="allow-same-origin"> — NO allow-scripts, ever: nothing in
 *    the mail runs, no forms, no popups, no top navigation. allow-same-origin
 *    (without scripts it grants the mail nothing) lets the app — not the mail
 *    — reach into the frame to measure its height and to take link taps: a
 *    script-less frame cannot hand a link to the native shell any other way,
 *    and in an Android WebView a popup would open inside the app.
 *    On iPhone WebKit ignores the app's listeners in such a frame, so there
 *    the sandbox also has allow-popups and links open as new windows, which
 *    Capacitor's iOS shell always hands to the system (never inside the app).
 *  - srcdoc from mail-html.ts: second sanitizing pass + a CSP meta allowing no
 *    loads but images, and remote images only after "이미지 보기".
 *  - Links: https → the system browser (@capacitor/browser); mailto → a new
 *    mail in Klorn (on iPhone: the phone's mail app); anything else does nothing.
 *  - Dark mode: uncoloured mail on the dark surface, designed mail on its own
 *    light sheet (mail-html.ts frameTheme).
 *  - cid: inline images are fetched through the authed API and inlined as
 *    data: urls (they come from Klorn, so they carry no tracking).
 *  - Size: the body follows the OS text size, and a two-finger pinch makes it
 *    bigger — the text re-wraps in a text mail, the picture zooms and pans in
 *    a wide (designed) one (reader-zoom.ts).
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { getServices } from "../../app/services";
import { useI18n } from "../../i18n/I18nProvider";
import { openExternal } from "../../platform/external";
import { MailGlyph } from "../../ui/MailGlyph";
import {
  buildMailSrcdoc,
  cidRefs,
  countRemoteImages,
  frameListenersBlocked,
  frameTheme,
  MAIL_FRAME_MIN_HEIGHT,
  mailLinkAction,
} from "./mail-html";
import {
  type BodyKind,
  bodyKindOf,
  distanceOf,
  loadTextScale,
  osTextFactor,
  pinchScale,
  saveTextScale,
  textZoom,
} from "./reader-zoom";

/** Frame sandbox: never allow-scripts (with allow-same-origin it would void the sandbox). */
const WINDOW_LINKS = frameListenersBlocked(navigator.userAgent);
export const FRAME_SANDBOX = WINDOW_LINKS ? "allow-same-origin allow-popups" : "allow-same-origin";
const MAX_INLINE_IMAGE_BYTES = 2 * 1024 * 1024;
const RASTER = /^image\/(png|gif|jpe?g|webp|bmp|avif)$/i;

function useDarkScheme(): boolean {
  const read = () => {
    const forced = document.documentElement.getAttribute("data-theme");
    if (forced === "dark") return true;
    if (forced === "light") return false;
    return window.matchMedia?.("(prefers-color-scheme: dark)").matches ?? false;
  };
  const [dark, setDark] = useState(read);
  useEffect(() => {
    const mq = window.matchMedia?.("(prefers-color-scheme: dark)");
    const update = () => setDark(read());
    mq?.addEventListener?.("change", update);
    const mo = new MutationObserver(update);
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    return () => {
      mq?.removeEventListener?.("change", update);
      mo.disconnect();
    };
  }, []);
  return dark;
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

function useInlineImages(emailId: string, html: string) {
  const cids = useMemo(() => cidRefs(html), [html]);
  const [images, setImages] = useState<Record<string, string> | null>(cids.length ? null : {});
  useEffect(() => {
    if (cids.length === 0) {
      setImages({});
      return;
    }
    let cancelled = false;
    setImages(null);
    void Promise.all(
      cids.map(async (cid) => {
        try {
          const blob = await getServices().api.getBlob(
            `/api/email/${encodeURIComponent(emailId)}/inline/${encodeURIComponent(cid)}`,
          );
          if (!RASTER.test(blob.type) || blob.size > MAX_INLINE_IMAGE_BYTES) return null;
          return [cid, await blobToDataUrl(blob)] as const;
        } catch {
          return null;
        }
      }),
    ).then((pairs) => {
      if (cancelled) return;
      setImages(
        Object.fromEntries(pairs.filter((p): p is readonly [string, string] => p !== null)),
      );
    });
    return () => {
      cancelled = true;
    };
  }, [emailId, cids]);
  return images;
}

export function MailFrame({
  emailId,
  html,
  onMailto,
}: {
  emailId: string;
  html: string;
  onMailto: (address: string) => void;
}) {
  const { t } = useI18n();
  const dark = useDarkScheme();
  const [allowRemote, setAllowRemote] = useState(false);
  const [height, setHeight] = useState(MAIL_FRAME_MIN_HEIGHT);
  const frameRef = useRef<HTMLIFrameElement>(null);
  const inline = useInlineImages(emailId, html);
  const remote = useMemo(() => countRemoteImages(html), [html]);
  const theme = frameTheme(html, dark);
  const srcDoc = useMemo(
    () =>
      buildMailSrcdoc(html, {
        allowRemoteImages: allowRemote,
        inlineImages: inline ?? undefined,
        theme,
        windowLinks: WINDOW_LINKS,
      }),
    [html, allowRemote, inline, theme],
  );
  const mailtoRef = useRef(onMailto);
  mailtoRef.current = onMailto;

  // Size: the OS text size, the remembered pinch, and the mail's kind.
  const [textScale, setTextScale] = useState(1);
  const [wideScale, setWideScale] = useState(1);
  const [kind, setKind] = useState<BodyKind>("text");
  const [osFactor, setOsFactor] = useState(1);
  useEffect(() => {
    void loadTextScale().then(setTextScale);
    const read = () =>
      setOsFactor(
        osTextFactor(Number.parseFloat(getComputedStyle(document.documentElement).fontSize)),
      );
    read();
    window.addEventListener("resize", read);
    return () => window.removeEventListener("resize", read);
  }, []);
  const sizeRef = useRef({ textScale, wideScale, kind, osFactor });
  sizeRef.current = { textScale, wideScale, kind, osFactor };
  const measureRef = useRef<() => void>(() => {});

  // A text mail re-wraps at its zoom; a wide one keeps its width and scales as a picture.
  useEffect(() => {
    const doc = frameRef.current?.contentDocument;
    if (!doc?.documentElement) return;
    doc.documentElement.style.setProperty(
      "zoom",
      kind === "text" ? String(textZoom(osFactor, textScale)) : "1",
    );
    measureRef.current();
  }, [kind, osFactor, textScale]);

  // Reset the image choice when a different mail opens.
  useEffect(() => setAllowRemote(false), [emailId]);

  const onLoad = () => {
    const frame = frameRef.current;
    const doc = frame?.contentDocument;
    if (!frame || !doc) return;
    const measure = () => {
      // The drawn height, zoom included (scrollHeight's treatment of `zoom`
      // differs between engines; the root's box does not).
      const h = Math.max(
        doc.documentElement.getBoundingClientRect().height,
        doc.body?.getBoundingClientRect().height ?? 0,
      );
      setHeight(Math.max(MAIL_FRAME_MIN_HEIGHT, Math.ceil(h)));
    };
    measureRef.current = measure;
    // Text or wide: measured once, at zoom 1, against the frame's own width.
    doc.documentElement.style.setProperty("zoom", "1");
    const nextKind = bodyKindOf(doc.documentElement.scrollWidth, frame.clientWidth);
    setKind(nextKind);
    doc.documentElement.style.setProperty(
      "zoom",
      nextKind === "text"
        ? String(textZoom(sizeRef.current.osFactor, sizeRef.current.textScale))
        : "1",
    );
    if (nextKind === "wide") {
      // A wide mail is laid out at its own width; the frame scrolls sideways.
      frame.style.width = `${doc.documentElement.scrollWidth}px`;
    }
    measure();
    for (const img of doc.images) img.addEventListener("load", measure, { once: true });
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(measure) : null;
    if (doc.body) ro?.observe(doc.body);
    // Two-finger pinch: text size for a text mail, a zoom for a wide one.
    let pinch: { distance: number; scale: number } | null = null;
    let frameRequest = 0;
    doc.addEventListener(
      "touchstart",
      (event) => {
        const [a, b] = [event.touches[0], event.touches[1]];
        if (event.touches.length !== 2 || !a || !b) return;
        const current = sizeRef.current;
        pinch = {
          distance: distanceOf(a, b),
          scale: current.kind === "text" ? current.textScale : current.wideScale,
        };
      },
      { passive: true },
    );
    doc.addEventListener(
      "touchmove",
      (event) => {
        const [a, b] = [event.touches[0], event.touches[1]];
        if (!pinch || event.touches.length !== 2 || !a || !b) return;
        // The pinch is ours: the app itself must not zoom.
        event.preventDefault();
        const next = pinchScale(
          pinch.scale,
          pinch.distance,
          distanceOf(a, b),
          sizeRef.current.kind,
        );
        cancelAnimationFrame(frameRequest);
        frameRequest = requestAnimationFrame(() =>
          sizeRef.current.kind === "text" ? setTextScale(next) : setWideScale(next),
        );
      },
      { passive: false },
    );
    const endPinch = (event: TouchEvent) => {
      if (!pinch || event.touches.length >= 2) return;
      pinch = null;
      if (sizeRef.current.kind === "text") saveTextScale(sizeRef.current.textScale);
    };
    doc.addEventListener("touchend", endPinch);
    doc.addEventListener("touchcancel", endPinch);

    // Links belong to the app: system browser for https, Klorn compose for mailto.
    doc.addEventListener("click", (event) => {
      const anchor = (event.target as Element | null)?.closest?.("a");
      if (!anchor) return;
      event.preventDefault();
      const action = mailLinkAction(anchor.getAttribute("href"));
      if (action?.kind === "browser") void openExternal(action.url);
      else if (action?.kind === "mailto") mailtoRef.current(action.address);
    });
    frame.addEventListener("load", () => ro?.disconnect(), { once: true });
  };

  return (
    <div className="mail-frame" data-theme-frame={theme}>
      {remote > 0 && !allowRemote ? (
        <div className="mail-frame__images">
          <MailGlyph name="image" size={18} className="mail-frame__images-icon" />
          <span className="mail-frame__images-text">{t("reader.images.blocked")}</span>
          <button
            type="button"
            className="button button--quiet mail-frame__images-btn"
            onClick={() => setAllowRemote(true)}
          >
            {t("reader.images.show")}
          </button>
        </div>
      ) : null}
      {inline === null ? (
        <div className="skeleton skeleton--block mail-frame__skeleton" aria-busy="true" />
      ) : (
        <div
          className="mail-frame__viewport"
          data-kind={kind}
          style={
            kind === "wide" ? { height: height * wideScale * fitOf(frameRef.current) } : undefined
          }
        >
          <iframe
            ref={frameRef}
            title={t("reader.frameTitle")}
            sandbox={FRAME_SANDBOX}
            referrerPolicy="no-referrer"
            srcDoc={srcDoc}
            onLoad={onLoad}
            style={
              kind === "wide"
                ? {
                    height,
                    transform: `scale(${wideScale * fitOf(frameRef.current)})`,
                    transformOrigin: "0 0",
                  }
                : { height }
            }
            className="mail-frame__iframe"
          />
        </div>
      )}
    </div>
  );
}

/**
 * A wide mail opens fitted to the screen: its own width scaled down to the
 * viewport's (the pinch then zooms from there, up to 300%).
 */
function fitOf(frame: HTMLIFrameElement | null): number {
  const viewport = frame?.parentElement?.clientWidth ?? 0;
  const width = frame?.offsetWidth ?? 0;
  return viewport > 0 && width > viewport ? viewport / width : 1;
}
