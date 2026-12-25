/**
 * Which edge a Menu's popover lines up with when the side it was asked for has
 * no room (ui/menu.tsx). Pure, so the rule is tested without a browser.
 */

export type MenuEdge = "left" | "right";

interface Span {
  left: number;
  right: number;
}

/**
 * Null while the popover fits where it is, or when the other edge would hide
 * more of it. `trigger` is the button's span, `room` what is visible.
 */
export function menuEdgeFix(popover: Span, trigger: Span, room: Span): MenuEdge | null {
  const width = popover.right - popover.left;
  const hidden = (span: Span) =>
    Math.max(0, room.left - span.left) + Math.max(0, span.right - room.right);
  const now = hidden(popover);
  if (now === 0) return null;
  const left = hidden({ left: trigger.left, right: trigger.left + width });
  const right = hidden({ left: trigger.right - width, right: trigger.right });
  if (Math.min(left, right) >= now) return null;
  return left <= right ? "left" : "right";
}
