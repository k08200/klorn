"use client";

/**
 * An assistant reply, rendered as a document: headings, lists, quotes,
 * tables, code. The text is parsed by lib/chat-markdown.ts into a tree and
 * drawn with React elements only — no HTML string from the model ever reaches
 * the page. Code blocks and quotes (where the assistant puts an email draft)
 * carry a Copy button.
 */

import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { type Block, blocksText, type Inline, parseMarkdown } from "../lib/chat-markdown";
import { useT } from "../lib/i18n";
import { openExternal } from "../lib/linkify";
import Button from "./ui/button";

const COPIED_MS = 2_000;

export function CopyButton({ text, className = "" }: { text: string; className?: string }) {
  const { t } = useT();
  const [copied, setCopied] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setCopied(false), COPIED_MS);
    } catch {
      // No clipboard (an insecure origin, a denied permission): the text is
      // still selectable on screen.
    }
  };

  return (
    <Button variant="ghost" size="sm" onClick={copy} className={`shrink-0 ${className}`}>
      <span aria-hidden={copied || undefined}>{copied ? t("chat.copied") : t("chat.copy")}</span>
      <span role="status" className="sr-only">
        {copied ? t("chat.copied") : ""}
      </span>
    </Button>
  );
}

/**
 * Draws a `[S1]` citation. Only the Assistant panel provides one (it knows the
 * message's sources); everywhere else the token shows as written.
 */
export const CitationContext = createContext<((ref: string, key: number) => ReactNode) | null>(
  null,
);

function InlineNodes({ nodes }: { nodes: Inline[] }): ReactNode {
  const renderCitation = useContext(CitationContext);
  return nodes.map((node, i) => {
    switch (node.t) {
      case "text":
        return node.v;
      case "cite":
        return renderCitation ? renderCitation(node.ref, i) : `[${node.ref}]`;
      case "br":
        return <br key={i} />;
      case "code":
        return (
          <code
            key={i}
            className="rounded-chip bg-surface-hover px-1 py-0.5 font-mono text-[0.9em] text-ink-strong"
          >
            {node.v}
          </code>
        );
      case "strong":
        return (
          <strong key={i} className="font-semibold text-ink">
            <InlineNodes nodes={node.c} />
          </strong>
        );
      case "em":
        return (
          <em key={i} className="italic">
            <InlineNodes nodes={node.c} />
          </em>
        );
      case "del":
        return (
          <del key={i} className="text-ink-mid">
            <InlineNodes nodes={node.c} />
          </del>
        );
      default: {
        // A link. An unsafe target keeps its words and loses the link.
        if (!node.href) return <InlineNodes key={i} nodes={node.c} />;
        const href = node.href;
        return (
          <a
            key={i}
            href={href}
            target="_blank"
            rel="noopener noreferrer nofollow"
            onClick={(event) => openExternal(href, event)}
            className="break-words text-accent-deep underline underline-offset-2 hover:opacity-80"
          >
            <InlineNodes nodes={node.c} />
          </a>
        );
      }
    }
  });
}

const HEADING_CLASS: Record<number, string> = {
  1: "text-role-title font-semibold text-ink",
  2: "text-role-head font-semibold text-ink",
  3: "text-role-body font-semibold text-ink",
};

function Heading({ level, children }: { level: number; children: ReactNode }) {
  // The page owns h1 and the thread h2: a reply's "#" starts at h3.
  const tag = Math.min(6, level + 2);
  const className = `${HEADING_CLASS[level] ?? HEADING_CLASS[3]} [word-break:keep-all] mt-1`;
  if (tag === 3) return <h3 className={className}>{children}</h3>;
  if (tag === 4) return <h4 className={className}>{children}</h4>;
  if (tag === 5) return <h5 className={className}>{children}</h5>;
  return <h6 className={className}>{children}</h6>;
}

const ALIGN_CLASS = { left: "text-left", center: "text-center", right: "text-right" } as const;

function Blocks({ blocks, tight = false }: { blocks: Block[]; tight?: boolean }): ReactNode {
  const { t } = useT();
  return blocks.map((block, i) => {
    switch (block.t) {
      case "heading":
        return (
          <Heading key={i} level={block.level}>
            <InlineNodes nodes={block.c} />
          </Heading>
        );
      case "para":
        return tight ? (
          <span key={i} className="block">
            <InlineNodes nodes={block.c} />
          </span>
        ) : (
          <p key={i}>
            <InlineNodes nodes={block.c} />
          </p>
        );
      case "hr":
        return <hr key={i} className="border-line-soft" />;
      case "code":
        return (
          <div
            key={i}
            className="overflow-hidden rounded-control border border-line bg-surface-raised"
          >
            <div className="flex items-center justify-between gap-2 border-b border-line-soft pl-3">
              <span className="truncate font-mono text-role-caption text-ink-muted">
                {block.lang ?? ""}
              </span>
              <CopyButton text={block.text} />
            </div>
            <pre
              // Scrollable: reachable and scrollable from the keyboard (WCAG 2.1.1).
              // biome-ignore lint/a11y/noNoninteractiveTabindex: a scrollable region
              tabIndex={0}
              className="focus-ring overflow-x-auto px-3 py-2.5 font-mono text-role-mono text-ink-strong"
            >
              <code>{block.text}</code>
            </pre>
          </div>
        );
      case "quote":
        return (
          <div key={i} className="flex items-start gap-1">
            <blockquote className="min-w-0 flex-1 space-y-2 border-l-2 border-line-strong pl-3 text-ink-soft">
              <Blocks blocks={block.c} />
            </blockquote>
            <CopyButton text={blocksText(block.c)} />
          </div>
        );
      case "list": {
        const items = block.items.map((item, n) => (
          <li
            key={n}
            className={item.checked === null ? "pl-0.5" : "flex list-none items-start gap-2 -ml-5"}
          >
            {item.checked !== null && (
              <span
                role="img"
                aria-label={t(item.checked ? "chat.md.taskDone" : "chat.md.taskOpen")}
                className="mt-[3px] inline-flex size-4 shrink-0 items-center justify-center rounded-chip border border-line-strong text-role-caption leading-none text-ink"
              >
                {item.checked ? "✓" : ""}
              </span>
            )}
            <div className="min-w-0 flex-1 space-y-1.5">
              <Blocks blocks={item.c} tight={item.c.length === 1} />
            </div>
          </li>
        ));
        return block.ordered ? (
          <ol
            key={i}
            start={block.start ?? undefined}
            className="list-decimal space-y-1 pl-5 marker:text-ink-muted"
          >
            {items}
          </ol>
        ) : (
          <ul key={i} className="list-disc space-y-1 pl-5 marker:text-ink-muted">
            {items}
          </ul>
        );
      }
      default:
        // A table, scrollable sideways inside its own frame.
        return (
          <section
            key={i}
            // biome-ignore lint/a11y/noNoninteractiveTabindex: a scrollable region
            tabIndex={0}
            aria-label={t("chat.md.table")}
            className="focus-ring max-w-full overflow-x-auto rounded-control border border-line"
          >
            <table className="min-w-full border-collapse text-role-meta">
              <thead className="bg-surface-raised">
                <tr>
                  {block.head.map((cell, c) => (
                    <th
                      key={c}
                      scope="col"
                      className={`px-3 py-2 font-semibold text-ink ${ALIGN_CLASS[block.align[c] ?? "left"]}`}
                    >
                      <InlineNodes nodes={cell} />
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {block.rows.map((row, r) => (
                  <tr key={r} className="border-t border-line-soft">
                    {row.map((cell, c) => (
                      <td
                        key={c}
                        className={`px-3 py-2 align-top text-ink-strong ${ALIGN_CLASS[block.align[c] ?? "left"]}`}
                      >
                        <InlineNodes nodes={cell} />
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        );
    }
  });
}

export function ChatMarkdown({ content, className = "" }: { content: string; className?: string }) {
  const blocks = useMemo(() => parseMarkdown(content), [content]);
  return (
    <div className={`min-w-0 space-y-3 break-words leading-relaxed ${className}`}>
      <Blocks blocks={blocks} />
    </div>
  );
}
