/** Decides once per run whether the first run shows (model.ts), and remembers how it ended. */
import { useCallback, useEffect, useRef, useState } from "react";
import { useMe } from "../../api/queries";
import { FIRST_RUN, MOCK_API } from "../../config";
import { kv } from "../../platform/kv";
import { type FirstRunMark, type FirstRunStep, markOf, startsFirstRun, stepOf } from "./model";

const keyOf = (userId: string) => `klorn.firstRun.${userId}`;

/** Mock / dev builds: `?firstrun=1` turns it on for this page load (screenshots, tests). */
const FORCED =
  (MOCK_API || import.meta.env.DEV) &&
  typeof window !== "undefined" &&
  new URLSearchParams(window.location.search).get("firstrun") === "1";

/** A slow answer must not hold the app back. */
const DECIDE_WITHIN_MS = 6000;

const ON = FIRST_RUN || FORCED;

export interface FirstRunState {
  /** The answer is not known yet; other first-launch questions wait for it. */
  deciding: boolean;
  step: FirstRunStep | null;
  /** Finished or put off: it does not come back. */
  finish: () => void;
  /** Another screen was asked for: closed for now, there again at the next launch. */
  leave: () => void;
}

export function useFirstRun(): FirstRunState {
  const me = useMe(ON);
  const userId = me.data?.id;
  const hasMail = me.data?.hasAnyMailSource;
  const needsReconnect = me.data?.googleNeedsReconnect;
  const openedAt = useRef(Date.now());
  const { refetch } = me;
  const [shown, setShown] = useState<boolean | null>(ON ? null : false);
  const [mark, setMark] = useState<FirstRunMark | undefined>(undefined);

  useEffect(() => {
    if (!ON || !userId) return;
    let alive = true;
    void kv.getItem(keyOf(userId)).then((stored) => {
      if (alive) setMark(markOf(stored));
    });
    return () => {
      alive = false;
    };
  }, [userId]);

  // The cache would answer for five minutes without asking the server.
  useEffect(() => {
    if (ON) void refetch({ cancelRefetch: false });
  }, [refetch]);

  // A cached answer may be from before an account was connected elsewhere, so
  // only a fresh one counts. Offline or failed: not this time, rather than
  // popping up later in the middle of something.
  const failed = me.isError || me.fetchStatus === "paused";
  const fresh = me.isSuccess && me.fetchStatus === "idle" && me.dataUpdatedAt >= openedAt.current;
  useEffect(() => {
    if (shown !== null) return;
    if (mark === "done" || failed) {
      setShown(false);
      return;
    }
    if (!fresh || !userId || mark === undefined) return;
    const start = startsFirstRun(mark, hasMail, needsReconnect);
    if (start && mark === null) void kv.setItem(keyOf(userId), "started");
    setShown(start);
  }, [shown, mark, failed, fresh, userId, hasMail, needsReconnect]);

  useEffect(() => {
    if (!ON) return;
    const timer = setTimeout(() => setShown((s) => s ?? false), DECIDE_WITHIN_MS);
    return () => clearTimeout(timer);
  }, []);

  const finish = useCallback(() => {
    setShown(false);
    if (userId) void kv.setItem(keyOf(userId), "done");
  }, [userId]);

  const leave = useCallback(() => setShown(false), []);

  return { deciding: shown === null, step: shown ? stepOf(hasMail) : null, finish, leave };
}
