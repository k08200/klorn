"use client";

import {
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useInvalidateNeedsYou } from "../../app/today/use-needs-you";
import { useAuth } from "../../lib/auth";
import {
  type Clock,
  type DeadlineSource,
  deadlineWords,
  type HeldMail,
  nextWaiting,
  selectedPerson,
  type Writing,
  withHeld,
} from "../../lib/people-home";
import { alsoUnsent } from "../../lib/unsent-words";
import { useDisplayTimeZone } from "../../lib/use-time-zone";
import { PeopleContext, type PeopleState, usePeopleHome } from "./people-state";
import { usePeople } from "./use-people";

export { type PeopleState, usePeopleHome } from "./people-state";

const CLOCK_TICK_MS = 60_000;

function useClock(): Clock {
  const timeZone = useDisplayTimeZone();
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), CLOCK_TICK_MS);
    return () => window.clearInterval(timer);
  }, []);
  return useMemo(() => ({ now, timeZone }), [now, timeZone]);
}

/** Focus the sheet's heading when the user's own action opened it and left focus nowhere. */
export function useOpenedFocus(ref: RefObject<HTMLElement | null>): void {
  const takeFocus = usePeopleHome()?.takeFocus;
  useEffect(() => {
    const lost = !document.activeElement || document.activeElement === document.body;
    if (takeFocus?.() && lost) ref.current?.focus();
  }, [takeFocus, ref]);
}

interface Picked {
  key: string;
  mailId: string | null;
  /** The user opened it; false when Home opened it by itself (first, or after a send). */
  byUser: boolean;
  /** They pressed for the answers: on Free only that uses one of the week's. */
  asked?: boolean;
}

export function PeopleProvider({ active, children }: { active: boolean; children: ReactNode }) {
  const clock = useClock();
  const { user } = useAuth();
  const [picked, setPicked] = useState<Picked | null>(null);
  const [held, setHeld] = useState<HeldMail | null>(null);
  // Hidden until this time (ms); a mail put off comes back with its reminder.
  const [hiddenUntil, setHiddenUntil] = useState<ReadonlyMap<string, number>>(new Map());
  const hidden = useMemo(
    () =>
      new Set([...hiddenUntil].flatMap(([id, until]) => (until > clock.now.getTime() ? [id] : []))),
    [hiddenUntil, clock],
  );
  const [left, setLeft] = useState<ReadonlyMap<string, number>>(new Map());
  const leaving = useRef(new Map<string, number>()).current;
  const refresh = useInvalidateNeedsYou();
  useEffect(() => () => leaving.forEach((timer) => void window.clearTimeout(timer)), [leaving]);
  const drafts = useRef(new Map<string, string>()).current;
  useEffect(() => alsoUnsent(() => [...drafts.values()].some((text) => text.trim())), [drafts]);
  const openDrafts = useRef(new Map<string, Writing>()).current;
  const inFlight = useRef(new Set<string>()).current;
  const [sending, setSending] = useState<ReadonlySet<string>>(new Set());
  const focusAsked = useRef(false);

  const people = usePeople(clock, hidden, left, active);
  const { waiting, awaited, settled, deadlines } = people;
  const selected = useMemo(() => {
    const everyone = [...waiting, ...awaited];
    if (held && picked?.key === held.person.key) {
      return withHeld(everyone.find((person) => person.key === picked.key) ?? null, held);
    }
    return selectedPerson(everyone, picked?.key ?? null);
  }, [waiting, awaited, picked, held]);
  const mails = selected?.side === "me" ? selected.mails : [];
  const pickedMail = selected?.key === picked?.key ? picked?.mailId : null;
  const openId =
    mails.find((mail) => mail.emailId === pickedMail)?.emailId ?? mails[0]?.emailId ?? null;

  // Only for the very mail they opened: another one may have taken its place.
  const wantsAnswers =
    selected?.key === picked?.key &&
    (user?.newFree === true ? picked?.asked : picked?.byUser) === true &&
    (!picked?.mailId || picked.mailId === openId);

  const drawnPick = useRef(picked);
  useEffect(() => {
    drawnPick.current = picked;
  }, [picked]);

  // What is on screen stays on screen: later mail must not take its place.
  const selectedKey = selected?.key ?? null;
  useEffect(() => {
    if (!settled || !selectedKey) return;
    const drawn = drawnPick.current;
    setPicked((now) =>
      // Someone was opened since this was drawn (a reminder's address): theirs counts.
      now !== drawn || (now?.key === selectedKey && now.mailId === openId)
        ? now
        : {
            key: selectedKey,
            mailId: openId,
            byUser: now?.key === selectedKey && now.mailId === null && now.byUser,
            asked: now?.key === selectedKey && now.mailId === null && now.asked,
          },
    );
  }, [settled, selectedKey, openId]);

  // A send finishes long after its click: read what is open then, not at the click.
  const latest = useRef({ waiting, selectedKey, openId });
  useEffect(() => {
    latest.current = { waiting, selectedKey, openId };
  }, [waiting, selectedKey, openId]);

  const select = useCallback((key: string, options?: { focus?: boolean }) => {
    focusAsked.current = options?.focus === true;
    setPicked({ key, mailId: null, byUser: true });
  }, []);
  const askAnswers = useCallback(
    () => setPicked((now) => (now ? { ...now, byUser: true, asked: true } : now)),
    [],
  );
  const openMail = useCallback(
    (key: string, emailId: string) => setPicked({ key, mailId: emailId, byUser: true }),
    [],
  );
  const hold = useCallback((next: HeldMail | null) => {
    setHeld(next);
    if (next) {
      setPicked({
        key: next.person.key,
        mailId: next.person.side === "me" ? next.id : null,
        byUser: true,
      });
    }
  }, []);
  const hide = useCallback(
    (id: string, until: number) => setHiddenUntil((prev) => new Map([...prev, [id, until]])),
    [],
  );
  const markAnswered = useCallback(
    (emailId: string, personKey: string, until?: Date) => {
      const now = latest.current;
      hide(emailId, until?.getTime() ?? Number.POSITIVE_INFINITY);
      setLeft((prev) => new Map([...prev].filter(([id]) => id !== emailId)));
      setHeld((prev) => (prev?.id === emailId ? null : prev));
      if (now.selectedKey !== personKey || now.openId !== emailId) return;
      const person = now.waiting.find((p) => p.key === personKey);
      // More mail from the same person keeps them open.
      const more = person?.mails.some((mail) => mail.emailId !== emailId) === true;
      const next = more ? personKey : nextWaiting(now.waiting, personKey)?.key;
      focusAsked.current = true;
      setPicked(next ? { key: next, mailId: null, byUser: false } : null);
    },
    [hide],
  );
  const markSent = useCallback(
    (emailId: string, personKey: string, leavesInMs: number) => {
      markAnswered(emailId, personKey);
      window.clearTimeout(leaving.get(emailId));
      const gone = () => {
        leaving.delete(emailId);
        // Read here: the updater may run only once the page draws, after the list came.
        const at = Date.now();
        setLeft((prev) => new Map([...prev, [emailId, at]]));
        void refresh();
      };
      leaving.set(emailId, window.setTimeout(gone, leavesInMs));
    },
    [markAnswered, leaving, refresh],
  );
  const dropSentWords = useCallback(
    (emailId: string, text: string) => {
      for (const [slot, words] of [...drafts]) {
        // Words written since then are the next answer's.
        if (!slot.startsWith(`${emailId}:`) || words !== text) continue;
        drafts.delete(slot);
        openDrafts.delete(emailId);
      }
    },
    [drafts, openDrafts],
  );
  const restoreAnswered = useCallback(
    (emailId: string, personKey: string) => {
      window.clearTimeout(leaving.get(emailId));
      leaving.delete(emailId);
      setHiddenUntil((prev) => new Map([...prev].filter(([id]) => id !== emailId)));
      setPicked({ key: personKey, mailId: emailId, byUser: true });
    },
    [leaving],
  );
  const markReminded = useCallback(
    (gmailId: string) => hide(gmailId, Number.POSITIVE_INFINITY),
    [hide],
  );
  const beginSend = useCallback(
    (id: string) => {
      if (inFlight.has(id)) return false;
      inFlight.add(id);
      setSending(new Set(inFlight));
      return true;
    },
    [inFlight],
  );
  const endSend = useCallback(
    (id: string) => {
      inFlight.delete(id);
      setSending(new Set(inFlight));
    },
    [inFlight],
  );
  const deadlineOf = useCallback(
    (email: DeadlineSource, locale: string) =>
      deadlineWords(email, { waiting, deadlines }, locale, clock),
    [waiting, deadlines, clock],
  );
  const takeFocus = useCallback(() => {
    const asked = focusAsked.current;
    focusAsked.current = false;
    return asked;
  }, []);

  const value = useMemo<PeopleState>(
    () => ({
      ...people,
      clock,
      selected,
      openId,
      select,
      openMail,
      wantsAnswers,
      askAnswers,
      hold,
      markAnswered,
      markSent,
      dropSentWords,
      restoreAnswered,
      hidden,
      markReminded,
      drafts,
      openDrafts,
      sending,
      beginSend,
      endSend,
      deadlineOf,
      takeFocus,
    }),
    [
      people,
      clock,
      selected,
      openId,
      select,
      openMail,
      wantsAnswers,
      askAnswers,
      hold,
      markAnswered,
      markSent,
      dropSentWords,
      restoreAnswered,
      hidden,
      markReminded,
      drafts,
      openDrafts,
      sending,
      beginSend,
      endSend,
      deadlineOf,
      takeFocus,
    ],
  );
  return <PeopleContext.Provider value={value}>{children}</PeopleContext.Provider>;
}
