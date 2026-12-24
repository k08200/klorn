"use client";

import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { type Clock, type HomePerson, nextWaiting, selectedPerson } from "../../lib/people-home";
import { useDisplayTimeZone } from "../../lib/use-time-zone";
import { type People, usePeople } from "./use-people";

/**
 * Who is selected, shared by the strip (every page) and Home's sheet. Kept in
 * memory only: a person's key is an address, so it never goes into the URL.
 */
export interface PeopleState extends People {
  clock: Clock;
  selected: HomePerson | null;
  select: (key: string) => void;
  /** The mail was answered here: it leaves the strip and the next person opens. */
  markAnswered: (emailId: string, personKey: string) => void;
  /** The send was taken back: the mail returns, selected again. */
  restoreAnswered: (emailId: string, personKey: string) => void;
  /** Mails answered (or reminded about) here since the page loaded. */
  answered: ReadonlySet<string>;
  /** A reminder left for a mail the user sent; its person stays open. */
  markReminded: (gmailId: string) => void;
  /**
   * Words the user wrote and has not sent, by mail: opening another person or
   * taking a send back must not lose them. In memory only.
   */
  drafts: Map<string, string>;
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

export function PeopleProvider({ children }: { children: ReactNode }) {
  const clock = useClock();
  const [picked, setPicked] = useState<string | null>(null);
  const [answered, setAnswered] = useState<ReadonlySet<string>>(new Set());
  const drafts = useRef(new Map<string, string>()).current;
  const people = usePeople(clock, answered);
  const { waiting, awaited } = people;

  const markAnswered = useCallback(
    (emailId: string, personKey: string) => {
      const person = waiting.find((p) => p.key === personKey);
      // More mail from the same person keeps them open.
      const more = person?.mails.some((mail) => mail.emailId !== emailId) === true;
      setAnswered((prev) => new Set([...prev, emailId]));
      setPicked(more ? personKey : (nextWaiting(waiting, personKey)?.key ?? null));
    },
    [waiting],
  );
  const restoreAnswered = useCallback((emailId: string, personKey: string) => {
    setAnswered((prev) => new Set([...prev].filter((id) => id !== emailId)));
    setPicked(personKey);
  }, []);
  const markReminded = useCallback(
    (gmailId: string) => setAnswered((prev) => new Set([...prev, gmailId])),
    [],
  );

  const value = useMemo<PeopleState>(
    () => ({
      ...people,
      clock,
      selected: selectedPerson([...waiting, ...awaited], picked),
      select: setPicked,
      markAnswered,
      restoreAnswered,
      answered,
      markReminded,
      drafts,
    }),
    [
      people,
      waiting,
      awaited,
      clock,
      picked,
      markAnswered,
      restoreAnswered,
      answered,
      markReminded,
      drafts,
    ],
  );
  return <PeopleContext.Provider value={value}>{children}</PeopleContext.Provider>;
}
