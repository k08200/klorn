"use client";

/**
 * Mail v2 reader (productization plan §1, P5b, MAIL_V2). Rendered by
 * /email/[id] only when the API reports `user.mailV2`; the legacy reader is
 * untouched. Layout only: the page still owns the mail, its actions and the
 * reused pieces (reply composer, thread, attachments, analysis), which arrive
 * here as slots. The body is the sender's HTML inside MailHtmlBody's sandboxed
 * iframe when the API sends renderHtml, else the plain-text renderer
 * (linkifyText) — no sender HTML is ever injected into this document.
 *
 * Order: a back bar that stays in reach, the header with everything that left
 * the list row, the actions, then the message first and Klorn's reading of it
 * beside (or, on a phone, below) it.
 *
 * On a phone (mobile redesign PR3, MB1, LOCKED 2026-11-14) the reader is full
 * screen: the shell drops its header, tab bar and floating assistant button
 * (app-shell.tsx), the top bar carries Back, the assistant and More, and
 * Reply · Later · Done sit on the bottom edge (reader-actions.tsx). There,
 * and on a half-folded screen, Reply opens the reply box in a sheet / the
 * bottom segment instead of inline (reply-composer.tsx, PR4).
 *
 * MAIL_V3 (`v3`, redesign 2026-12 mail.md §7.3 / §12 W3): the Brief sits on
 * top of the message — summary, why this lane. A held reply is announced by
 * the undo-send toast, so the sheet's own "Sent" toast stays quiet. Absent
 * while the flag is off.
 */

import type { LiveTier, MailState } from "@klorn/contract";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { type ReactNode, useEffect, useState } from "react";
import { ReaderDueLine } from "../../../../components/mail/due-chip";
import { dueLineFor } from "../../../../components/mail/due-chip-model";
import { MailBrief } from "../../../../components/mail/mail-brief";
import { useViewName } from "../../../../components/mail/use-view-name";
import MailHtmlBody from "../../../../components/mail-html-body";
import { MailNotes } from "../../../../components/mail-notes";
import { PreparedReply } from "../../../../components/mail-state/prepared-reply";
import { StateCard } from "../../../../components/mail-state/state-card";
import { SecondLook } from "../../../../components/second-look";
import { SmartActionsRow } from "../../../../components/smart-actions/smart-actions-row";
import { useToast } from "../../../../components/toast";
import Button from "../../../../components/ui/button";
import { ContextMenu } from "../../../../components/ui/context-menu";
import EmptyState from "../../../../components/ui/empty-state";
import { useLaneName } from "../../../../components/ui/lane-chip";
import { Skeleton, SkeletonGroup } from "../../../../components/ui/skeleton";
import { mailLink } from "../../../../lib/actions/ask-about";
import { mailMenuSections } from "../../../../lib/actions/mail-menu";
import { openAssistant } from "../../../../lib/assistant-ask";
import { useAuth } from "../../../../lib/auth";
import { useT } from "../../../../lib/i18n";
import { linkifyText } from "../../../../lib/linkify";
import { STATE_MOVED_KEY, STATE_NAME_KEY } from "../../../../lib/mail-state";
import { isFreeUser } from "../../../../lib/pro-moments";
import { useDisplayTimeZone } from "../../../../lib/use-time-zone";
import { pushWhy } from "../../../today/brief-model";
import { BackIcon, ChevronDownIcon, ChevronUpIcon } from "../../_v2/icons";
import { DONE_KEYS, type MailEntry } from "../../_v2/mail-cleanup-model";
import { REMINDER_KEYS, REMINDER_LABEL_KEYS, type ReminderKey } from "../../_v2/reminders";
import { UndoBar } from "../../_v2/undo-bar";
import type { StateMove } from "../../_v2/use-state-move";
import { UNDO_NOTICE_SECONDS, type useLaneMove } from "../../use-lane-move";
import type { EmailDetail, UndoNotice } from "../types";
import { REPLY_ENTRY_EVENT, takeReplyEntryRequest } from "../use-detail-triage";
import {
  type ReaderActionsProps,
  ReaderActionsRow,
  ReaderBottomBar,
  ReaderPhoneMore,
} from "./reader-actions";
import { type ReaderFacts, ReaderHeader } from "./reader-header";
import {
  composerEntryOnTop,
  DOCKED_READER_PADDING,
  ReplyComposer,
  type ReplyLayout,
  useComposerMode,
} from "./reply-composer";
import { SenderLabelMenu } from "./sender-label-menu";
import type { ReaderContext } from "./use-reader-context";
import { useSenderLabelCorrection } from "./use-sender-label";

export interface ReaderSlots {
  /** The reply box, laid out for the reader (inline) or the phone sheet / folded dock. */
  reply: (layout: ReplyLayout) => ReactNode;
  thread: ReactNode;
  attachments: ReactNode;
  candidate: ReactNode;
  analysis: ReactNode;
  /** Thread brief and sender context. */
  context: ReactNode;
}

export interface ReaderV2Props {
  /** The id in the URL; `email` may still be the previous mail while it loads. */
  emailId: string | undefined;
  email: EmailDetail | null;
  loading: boolean;
  error: string | null;
  /** A heading over it, when the sentence has one of its own. */
  errorTitle?: string;
  onDismissError: () => void;
  onRetry: () => void;
  reader: ReaderContext;
  facts: ReaderFacts;
  busy: string | null;
  reminderBusy: boolean;
  keyboardTriage: boolean;
  laneMove: ReturnType<typeof useLaneMove>;
  /** FOUR_STATES_ENABLED: the matter's state in place of the lane; null while it is off. */
  states?: { mover: StateMove; move: (state: MailState) => void } | null;
  undo: { notice: UndoNotice | null; onUndo: () => void; onDismiss: () => void };
  onOpen: (emailId: string) => void;
  onReply: () => void;
  /** Opens the reply to everyone; null when nobody else is on the mail or it is off. */
  onReplyAll: (() => void) | null;
  /** Opens Forward; null when this mail cannot be forwarded. */
  onForward: (() => void) | null;
  /** "Draft reply": Klorn's draft goes into the reply box. */
  onDraft: () => void;
  drafting: boolean;
  /** Bumped by each sent reply; the phone sheet / folded dock closes on it. */
  replySentCount: number;
  onArchive: () => void;
  onDelete: () => void;
  /** MAIL_CLEANUP (PR3): the mail's clean-up entries for More; absent while off. */
  mailEntries?: readonly MailEntry[];
  onMailEntry?: (entry: MailEntry) => void;
  onToggleRead: () => void;
  onToggleStar: () => void;
  onUnsubscribe: () => void;
  /** PR5 (`user.unsubscribeActions`): Unsubscribe in the header instead of More. */
  unsubscribeInHeader: boolean;
  onRemind: (key: ReminderKey) => void;
  slots: ReaderSlots;
  /** MAIL_V3: the Brief and the undo-send handoff; absent while the flag is off. */
  v3?: ReaderV3 | null;
}

export interface ReaderV3 {
  /** A suggested reply goes into the reply box (never sent from here). */
  onUseReply: (text: string) => void;
  /** B4: hand this mail to the Assistant panel; null = the panel cannot take it. */
  onAskAbout?: (() => void) | null;
  /** DUE_HORIZON (`user.dueHorizon`): the deadline line and its quote, when the mail has one. */
  due?: boolean;
}

interface TopBarProps extends ReaderV2Props {
  /** The phone's More; absent while the mail loads. */
  actions: ReaderActionsProps | null;
}

function TopBar({ reader, keyboardTriage, onOpen, actions, v3, states }: TopBarProps) {
  const { t } = useT();
  const viewName = useViewName();
  const { view, context } = reader;
  const hint = (label: string, key: string) => (keyboardTriage ? `${label} (${key})` : label);
  const newerId = context?.newerId ?? null;
  const olderId = context?.olderId ?? null;
  const router = useRouter();
  return (
    <nav
      aria-label={t("mailV2.reader.back")}
      data-float="nav"
      className="sticky top-0 z-20 -mx-4 flex items-center gap-1 bg-surface-canvas px-1 max-rail:pt-[env(safe-area-inset-top)] md:-mx-8 md:px-5"
    >
      <Link
        href="/email"
        onClick={(event) => {
          // Over the open composer's history entry, not past it (reply-composer.tsx).
          // A new tab or window (modifier or middle click) keeps the browser's default.
          const plain =
            event.button === 0 &&
            !event.metaKey &&
            !event.ctrlKey &&
            !event.shiftKey &&
            !event.altKey;
          if (!plain || !composerEntryOnTop()) return;
          event.preventDefault();
          router.replace("/email");
        }}
        title={hint(t("mailV2.reader.back"), "Esc")}
        data-float="back"
        className="focus-ring flex h-11 min-w-0 items-center gap-2 rounded-control px-3 text-role-label text-ink-mid transition-colors duration-120 ease-fluid hover:bg-surface-hover hover:text-ink"
      >
        <BackIcon />
        <span className="truncate">
          {t("nav.mail")}
          <span className="text-ink-muted">
            {" · "}
            {states ? t(STATE_NAME_KEY[view.state ?? "mine"]) : viewName(view, Boolean(v3))}
          </span>
        </span>
      </Link>
      <span className="flex-1" />
      <span data-float="ends" className="contents">
        {/* Phone only: the floating button stands down on the full-screen reader. */}
        <Button
          variant="ghost"
          size="icon"
          aria-label={t("assistantDock.open")}
          data-testid="reader-assistant"
          onClick={openAssistant}
          className="size-11 rail:hidden"
        >
          <span
            aria-hidden="true"
            className="flex size-7 items-center justify-center rounded-full bg-accent-solid text-role-caption font-bold text-accent-solid-ink"
          >
            K
          </span>
        </Button>
        {actions && (
          <span className="rail:hidden">
            <ReaderPhoneMore {...actions} />
          </span>
        )}
        <Button
          variant="ghost"
          size="icon"
          className="max-rail:hidden"
          aria-label={t("keys.prev")}
          title={newerId ? hint(t("keys.prev"), "K") : t("mailV2.reader.noPrev")}
          disabled={!newerId}
          onClick={() => newerId && onOpen(newerId)}
        >
          <ChevronUpIcon />
        </Button>
        <Button
          variant="ghost"
          size="icon"
          className="max-rail:hidden"
          aria-label={t("keys.next")}
          title={olderId ? hint(t("keys.next"), "J") : t("mailV2.reader.noNext")}
          disabled={!olderId}
          onClick={() => olderId && onOpen(olderId)}
        >
          <ChevronDownIcon />
        </Button>
      </span>
    </nav>
  );
}

function PlainBody({ body }: { body: string }) {
  return (
    <pre className="whitespace-pre-wrap break-keep font-sans text-role-body leading-[1.55] text-ink-strong [overflow-wrap:anywhere]">
      {linkifyText(body)}
    </pre>
  );
}

function ReaderSkeleton() {
  const { t } = useT();
  return (
    <SkeletonGroup label={t("emailDetail.loadingLabel")} className="flex flex-col gap-4 pt-2">
      <Skeleton variant="block" width="w-2/3" height="h-8" />
      <Skeleton width="w-1/2" />
      <Skeleton width="w-1/3" />
      <Skeleton variant="block" height="h-64" className="mt-4" />
    </SkeletonGroup>
  );
}

/** The single undo notice: a lane move first, then an archive / delete handed over. */
function Notices({ laneMove, states, undo, busy, keyboardTriage }: ReaderV2Props) {
  const { t } = useT();
  const undoLabel = t(keyboardTriage ? "undo.action" : "mailV2.undo");
  const { notice, onDismiss } = undo;

  // The archive / delete offer leaves on its own, like the lane notice does.
  const noticeId = notice?.batch?.batchId ?? notice?.gmailId ?? null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: the notice's identity is the trigger; onDismiss is a fresh closure every render
  useEffect(() => {
    if (!noticeId) return;
    const timer = setTimeout(onDismiss, UNDO_NOTICE_SECONDS * 1000);
    return () => clearTimeout(timer);
  }, [noticeId]);

  const moved = states?.mover;
  if (moved?.notice) {
    return (
      <UndoBar
        raised
        title={t(moved.notice.kept ? "state.review.kept" : STATE_MOVED_KEY[moved.notice.state])}
        detail={moved.notice.subject ?? undefined}
        undoLabel={t("state.undo")}
        busy={moved.busy}
        onUndo={() => void moved.undo()}
        onDismiss={moved.dismiss}
        onHold={moved.hold}
      />
    );
  }
  if (laneMove.notice) {
    return (
      <UndoBar
        raised
        title={t("undo.lane.moved", { lane: laneMove.notice.tier })}
        detail={laneMove.notice.subject ?? undefined}
        undoLabel={undoLabel}
        busy={laneMove.busy}
        onUndo={() => void laneMove.undo()}
        onDismiss={laneMove.dismiss}
      />
    );
  }
  if (notice) {
    return (
      <UndoBar
        raised
        title={
          notice.batch
            ? t(DONE_KEYS[notice.batch.action].one)
            : t(notice.action === "archive" ? "mailV2.archive.done" : "mailV2.delete.done")
        }
        detail={notice.subject ?? undefined}
        undoLabel={undoLabel}
        busy={busy === "undo"}
        onUndo={undo.onUndo}
        onDismiss={onDismiss}
      />
    );
  }
  return null;
}

export function ReaderV2(props: ReaderV2Props) {
  const { emailId, email, reader, slots, laneMove } = props;
  const { user } = useAuth();
  const { t, locale } = useT();
  const timeZone = useDisplayTimeZone();
  // While the next mail loads, `email` is still the previous one: never dress
  // it in the new mail's lane and neighbours.
  const current = email && (email.id === emailId || email.gmailId === emailId) ? email : null;
  const tier = reader.context?.tier ?? null;
  const states = props.states ?? null;
  const matter = states ? (reader.context?.mailState ?? null) : null;
  const dueLine =
    props.v3?.due && !states ? dueLineFor(reader.context?.v3, t, locale, timeZone) : null;
  const briefWhy = props.v3 && reader.context ? pushWhy(reader.context) : null;
  const senderLabel = useSenderLabelCorrection(emailId, reader);
  const composerMode = useComposerMode();
  const [replyOpen, setReplyOpen] = useState(false);
  const composing = composerMode !== "inline";
  const docked = composerMode === "dock" && replyOpen;
  // Another mail, or a width where the box is inline again: the sheet closes.
  // The draft itself lives in the page and is kept.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the mail id and mode are the triggers
  useEffect(() => {
    setReplyOpen(false);
  }, [emailId, composing]);
  // ?focus=reply and the R key ask for the reply box (focusReplyEntry); with no
  // inline box on the page, that request opens the sheet / dock.
  useEffect(() => {
    if (!composing) return;
    const open = () => {
      if (takeReplyEntryRequest()) setReplyOpen(true);
    };
    open();
    window.addEventListener(REPLY_ENTRY_EVENT, open);
    return () => window.removeEventListener(REPLY_ENTRY_EVENT, open);
  }, [composing]);
  // A sent reply closes the sheet / dock and says so (the inline box just empties).
  const { toast } = useToast();
  const sentCount = props.replySentCount;
  // biome-ignore lint/correctness/useExhaustiveDependencies: the count is the trigger
  useEffect(() => {
    if (sentCount === 0 || !composing) return;
    setReplyOpen(false);
    // MAIL_V3: a held reply is announced by the undo-send toast instead.
    if (!props.v3) toast(t("compose.toast.sent"), "success");
  }, [sentCount]);
  const moveLane = (lane: LiveTier) => {
    if (current && tier) {
      laneMove.move({ id: current.id, subject: current.subject || null, tier }, lane);
    }
  };
  const draft = () => {
    if (composing) setReplyOpen(true);
    props.onDraft();
  };
  const actions = current && {
    email: current,
    tier,
    busy: props.busy ?? (laneMove.busy ? "lane" : null),
    reminderBusy: props.reminderBusy,
    isDemo: current.id.startsWith("demo-"),
    accountNeedsReconnect: reader.account?.needsReconnect === true,
    keyboardTriage: props.keyboardTriage,
    onReply: composing ? () => setReplyOpen(true) : props.onReply,
    onReplyAll: props.onReplyAll
      ? () => {
          if (composing) setReplyOpen(true);
          props.onReplyAll?.();
        }
      : undefined,
    onForward: props.onForward ?? undefined,
    onArchive: props.onArchive,
    onDelete: props.onDelete,
    mailEntries: props.mailEntries,
    onMailEntry: props.onMailEntry,
    onToggleRead: props.onToggleRead,
    onToggleStar: props.onToggleStar,
    onUnsubscribe: props.onUnsubscribe,
    unsubscribeInHeader: props.unsubscribeInHeader,
    onRemind: props.onRemind,
    onMoveLane: moveLane,
    states: states ? { current: matter?.state ?? null, move: states.move } : undefined,
  };
  // The answers to choose from are Pro; without them everybody has "Draft reply".
  const answerable = actions !== null && !actions.isDemo && current?.canReply !== false;
  const prepared = matter?.state === "mine" && answerable && !isFreeUser(user);
  const writeReply = (text: string) => {
    props.v3?.onUseReply(text);
    if (composing) setReplyOpen(true);
  };

  return (
    <div
      className={`flex w-full ${states ? "ms-open" : "max-w-[calc(1120px+4rem)]"} flex-col px-4 pb-28 md:px-8 md:pb-10`}
      style={docked ? { paddingBottom: DOCKED_READER_PADDING } : undefined}
    >
      <TopBar {...props} actions={actions || null} />

      {props.error && current && (
        <div
          role="alert"
          className="mt-2 flex items-center gap-2 rounded-control border border-state-danger-line bg-state-danger-bg py-1 pl-3 pr-1 text-role-body text-state-danger-ink"
        >
          <p className="min-w-0 flex-1">
            {props.errorTitle && <b className="block font-semibold">{props.errorTitle}</b>}
            {props.error}
          </p>
          <Button variant="ghost" size="sm" onClick={props.onDismissError}>
            {t("mailV2.dismiss")}
          </Button>
        </div>
      )}

      {!current && props.loading && <ReaderSkeleton />}

      {!current && !props.loading && (
        <div role="alert">
          <EmptyState
            headingLevel="h2"
            title={t("mailV2.reader.error.title")}
            description={props.error ?? t("emailDetail.error.load")}
            primaryAction={{ label: t("mailV2.retry"), onClick: props.onRetry }}
          />
        </div>
      )}

      {current && actions && (
        <article className="flex flex-col gap-5 pt-2">
          <ReaderMenu
            enabled={Boolean(props.v3) && !states}
            mail={{ id: current.id, tier, isRead: current.isRead !== false }}
            readOnly={actions.isDemo}
            busy={actions.busy !== null}
            onReply={actions.onReply}
            onForward={actions.accountNeedsReconnect ? null : props.onForward}
            onArchive={props.onArchive}
            onRemind={props.onRemind}
            onMoveLane={moveLane}
            onToggleRead={props.onToggleRead}
            onDelete={props.onDelete}
            onAskAbout={props.v3?.onAskAbout ?? null}
          >
            <ReaderHeader
              states={states !== null}
              lanes={actions}
              email={current}
              context={reader.context}
              contextPending={reader.pending}
              account={reader.account}
              facts={props.facts}
              whyInBrief={briefWhy !== null}
              locale={locale}
              timeZone={timeZone}
              senderLabel={
                senderLabel.label && (
                  <SenderLabelMenu label={senderLabel.label} onCorrect={senderLabel.correct} />
                )
              }
              unsubscribe={
                props.unsubscribeInHeader &&
                current.unsubscribe && (
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={actions.isDemo || actions.busy !== null}
                    loading={actions.busy === "unsubscribe"}
                    onClick={props.onUnsubscribe}
                    className="max-rail:min-h-11"
                  >
                    {t("emailDetail.toolbar.action.unsubscribe")}
                  </Button>
                )
              }
            />
          </ReaderMenu>
          <ReaderActionsRow {...actions} />
          {states && reader.pending && <Skeleton variant="block" height="h-28" />}
          {states && matter && (
            <StateCard
              info={matter}
              clock={{ now: new Date(), timeZone }}
              blockedReason={actions.isDemo ? t("keys.reason.demo") : null}
              onMove={states.move}
              onNotThis={() => void states.mover.notThis(current.id)}
            />
          )}
          {prepared && <PreparedReply key={current.id} emailId={current.id} onUse={writeReply} />}
          <SmartActionsRow
            emailId={current.id}
            onDraft={prepared ? undefined : draft}
            calendarOnly={prepared}
            drafting={props.drafting}
            disabled={actions.isDemo}
          />
          {dueLine && (
            <ReaderDueLine
              line={dueLine}
              title={t("mailV3.due.reader.title")}
              quoteLabel={t("mailV3.due.reader.quote")}
            />
          )}
          <SecondLook
            notes={current.secondLook}
            timeZone={timeZone}
            text={current.body ?? current.subject ?? ""}
            onWrite={
              props.v3 && !actions.isDemo && current.canReply !== false
                ? (words) => {
                    props.v3?.onUseReply(words);
                    if (composing) setReplyOpen(true);
                  }
                : undefined
            }
          />
          <MailNotes emailId={current.id} />
          {props.v3 && !states && (
            <MailBrief summary={current.summary} why={briefWhy} lane={tier} />
          )}

          {/* Columns by the reader's own width (the split view makes it narrower
              than the viewport). Only this grid is a container: containment on
              an ancestor of the fixed bottom bar / undo bar would pin them to it. */}
          <div className="@container">
            <div
              className={`grid gap-6 border-t border-line-soft pt-5 ${
                states
                  ? ""
                  : "@min-[880px]:grid-cols-[minmax(0,1fr)_20rem] @min-[880px]:items-start"
              }`}
            >
              <div className="flex min-w-0 flex-col gap-5 *:m-0">
                {current.renderHtml ? (
                  <section aria-label={t("emailDetail.messageTitle")}>
                    <MailHtmlBody
                      key={current.id}
                      emailId={current.id}
                      html={current.renderHtml}
                      plain={current.body ? <PlainBody body={current.body} /> : null}
                    />
                  </section>
                ) : current.body ? (
                  <section aria-label={t("emailDetail.messageTitle")}>
                    <PlainBody body={current.body} />
                  </section>
                ) : current.snippet ? (
                  <section aria-label={t("emailDetail.previewTitle")}>
                    <p className="text-role-caption text-ink-muted">
                      {t("emailDetail.previewTitle")}
                    </p>
                    <p className="mt-1 text-role-body leading-6 text-ink-mid">
                      {linkifyText(current.snippet)}
                    </p>
                  </section>
                ) : null}
                {slots.attachments}
                {slots.candidate}
                {!composing && slots.reply("inline")}
              </div>
              <aside className="flex min-w-0 flex-col gap-4 *:m-0">
                {slots.analysis}
                {slots.thread}
                {slots.context}
              </aside>
            </div>
          </div>
          <ReaderBottomBar {...actions} />
          {composerMode !== "inline" && (
            <ReplyComposer
              mode={composerMode}
              open={replyOpen}
              onClose={() => setReplyOpen(false)}
              error={props.error}
              errorTitle={props.errorTitle}
              onDismissError={props.onDismissError}
              subject={current.subject || t("common.noSubject")}
              original={current.body || current.snippet || null}
            >
              {slots.reply("sheet")}
            </ReplyComposer>
          )}
        </article>
      )}

      <Notices {...props} />
    </div>
  );
}

export default ReaderV2;

/**
 * MAIL_V3 (mail.md §12 W6, chat-assistant.md §12 B4): the reader header's
 * right-click / Shift+F10 menu — the list row's actions from the registry
 * (lib/actions), minus Open, with "Ask about this". Only the header: the mail
 * body keeps the browser's own menu (copy, look up, translate). Off: the
 * header renders as before.
 */
function ReaderMenu(props: {
  enabled: boolean;
  mail: { id: string; tier: LiveTier | null; isRead: boolean };
  readOnly: boolean;
  busy: boolean;
  onReply: () => void;
  onForward: (() => void) | null;
  onArchive: () => void;
  onRemind: (key: ReminderKey) => void;
  onMoveLane: (lane: LiveTier) => void;
  onToggleRead: () => void;
  onDelete: () => void;
  onAskAbout: (() => void) | null;
  children: ReactNode;
}) {
  const { t } = useT();
  const { toast } = useToast();
  const laneName = useLaneName();
  if (!props.enabled) return <>{props.children}</>;
  const sections = mailMenuSections({
    mails: [props.mail],
    avail: {
      readOnly: props.readOnly,
      busy: props.busy,
      cleanup: true,
      spam: false,
      ask: props.onAskAbout !== null,
      forward: props.onForward !== null,
    },
    t,
    exclude: ["open"],
    reminders: REMINDER_KEYS.map((key) => ({ key, labelKey: REMINDER_LABEL_KEYS[key] })),
    laneName,
    handlers: {
      open: () => {},
      reply: props.onReply,
      forward: () => props.onForward?.(),
      done: props.onArchive,
      later: (key) => props.onRemind(key as ReminderKey),
      moveLane: props.onMoveLane,
      setRead: () => props.onToggleRead(),
      copyLink: () => {
        navigator.clipboard?.writeText(mailLink(window.location.origin, props.mail.id)).then(
          () => toast(t("mailV3.action.linkCopied"), "success"),
          () => toast(t("mailV3.action.linkFailed"), "error"),
        );
      },
      askAbout: () => props.onAskAbout?.(),
      delete: props.onDelete,
      spam: () => {},
    },
  });
  return (
    <ContextMenu label={t("mailV3.action.menu")} sections={sections}>
      {props.children}
    </ContextMenu>
  );
}
