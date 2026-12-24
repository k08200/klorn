"use client";

// Settings → Lanes & rules: "Auto-delete". Two switches, the senders Klorn asks
// about, what it deletes or keeps, and the mail it moved, each with Restore.
// Shown only while MAIL_AUTO_TIDY_ENABLED opens it to this user (/me).

import { TidyQuestionCard } from "../../../components/mail-tidy-notice";
import Button from "../../../components/ui/button";
import Switch from "../../../components/ui/switch";
import { useT } from "../../../lib/i18n";
import {
  restoredKey,
  restoreTidied,
  saveTidySettings,
  senderLabel,
  type TidyOverview,
  type TidySettings,
} from "../../../lib/mail-tidy";
import { useMailTidy } from "../../../lib/use-mail-tidy";
import { useDisplayTimeZone } from "../../../lib/use-time-zone";
import { formatRowTime } from "../../email/_v2/model";
import { PANEL } from "./shared";

type Tidy = ReturnType<typeof useMailTidy>;

function SwitchRow({
  rule,
  settings,
  tidy,
}: {
  rule: keyof TidySettings;
  settings: TidySettings;
  tidy: Tidy;
}) {
  const { t } = useT();
  const descId = `mail-tidy-${rule}`;
  return (
    <div className="flex items-start justify-between gap-4">
      <div className="min-w-0">
        <p className="text-role-body font-medium text-ink">{t(`mailTidy.${rule}.title`)}</p>
        <p id={descId} className="text-role-caption text-ink-2">
          {t(`mailTidy.${rule}.desc`)}
        </p>
      </div>
      <Switch
        hideLabel
        label={t(`mailTidy.${rule}.title`)}
        describedBy={descId}
        checked={settings[rule]}
        disabled={tidy.busy}
        onChange={(on) => void tidy.run(() => saveTidySettings({ [rule]: on }), null)}
      />
    </div>
  );
}

function Senders({ senders, tidy }: { senders: TidyOverview["senders"]; tidy: Tidy }) {
  const { t } = useT();
  return (
    <details>
      <summary className="focus-ring cursor-pointer rounded-chip py-2 text-role-body font-medium text-ink">
        {t("mailTidy.senders.title", { count: String(senders.length) })}
      </summary>
      <ul className="divide-y divide-hairline">
        {senders.map((sender) => {
          const deleting = sender.action === "DELETE";
          return (
            <li key={sender.id} className="flex items-center justify-between gap-3 py-2">
              <div className="min-w-0">
                <p className="truncate text-role-body text-ink">{senderLabel(sender)}</p>
                <p className="truncate text-role-caption text-ink-2">
                  {t(deleting ? "mailTidy.senders.deleting" : "mailTidy.senders.keeping")} ·{" "}
                  {sender.address}
                </p>
              </div>
              <Button
                variant="secondary"
                disabled={tidy.busy}
                className="min-h-11 shrink-0"
                aria-label={t(deleting ? "mailTidy.ask.keep.aria" : "mailTidy.ask.delete.aria", {
                  sender: senderLabel(sender),
                })}
                onClick={() => void tidy.choose(sender, deleting ? "KEEP" : "DELETE")}
              >
                {t(deleting ? "mailTidy.ask.keep" : "mailTidy.ask.delete")}
              </Button>
            </li>
          );
        })}
      </ul>
    </details>
  );
}

function Moved({ moved, tidy }: { moved: TidyOverview["moved"]; tidy: Tidy }) {
  const { t, locale } = useT();
  const timeZone = useDisplayTimeZone();
  const now = new Date();
  return (
    <div>
      <h4 className="text-role-body font-medium text-ink">{t("mailTidy.moved.title")}</h4>
      {moved.length === 0 ? (
        <p className="text-role-body text-ink-2">{t("mailTidy.moved.empty")}</p>
      ) : (
        <ul className="divide-y divide-hairline">
          {moved.map((mail) => (
            <li key={mail.batchId} className="flex items-center justify-between gap-3 py-2">
              <div className="min-w-0">
                <p className="truncate text-role-body text-ink">{mail.subject}</p>
                <p className="truncate text-role-caption text-ink-2">
                  {senderLabel(mail)} ·{" "}
                  {t(mail.reason === "code" ? "mailTidy.reason.code" : "mailTidy.reason.promotion")}{" "}
                  ·{" "}
                  <time dateTime={mail.movedAt}>
                    {formatRowTime(mail.movedAt, now, locale, timeZone)}
                  </time>
                </p>
              </div>
              {mail.restored ? (
                <span className="shrink-0 text-role-caption text-ink-2">
                  {t("mailTidy.moved.restored")}
                </span>
              ) : (
                <Button
                  variant="secondary"
                  disabled={tidy.busy}
                  className="min-h-11 shrink-0"
                  aria-label={t("mailTidy.moved.restore.aria", { subject: mail.subject ?? "" })}
                  onClick={() =>
                    void tidy.run(
                      () => restoreTidied(mail.batchId),
                      (result) => t(restoredKey(result)),
                    )
                  }
                >
                  {t("mailTidy.moved.restore")}
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function MailTidyPanel() {
  const { t } = useT();
  const tidy = useMailTidy();
  if (!tidy.visible) return null;
  const { data } = tidy;
  return (
    <div id="auto-delete" className={`${PANEL} mt-4 scroll-mt-6 space-y-5 p-5`}>
      <div>
        <h3 className="font-medium">{t("mailTidy.title")}</h3>
        <p className="text-role-body text-ink-2">{t("mailTidy.desc")}</p>
      </div>
      {tidy.failed && !data && (
        <p role="alert" className="text-role-body text-state-danger-ink">
          {t("mailTidy.loadFailed")}
        </p>
      )}
      {!tidy.failed && !data && <p className="text-role-body text-ink-2">{t("common.loading")}</p>}
      {data && (
        <>
          {data.stoppedAt && (
            <p role="status" className="text-role-body font-medium text-ink">
              {t("mailTidy.stopped")} {t("mailTidy.stopped.again")}
            </p>
          )}
          <SwitchRow rule="promotions" settings={data.settings} tidy={tidy} />
          <SwitchRow rule="codes" settings={data.settings} tidy={tidy} />
          {data.questions.length > 0 && (
            <ul className="divide-y divide-hairline">
              {data.questions.map((question) => (
                <li key={question.id} className="py-3">
                  <TidyQuestionCard
                    question={question}
                    busy={tidy.busy}
                    onChoose={(choice) => void tidy.choose(question, choice)}
                  />
                </li>
              ))}
            </ul>
          )}
          {data.senders.length > 0 && <Senders senders={data.senders} tidy={tidy} />}
          <Moved moved={data.moved} tidy={tidy} />
        </>
      )}
    </div>
  );
}
