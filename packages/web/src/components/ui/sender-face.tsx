"use client";

import { type ReactNode, useState } from "react";
import { useSenderPhoto } from "../../lib/use-sender-photo";

/**
 * What fills an avatar's circle: the photo of this mail's sender when they
 * share one with this user, else `children` (the initials). The server gives a
 * photo only for a proven sender without a caution. Decorative like the
 * initials: the name is always written beside it.
 */
export function SenderFace({
  emailId,
  children,
}: {
  emailId?: string | null;
  children: ReactNode;
}) {
  const photo = useSenderPhoto(emailId);
  // A picture this browser cannot draw: the initials, not a broken image.
  const [broken, setBroken] = useState<string | null>(null);
  if (!photo || photo === broken) return children;
  return (
    // biome-ignore lint/performance/noImgElement: a data URL has nothing for next/image to optimize
    <img
      src={photo}
      alt=""
      data-testid="sender-photo"
      draggable={false}
      onError={() => setBroken(photo)}
      className="size-full rounded-full object-cover"
    />
  );
}
