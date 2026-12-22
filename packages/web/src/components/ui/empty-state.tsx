/**
 * EmptyState (productization plan §2, P2) — what a surface shows when there
 * is nothing in it yet. Icon slot, a `text-role-title` heading, one line of body,
 * and at most one primary action. Write the copy for day one: say what will
 * appear here and, when there is one, the single next step ("Connect an
 * account"), not that something is missing.
 *
 * Anchored, not centred (design detail pass W9): it starts 96px below the top
 * of its region, the same anchor as the loading and error states, so a
 * surface does not jump between them.
 */

import type { ReactNode } from "react";
import Button from "./button";

interface EmptyStateAction {
  label: string;
  onClick: () => void;
}

interface EmptyStateProps {
  /** Decorative glyph; hidden from assistive tech. */
  icon?: ReactNode;
  title: string;
  /** One line of body copy. */
  description: string;
  /** The single primary action, rendered as the primary Button. */
  primaryAction?: EmptyStateAction;
  /** Custom action node (e.g. a link) when a Button does not fit. */
  action?: ReactNode;
  /** Heading level for the title; defaults to h3 (the pre-P2 markup). */
  headingLevel?: "h2" | "h3";
  className?: string;
}

export default function EmptyState({
  icon,
  title,
  description,
  primaryAction,
  action,
  headingLevel = "h3",
  className = "",
}: EmptyStateProps) {
  const Heading = headingLevel;
  return (
    <div
      className={`flex flex-col items-center justify-start px-4 pb-12 pt-24 text-center ${className}`}
    >
      {icon && (
        <div
          aria-hidden="true"
          className="panel-elevated mb-4 flex size-12 items-center justify-center rounded-card border border-hairline bg-surface-panel text-accent-deep"
        >
          {icon}
        </div>
      )}
      <Heading className="text-role-title tracking-tight text-ink [word-break:keep-all]">
        {title}
      </Heading>
      <p className="mt-1 max-w-sm text-role-body text-ink-2 [word-break:keep-all]">{description}</p>
      {(primaryAction || action) && (
        <div className="mt-6 flex flex-col items-center gap-2">
          {primaryAction && (
            <Button variant="primary" onClick={primaryAction.onClick}>
              {primaryAction.label}
            </Button>
          )}
          {action}
        </div>
      )}
    </div>
  );
}

export { EmptyState };
