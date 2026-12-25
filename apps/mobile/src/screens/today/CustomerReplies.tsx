/**
 * Today's "Customers to reply" block: customers waiting for an answer, as the
 * server lists them (GET /api/inbox/customer-replies), one row per thread.
 * A row the server marks `canMarkDone` can be closed by hand and brought back;
 * only Klorn's own marker changes, nothing is sent to the mail provider.
 *
 * Mounted only in builds with VITE_CUSTOMER_REPLIES=1 (off in store builds,
 * on in mock mode). The block stays out of the way: it renders nothing while loading and when
 * no customer is waiting.
 */
import type {
  CustomerRepliesResponse,
  CustomerReply,
  CustomerReplySource,
  InboxOption,
} from "@klorn/contract";
import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { isApiError } from "../../api/client";
import { qk, useInboxes } from "../../api/queries";
import { getServices } from "../../app/services";
import { useI18n } from "../../i18n/I18nProvider";
import { useLinkProps } from "../../router/Router";
import { ProblemState } from "../../ui/StateView";
import { senderLabel, splitSender } from "../mail/model";
import { useAccountLabel } from "../mail/useAccountLabel";
import {
  doneQuestionKey,
  formatDueAt,
  mergeCustomerReplyPages,
  quoteStatusKey,
} from "./customer-replies-model";

const NO_INBOXES: readonly InboxOption[] = [];

function useCustomerReplies() {
  return useInfiniteQuery({
    queryKey: qk.customerReplies,
    initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) =>
      getServices().ep.today.customerReplies(pageParam, { signal }),
    getNextPageParam: (last: CustomerRepliesResponse) => last.nextCursor,
    refetchInterval: 60_000,
    // The server sends this list `private, no-store`: it is not kept on the device.
    meta: { persist: false },
  });
}

const customerName = (from: string) => splitSender(senderLabel(from)).name;

export function CustomerRepliesSection({ zone }: { zone: string }) {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const query = useCustomerReplies();
  const inboxes = useInboxes().data?.inboxes ?? NO_INBOXES;
  const accountLabel = useAccountLabel(inboxes);
  const [saving, setSaving] = useState<string | null>(null);
  const [saveFailed, setSaveFailed] = useState(false);
  const [closed, setClosed] = useState<CustomerReplySource | null>(null);
  const noticeRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // The closed row has left the list; keep focus on its confirmation.
    if (closed) noticeRef.current?.focus();
  }, [closed]);

  const pages = query.data?.pages ?? [];
  const { replies, undated } = mergeCustomerReplyPages(pages);
  const incomplete = pages.some((page) => page.gmailCheckIncomplete);
  const failed = query.isError && query.data === undefined;
  const offline = failed && isApiError(query.error) && query.error.isOffline;

  const setDone = async (item: CustomerReplySource, done: boolean) => {
    if (saving) return;
    setSaving(item.emailId);
    setSaveFailed(false);
    try {
      await getServices().ep.today.setCustomerReplyDone(item.emailId, done);
      await queryClient.invalidateQueries({ queryKey: qk.customerReplies });
      setClosed(done ? item : null);
    } catch (err) {
      setSaveFailed(true);
      // A 404 means the request changed or closed underneath: show the list as it is now.
      if (isApiError(err) && err.status === 404) {
        void queryClient.invalidateQueries({ queryKey: qk.customerReplies });
      }
    } finally {
      setSaving(null);
    }
  };

  // The mailbox a request arrived in, only when there is more than one to tell apart.
  const mailboxOf = (item: CustomerReplySource): string | null => {
    if (item.linkedInboxAccountId === undefined || inboxes.length < 2) return null;
    return accountLabel(inboxes.find((inbox) => inbox.id === item.linkedInboxAccountId) ?? null);
  };

  if (!failed && !closed && !saveFailed && replies.length === 0 && undated.length === 0) {
    return null;
  }

  return (
    <section className="creplies" aria-labelledby="creplies-h">
      <h2 id="creplies-h" className="section-label creplies__title">
        {t("today.customerReplies.title")}
      </h2>
      {failed ? (
        <ProblemState
          kind={offline ? "offline" : "error"}
          onRetry={() => void query.refetch()}
          compact
        />
      ) : null}
      {incomplete ? (
        <p className="creplies__note" role="status">
          {t("today.customerReplies.incomplete")}
        </p>
      ) : null}
      {closed ? (
        <div ref={noticeRef} tabIndex={-1} role="status" className="creplies__notice card">
          <span className="creplies__notice-text">
            {t("today.customerReplies.done.closed", { name: customerName(closed.from) })}
          </span>
          <button
            type="button"
            className="button button--quiet creplies__button"
            disabled={saving !== null}
            onClick={() => void setDone(closed, false)}
          >
            {t("today.customerReplies.done.undo")}
          </button>
          <button
            type="button"
            className="button button--plain creplies__button"
            onClick={() => setClosed(null)}
          >
            {t("today.customerReplies.done.dismiss")}
          </button>
        </div>
      ) : null}
      {saveFailed ? (
        <p className="creplies__note creplies__note--error" role="alert">
          {t("today.customerReplies.done.error")}
        </p>
      ) : null}
      {replies.length || undated.length ? (
        <ul className="creplies__list card">
          {replies.map((item) => (
            <CustomerReplyRow
              key={item.emailId}
              item={item}
              due={item}
              zone={zone}
              mailbox={mailboxOf(item)}
              saving={saving !== null}
              onDone={(row) => void setDone(row, true)}
            />
          ))}
          {undated.map((item) => (
            <CustomerReplyRow
              key={item.emailId}
              item={item}
              due={null}
              zone={zone}
              mailbox={mailboxOf(item)}
              saving={saving !== null}
              onDone={(row) => void setDone(row, true)}
            />
          ))}
        </ul>
      ) : null}
      {query.hasNextPage ? (
        <button
          type="button"
          className="button button--plain creplies__older"
          disabled={query.isFetching}
          onClick={() => void query.fetchNextPage()}
        >
          {t("today.customerReplies.older")}
        </button>
      ) : null}
    </section>
  );
}

function CustomerReplyRow({
  item,
  due,
  zone,
  mailbox,
  saving,
  onDone,
}: {
  item: CustomerReplySource;
  due: CustomerReply | null;
  zone: string;
  mailbox: string | null;
  saving: boolean;
  onDone: (item: CustomerReplySource) => void;
}) {
  const { t, intlTag } = useI18n();
  const link = useLinkProps({ name: "mail", id: item.emailId });
  const name = customerName(item.from);
  const quoteKey = quoteStatusKey(item);
  return (
    <li className="creply">
      <a className="creply__link" {...link}>
        <span className="creply__title">
          {name} · {item.subject || t("today.customerReplies.noSubject")}
        </span>
        {mailbox ? <span className="creply__meta">{mailbox}</span> : null}
        <span className="creply__meta">{item.reason}</span>
        <span className="creply__due">
          {due ? (
            <>
              {t(due.overdue ? "today.customerReplies.overdue" : "today.customerReplies.due")} ·{" "}
              <time dateTime={due.dueAt}>{formatDueAt(due.dueAt, intlTag, zone)}</time>
            </>
          ) : (
            t("today.customerReplies.undated")
          )}
        </span>
        {quoteKey ? <span className="creply__meta">{t(quoteKey)}</span> : null}
      </a>
      {item.canMarkDone ? (
        <div className="creply__done">
          <span className="creply__question">{t(doneQuestionKey(item))}</span>
          <button
            type="button"
            className="button button--quiet creplies__button"
            disabled={saving}
            aria-label={t("today.customerReplies.done.markItem", { name })}
            onClick={() => onDone(item)}
          >
            {t("today.customerReplies.done.mark")}
          </button>
        </div>
      ) : null}
    </li>
  );
}
