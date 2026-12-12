"use client";

import type { CustomerReply } from "@klorn/contract";
import Link from "next/link";
import Button from "../../components/ui/button";
import type { ConnectedAccount } from "../../lib/connected-accounts";
import { useT } from "../../lib/i18n";
import { rowAccount, senderName } from "../email/_v2/model";
import { BlockError, BlockNote, MailRowsSkeleton, TodayBlock } from "./block";
import type { TimeContext } from "./mail-column";
import { useCustomerReplies } from "./use-today-data";

const QUOTE_STATUS_KEYS = {
  awaitingQuote: "today.customerReplies.quote.awaitingQuote",
  unverified: "today.customerReplies.quote.unverified",
} as const;

/**
 * The address of the mailbox a request arrived in, only when the reply names
 * its source and that source is one of the connected accounts. An older
 * payload without the field, an unknown or removed account, or an account
 * without an address shows nothing rather than a guessed mailbox.
 */
export function replyMailbox(
  reply: Pick<CustomerReply, "linkedInboxAccountId">,
  accounts: readonly ConnectedAccount[],
): string | null {
  const linkedInboxAccountId = reply.linkedInboxAccountId;
  if (linkedInboxAccountId === undefined) return null;
  return rowAccount({ linkedInboxAccountId }, accounts)?.email || null;
}

/** Formats the due instant in the viewer's zone, or shows the raw value if it does not parse. */
function formatDueAt(dateFormat: Intl.DateTimeFormat, dueAt: string): string {
  const date = new Date(dueAt);
  return Number.isNaN(date.getTime()) ? dueAt : dateFormat.format(date);
}

interface CustomerRepliesProps {
  time: TimeContext;
  accounts: readonly ConnectedAccount[];
}

export function CustomerReplies({ time, accounts }: CustomerRepliesProps) {
  const { t } = useT();
  const query = useCustomerReplies();
  const pages = query.data?.pages ?? [];
  const incomplete = pages.some((page) => page.gmailCheckIncomplete);
  const sorted = pages
    .flatMap((page) => page.replies)
    .sort((a, b) => a.dueAt.localeCompare(b.dueAt));
  const replies = sorted.filter(
    (item, index) => sorted.findIndex((other) => item.threadKey === other.threadKey) === index,
  );
  const dateFormat = new Intl.DateTimeFormat(time.locale, {
    timeZone: time.timeZone,
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
  });
  return (
    <TodayBlock headingId="today-customer-replies" title={t("today.customerReplies.title")}>
      {query.isLoading && <MailRowsSkeleton rows={2} label={t("today.mail.loading")} />}
      {query.isError || incomplete ? (
        <BlockError
          inset
          message={t("today.customerReplies.error")}
          onRetry={() => void query.refetch()}
        />
      ) : null}
      {!query.isLoading &&
        !query.isError &&
        !incomplete &&
        !query.hasNextPage &&
        replies.length === 0 && <BlockNote inset>{t("today.customerReplies.empty")}</BlockNote>}
      <ul className="divide-y divide-line-soft">
        {replies.map((item) => {
          const quoteKey = item.quoteStatus ? QUOTE_STATUS_KEYS[item.quoteStatus] : undefined;
          const mailbox = replyMailbox(item, accounts);
          return (
            <li key={item.emailId}>
              <Link
                className="focus-ring block px-[18px] py-3 hover:bg-surface-hover focus-visible:-outline-offset-2"
                href={`/email/${encodeURIComponent(item.emailId)}?markRead=false&queue=all&focus=reply`}
              >
                <p className="break-words text-role-label font-semibold text-ink">
                  {senderName(item.from)} · {item.subject || t("today.mail.noSubject")}
                </p>
                {mailbox ? (
                  <p
                    data-testid="customer-reply-mailbox"
                    className="mt-1 break-words text-role-caption text-ink-muted"
                  >
                    {t("mailV2.reader.account", { account: mailbox })}
                  </p>
                ) : null}
                <p className="mt-1 break-words text-role-caption text-ink-muted">{item.reason}</p>
                <p className="mt-1 break-words text-role-caption text-ink">
                  {t(item.overdue ? "today.customerReplies.overdue" : "today.customerReplies.due")}{" "}
                  · <time dateTime={item.dueAt}>{formatDueAt(dateFormat, item.dueAt)}</time> ·{" "}
                  <span>{item.deadline}</span>
                </p>
                {quoteKey ? (
                  <p className="mt-1 break-words text-role-caption text-ink-muted">{t(quoteKey)}</p>
                ) : null}
              </Link>
            </li>
          );
        })}
      </ul>
      {query.hasNextPage && (
        <div className="border-t border-line-soft px-[18px] py-2">
          <Button disabled={query.isFetching} onClick={() => void query.fetchNextPage()}>
            {t(query.isFetchingNextPage ? "today.mail.loading" : "today.customerReplies.older")}
          </Button>
        </div>
      )}
    </TodayBlock>
  );
}
