import { faceLetters } from "../../lib/person-mail";
import { SenderFace } from "../ui/sender-face";

/**
 * A person's face: the photo they share, else their initials on the frame's
 * blue. Decorative, like MonogramAvatar: the name is always written beside it.
 * `emailId` is the mail the face stands beside; without one (someone the user
 * only wrote to) there is no proven sender, so no photo.
 */
export function Face({
  name,
  size = "md",
  emailId,
}: {
  name: string;
  size?: "sm" | "row" | "md" | "lg";
  emailId?: string;
}) {
  return (
    <span aria-hidden="true" className={`ph-face ph-face-${size}`}>
      <SenderFace emailId={emailId}>{faceLetters(name, size === "lg")}</SenderFace>
    </span>
  );
}
