"use client";

/**
 * A PDF from a mail, drawn by pdf.js page by page. Its own chunk, loaded when a
 * PDF is opened; the worker, character maps and fonts come from our own site
 * (scripts/pdf-assets.mjs).
 *
 * Only drawn: no scripts, no XFA forms, no links and no files inside the PDF are
 * followed or opened, because the parts of pdf.js that do so are not used. A page
 * is drawn when it comes near the screen and dropped when it leaves; its pixels
 * are capped, and closing ends the worker with everything it holds. The text
 * layer over each page is what screen readers read and what can be selected.
 */

import type { PDFDocumentLoadingTask, PDFDocumentProxy } from "pdfjs-dist";
import { type RefObject, useEffect, useRef, useState } from "react";
import { useT } from "../../../lib/i18n";
import { captureClientError } from "../../../lib/sentry";
import styles from "./pdf-pages.module.css";
import type { ViewFailure } from "./view-failure";

type PdfJs = typeof import("pdfjs-dist");
interface OpenPdf {
  pdfjs: PdfJs;
  doc: PDFDocumentProxy;
  /** Height divided by width of the first page: the guess for pages not drawn yet. */
  ratio: number;
}

/** What one page may take: 4 bytes a pixel, so 32 MB. */
const MAX_PAGE_PIXELS = 8_000_000;
const MAX_EDGE_PIXELS = 8192;
/** A picture inside a page above this is left out. */
const MAX_IMAGE_PIXELS = 50_000_000;
/** More pages than this are only downloaded. */
const MAX_PAGES = 500;
const MAX_PAGE_WIDTH = 900;

export function PdfPages({
  file,
  zoom,
  areaRef,
  onFail,
}: {
  file: Blob;
  zoom: number;
  /** The scrolling area the pages are in. */
  areaRef: RefObject<HTMLElement | null>;
  onFail: (why: ViewFailure) => void;
}) {
  const { t } = useT();
  const [pdf, setPdf] = useState<OpenPdf | null>(null);
  const width = useAreaWidth(areaRef);
  const onFailRef = useRef(onFail);
  onFailRef.current = onFail;

  useEffect(() => {
    let closed = false;
    let task: PDFDocumentLoadingTask | null = null;
    (async () => {
      try {
        const [pdfjs, data] = await Promise.all([loadPdfJs(), file.arrayBuffer()]);
        if (closed) return;
        task = pdfjs.getDocument(openOptions(pdfjs.version, data));
        const doc = await task.promise;
        const { width: w, height: h } = (await doc.getPage(1)).getViewport({ scale: 1 });
        if (!closed) setPdf({ pdfjs, doc, ratio: h / w });
      } catch (err) {
        if (closed) return;
        const name = err instanceof Error ? err.name : "";
        if (name !== "PasswordException" && name !== "InvalidPDFException") {
          captureClientError(err, { scope: "email.attachment.pdf" });
        }
        onFailRef.current(name === "PasswordException" ? "locked" : "damaged");
      }
    })();
    return () => {
      closed = true;
      setPdf(null);
      // Ends the worker, and with it the file and everything read from it.
      void task?.destroy();
    };
  }, [file]);

  if (!pdf || width === 0) {
    return (
      <p role="status" className="place-self-center text-role-body text-ink-2">
        {t("emailDetail.attachment.view.loading")}
      </p>
    );
  }
  const total = pdf.doc.numPages;
  const pageWidth = Math.round(Math.min(width - 24, MAX_PAGE_WIDTH) * zoom);
  return (
    <div className="mx-auto flex w-max flex-col gap-3 p-3">
      {Array.from({ length: Math.min(total, MAX_PAGES) }, (_, i) => i + 1).map((number) => (
        <PdfPage
          key={number}
          pdf={pdf}
          number={number}
          width={pageWidth}
          areaRef={areaRef}
          label={t("emailDetail.attachment.view.page", {
            index: String(number),
            total: String(total),
          })}
        />
      ))}
      {total > MAX_PAGES && (
        <p className="p-3 text-center text-role-body text-ink-2">
          {t("emailDetail.attachment.view.morePages", { count: String(MAX_PAGES) })}
        </p>
      )}
    </div>
  );
}

function PdfPage({
  pdf,
  number,
  width,
  areaRef,
  label,
}: {
  pdf: OpenPdf;
  number: number;
  width: number;
  areaRef: RefObject<HTMLElement | null>;
  label: string;
}) {
  const { t } = useT();
  const pageRef = useRef<HTMLElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const textRef = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(false);
  const [ratio, setRatio] = useState(pdf.ratio);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const page = pageRef.current;
    if (!page) return;
    const watcher = new IntersectionObserver(([entry]) => setNear(entry.isIntersecting), {
      root: areaRef.current,
      rootMargin: "50% 0px",
    });
    watcher.observe(page);
    return () => watcher.disconnect();
  }, [areaRef]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const text = textRef.current;
    if (!near || !canvas || !text) return;
    let gone = false;
    let stop = () => {};
    (async () => {
      try {
        const page = await pdf.doc.getPage(number);
        if (gone) return;
        const size = page.getViewport({ scale: 1 });
        const scale = width / size.width;
        const viewport = page.getViewport({ scale });
        setRatio(size.height / size.width);
        const sharp = Math.min(
          window.devicePixelRatio || 1,
          Math.sqrt(MAX_PAGE_PIXELS / (viewport.width * viewport.height)),
          MAX_EDGE_PIXELS / Math.max(viewport.width, viewport.height),
        );
        canvas.width = Math.max(1, Math.floor(viewport.width * sharp));
        canvas.height = Math.max(1, Math.floor(viewport.height * sharp));
        const drawing = page.render({
          canvas,
          viewport,
          transform: [sharp, 0, 0, sharp, 0, 0],
        });
        text.style.setProperty("--total-scale-factor", String(scale));
        const layer = new pdf.pdfjs.TextLayer({
          textContentSource: page.streamTextContent(),
          container: text,
          viewport,
        });
        stop = () => {
          drawing.cancel();
          layer.cancel();
          page.cleanup();
        };
        await Promise.all([drawing.promise, layer.render()]);
      } catch (err) {
        if (gone) return;
        captureClientError(err, { scope: "email.attachment.pdf.page" });
        setFailed(true);
      }
    })();
    return () => {
      gone = true;
      stop();
      // A canvas of no size holds no memory.
      canvas.width = 0;
      canvas.height = 0;
      text.replaceChildren();
    };
  }, [near, pdf, number, width]);

  return (
    <section
      ref={pageRef}
      aria-label={label}
      className="relative shrink-0 overflow-hidden border border-hairline bg-white"
      style={{ width, height: Math.max(1, Math.round(width * ratio)) }}
    >
      <canvas ref={canvasRef} className="absolute inset-0 size-full" />
      <div ref={textRef} className={styles.text} />
      {failed && (
        <p role="alert" className="absolute inset-0 grid place-items-center bg-surface-panel p-4">
          {t("emailDetail.attachment.view.error.page")}
        </p>
      )}
    </section>
  );
}

/** The width inside the scrolling area; 0 until it is measured. */
function useAreaWidth(areaRef: RefObject<HTMLElement | null>): number {
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const area = areaRef.current;
    if (!area) return;
    const watcher = new ResizeObserver(() => setWidth(area.clientWidth));
    watcher.observe(area);
    return () => watcher.disconnect();
  }, [areaRef]);
  return width;
}

async function loadPdfJs(): Promise<PdfJs> {
  // The build for browsers a few years old: the Mac app uses the system's own.
  const pdfjs = (await import("pdfjs-dist/legacy/build/pdf.mjs")) as PdfJs;
  pdfjs.GlobalWorkerOptions.workerSrc = `/pdfjs/${pdfjs.version}/pdf.worker.min.js`;
  return pdfjs;
}

function openOptions(version: string, data: ArrayBuffer) {
  const base = new URL(`/pdfjs/${version}/`, window.location.href).href;
  return {
    data,
    cMapUrl: `${base}cmaps/`,
    cMapPacked: true,
    standardFontDataUrl: `${base}standard_fonts/`,
    wasmUrl: `${base}decoders/`,
    // The CSP allows no WebAssembly; the plain decoders do the same, slower.
    useWasm: false,
    // One worker is enough, and it is the one that destroy() ends.
    disableWorkerRendering: true,
    enableXfa: false,
    maxImageSize: MAX_IMAGE_PIXELS,
    // Errors only: its warnings are about files we did not write.
    verbosity: 0,
  };
}

export default PdfPages;
