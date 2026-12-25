import { type ReactNode, useLayoutEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { raiseCover } from "../platform/covers";
import "../ui/states.css";
import "./app-lock.css";

const LEVEL = { lock: 1, update: 2 } as const;

/** A full-screen dialog over the whole app, open sheets included (platform/covers.ts). */
export function Cover({
  kind,
  titleId,
  children,
}: {
  kind: keyof typeof LEVEL;
  titleId: string;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => (ref.current ? raiseCover(ref.current, LEVEL[kind]) : undefined), [kind]);
  return createPortal(
    <div
      ref={ref}
      className={`app-lock app-lock--${kind}`}
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
    >
      {children}
    </div>,
    document.body,
  );
}
