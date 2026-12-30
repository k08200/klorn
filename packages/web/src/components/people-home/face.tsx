import { faceLetters } from "../../lib/person-mail";

/**
 * A person's face: their initials on the frame's blue. Decorative, like
 * MonogramAvatar: the name is always written beside it. No photo source is
 * connected yet, so nothing here pretends to be one.
 */
export function Face({ name, size = "md" }: { name: string; size?: "sm" | "row" | "md" | "lg" }) {
  return (
    <span aria-hidden="true" className={`ph-face ph-face-${size}`}>
      {faceLetters(name, size === "lg")}
    </span>
  );
}
