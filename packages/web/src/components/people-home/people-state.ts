"use client";

import { createContext, useContext } from "react";
import type {
  Clock,
  DeadlineSource,
  HeldMail,
  HomePerson,
  TimeWords,
  Writing,
} from "../../lib/people-home";
import type { People } from "./use-people";

/*
 * Types and the context only: pages that also run without PEOPLE_HOME read it
 * from here, so none of the people code is downloaded with them.
 */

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
  /** Nobody is picked any more: Home shows what it shows by itself. */
  close: () => void;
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
  /**
   * The reply leaves in `leavesInMs` (0: it has left). As markAnswered; a request
   * that is still open after it, like a quote that was only promised, comes back.
   */
  markSent: (emailId: string, personKey: string, leavesInMs: number) => void;
  /**
   * `text` certainly went out: if the request is still open, its next answer
   * starts empty. Until then the words stay, for a send that fails late.
   */
  dropSentWords: (emailId: string, text: string) => void;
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
  /** The words for a mail's deadline; null when none is known. */
  deadlineOf: (email: DeadlineSource, locale: string) => TimeWords | null;
  /** True once after an action that asked for focus. */
  takeFocus: () => boolean;
}

export const PeopleContext = createContext<PeopleState | null>(null);

export function usePeopleHome(): PeopleState | null {
  return useContext(PeopleContext);
}
