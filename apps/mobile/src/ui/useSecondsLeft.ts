import { useEffect, useState } from "react";

/** Whole seconds until `until`, at least 1 while it runs; 0 for null. */
export function useSecondsLeft(until: number | null): number {
  const read = () => (until === null ? 0 : Math.max(1, Math.ceil((until - Date.now()) / 1000)));
  const [, tick] = useState(0);
  useEffect(() => {
    if (until === null) return;
    const timer = setInterval(() => tick((n) => n + 1), 250);
    return () => clearInterval(timer);
  }, [until]);
  return read();
}
