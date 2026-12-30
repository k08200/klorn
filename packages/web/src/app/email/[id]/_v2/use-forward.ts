"use client";

import { useCallback, useEffect, useState } from "react";
import {
  subscribeForwardReopen,
  takeForwardReopen,
} from "../../../../components/mail/forward-draft-store";
import type { EmailDetail } from "../types";

interface Forward {
  /** Opens the sheet; null when the server does not offer Forward for this mail. */
  open: (() => void) | null;
  isOpen: boolean;
  close: () => void;
}

/** The Forward sheet of the mail on screen: closed for the next mail, open again after an undo. */
export function useForward(email: Pick<EmailDetail, "id" | "canForward"> | null): Forward {
  const id = email?.canForward === true ? email.id : null;
  const [openFor, setOpenFor] = useState<string | null>(null);
  const open = useCallback(() => setOpenFor(id), [id]);
  const close = useCallback(() => setOpenFor(null), []);
  useEffect(() => {
    if (!id) return;
    const reopen = () => {
      if (takeForwardReopen(id)) setOpenFor(id);
    };
    reopen();
    return subscribeForwardReopen(reopen);
  }, [id]);
  return { open: id ? open : null, isOpen: id !== null && openFor === id, close };
}
