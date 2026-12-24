"use client";

import {
  createContext,
  type ReactNode,
  type RefObject,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  type Clock,
  type HeldMail,
  type HomePerson,
  nextWaiting,
  selectedPerson,
  type Writing,
  withHeld,
} from "../../lib/people-home";
import { useDisplayTimeZone } from "../../lib/use-time-zone";
import { type People, usePeople } from "./use-people";

/**
 * Who is selected, shared by the strip (every page) and Home's sheet. Kept in
 * memory only: a person's key is an address, so it never goes into the URL.
 *
 * The open mail changes only when the user acts: new mail may reorder the
 * strip, never the sheet somebody is reading or writing on.
 */
export interface PeopleState extends People {
  clock: Clock;
  selected: HomePerson | null;
  /** The open mail of the selected waiting person. */
  openId: string | null;
  /** `focus`: the control that was used goes away, so focus moves to the new heading. */
  select: (key: string, options?: { focus?: boolean }) => void;
  openMail: (key: string, emailId: string) => void;
  /**
   * The user opened this mail or asked for its answers. Preparing answers is a
   * model call, so the mail Home opens by itself waits for a click.
   */
  wantsAnswers: boolean;
  askAnswers: () => void;
  /** Keep this mail open while the user writes (null: they stopped). */
  hold: (held: HeldMail | null) => void;
  /**
   * The mail was answered or put off (`until`) here: it leaves the strip, and
   * the next person opens if the user is still on it.
   */
  markAnswered: (emailId: string, personKey: string, until?: Date) => void;
  /** The send was taken back: the mail returns, selected again. */
  restoreAnswered: (emailId: string, personKey: string) => void;
  /** Mails answered, put off or reminded about here. */
  hidden: ReadonlySet<string>;
  /** A reminder left for a mail the user sent; its person stays open. */
  markReminded: (gmailId: string) => void;
  /**
   * Words the user wrote and has not sent, by mail and answer: opening another
   * person or taking a send back must not lose them. In memory only.
   */
  drafts: Map<string, string>;
  /** The answer that was open, by mail: coming back opens it again. */
  openDrafts: Map<string, Writing>;
  /** Mails with a send on its way. */
  sending: ReadonlySet<string>;
  /** False when this mail already has a send on its way. */
  beginSend: (id: string) => boolean;
  endSend: (id: string) => void;
  /** True once after an action that asked for focus. */
  takeFocus: () => boolean;
}

const PeopleContext = createContext<PeopleState | null>(null);

export function usePeopleHome(): PeopleState | null {
  return useContext(PeopleContext);
}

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
}

export function PeopleProvider({ active, children }: { active: boolean; children: ReactNode }) {
  const clock = useClock();
  const [picked, setPicked] = useState<Picked | null>(null);
  const [held, setHeld] = useState<HeldMail | null>(null);
  // Hidden until this time (ms); a mail put off comes back with its reminder.
  const [hiddenUntil, setHiddenUntil] = useState<ReadonlyMap<string, number>>(new Map());
  const hidden = useMemo(
    () =>
      new Set([...hiddenUntil].flatMap(([id, until]) => (until > clock.now.getTime() ? [id] : []))),
    [hiddenUntil, clock],
  );
  const drafts = useRef(new Map<string, string>()).current;
  const openDrafts = useRef(new Map<string, Writing>()).current;
  const inFlight = useRef(new Set<string>()).current;
  const [sending, setSending] = useState<ReadonlySet<string>>(new Set());
  const focusAsked = useRef(false);

  const people = usePeople(clock, hidden, active);
  const { waiting, awaited, settled } = people;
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
    picked?.byUser === true &&
    (picked.mailId === null || picked.mailId === openId);

  // What is on screen stays on screen: later mail must not take its place.
  const selectedKey = selected?.key ?? null;
  useEffect(() => {
    if (!settled || !selectedKey) return;
    setPicked((now) =>
      now?.key === selectedKey && now.mailId === openId
        ? now
        : {
            key: selectedKey,
            mailId: openId,
            byUser: now?.key === selectedKey && now.mailId === null && now.byUser,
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
    () => setPicked((now) => (now ? { ...now, byUser: true } : now)),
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
  const restoreAnswered = useCallback((emailId: string, personKey: string) => {
    setHiddenUntil((prev) => new Map([...prev].filter(([id]) => id !== emailId)));
    setPicked({ key: personKey, mailId: emailId, byUser: true });
  }, []);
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
      restoreAnswered,
      hidden,
      markReminded,
      drafts,
      openDrafts,
      sending,
      beginSend,
      endSend,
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
      restoreAnswered,
      hidden,
      markReminded,
      drafts,
      openDrafts,
      sending,
      beginSend,
      endSend,
      takeFocus,
    ],
  );
  return <PeopleContext.Provider value={value}>{children}</PeopleContext.Provider>;
}
