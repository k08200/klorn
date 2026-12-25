/**
 * First run, two steps in place of the app: connect a mail account, then see
 * the five lanes fill up. Both can be left at once; the numbers are the
 * server's own lane counts, never an estimate. The question about
 * notifications waits until this is closed (app/App.tsx).
 */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { qk, useMe } from "../../api/queries";
import { useImapStatus, useOutlookAvailable } from "../../api/queries-hub";
import { getServices } from "../../app/services";
import type { MessageKey } from "../../i18n";
import { useI18n } from "../../i18n/I18nProvider";
import { useRouter } from "../../router/Router";
import { VISIBLE_LANES, type VisibleLane } from "../../router/routes";
import { Icon } from "../../ui/Icon";
import { AddAccountSheet } from "../accounts/AddAccountSheet";
import "../accounts/accounts.css";
import type { FirstRunStep } from "./model";
import "./first-run.css";

const COUNT_EVERY_MS = 4000;

const LANES = [...VISIBLE_LANES, "SILENT"] as const;
const LANE_DESC: Record<VisibleLane | "SILENT", MessageKey> = {
  PUSH: "lane.desc.push",
  MEETING: "lane.desc.meeting",
  QUEUE: "lane.desc.queue",
  INFO: "lane.desc.info",
  SILENT: "lane.desc.silent",
};

export function FirstRun({
  step,
  onDone,
  onLeave,
}: {
  step: FirstRunStep;
  onDone: () => void;
  onLeave: () => void;
}) {
  // Something asked for another screen (a shared file, Plans in the sheet): it
  // wins, but nobody has put the first run off.
  const { route } = useRouter();
  const startedAt = useRef(route);
  useEffect(() => {
    if (route !== startedAt.current) onLeave();
  }, [route, onLeave]);
  return (
    <main className="first-run">
      {step === "connect" ? <Connect onLater={onDone} /> : <Sorting onDone={onDone} />}
    </main>
  );
}

/** A new step is a new screen: a screen reader starts at its heading. */
function Heading({ children }: { children: string }) {
  const ref = useRef<HTMLHeadingElement>(null);
  useEffect(() => ref.current?.focus(), []);
  return (
    <h1 ref={ref} tabIndex={-1} className="first-run__title">
      {children}
    </h1>
  );
}

function Connect({ onLater }: { onLater: () => void }) {
  const { t } = useI18n();
  const [adding, setAdding] = useState(false);
  const me = useMe();
  const outlook = useOutlookAvailable();
  const naver = useImapStatus("naver");
  const icloud = useImapStatus("icloud");
  const generic = useImapStatus("generic");
  return (
    <>
      <div className="first-run__text">
        <p className="first-run__step">{t("firstRun.step", { n: 1, total: 2 })}</p>
        <Heading>{t("firstRun.connect.title")}</Heading>
        <p className="first-run__body">{t("firstRun.connect.body")}</p>
      </div>
      <p className="first-run__foot">
        <Icon name="lock" size={16} strokeWidth={2} />
        {t("accounts.foot")}
      </p>
      <div className="first-run__actions">
        <button
          type="button"
          className="button button--primary first-run__go"
          onClick={() => setAdding(true)}
        >
          {t("firstRun.connect.go")}
        </button>
        <button type="button" className="button button--plain" onClick={onLater}>
          {t("push.priming.later")}
        </button>
      </div>
      <AddAccountSheet
        open={adding}
        onClose={() => setAdding(false)}
        primaryConnected={me.data?.googleConnected !== false}
        available={{
          OUTLOOK: !!outlook.data,
          NAVER: !!naver.data,
          ICLOUD: !!icloud.data,
          IMAP: !!generic.data,
        }}
        googleDrive={false}
        mailOnly
      />
    </>
  );
}

function Sorting({ onDone }: { onDone: () => void }) {
  const { t, tn } = useI18n();
  const queryClient = useQueryClient();
  const me = useMe();
  const google = me.data?.googleConnected === true;

  // As the web does after connecting Google: ask for the first sync now rather
  // than wait for the server's next round. IMAP starts its own on connect.
  useEffect(() => {
    if (!google) return;
    getServices()
      .ep.auth.initSync()
      .then(() =>
        Promise.all(
          [["mail"], ["calendar"]].map((queryKey) => queryClient.invalidateQueries({ queryKey })),
        ),
      )
      .catch(() => {}); // The server's own rounds bring the mail in anyway.
  }, [google, queryClient]);

  const query = useQuery({
    queryKey: [...qk.laneCounts(), "first-run"],
    queryFn: ({ signal }) => getServices().ep.mail.laneCounts("all", { signal }),
    refetchInterval: COUNT_EVERY_MS,
    retry: false,
    meta: { persist: false },
  });
  // Without a connected mailbox the server answers sample numbers: never show those.
  const counts = query.data && !query.data.needsConnection ? query.data.counts : null;
  const total = counts ? LANES.reduce((sum, lane) => sum + counts[lane].total, 0) : 0;
  const status =
    total > 0
      ? tn("firstRun.sorting.count", total)
      : t(query.isError ? "firstRun.sorting.noCount" : "firstRun.sorting.reading");
  return (
    <>
      <div className="first-run__text">
        <p className="first-run__step">{t("firstRun.step", { n: 2, total: 2 })}</p>
        <Heading>{t("firstRun.sorting.title")}</Heading>
        <p className="first-run__body" role="status">
          {status}
        </p>
      </div>
      <ul className="first-run__lanes card">
        {LANES.map((lane) => (
          <li key={lane} className="first-run__lane">
            <span className="first-run__lane-text">
              <span className={`lane-chip lane-chip--brief lane-chip--${lane.toLowerCase()}`}>
                {lane}
              </span>
              <span className="first-run__lane-desc">{t(LANE_DESC[lane])}</span>
            </span>
            {counts && total > 0 ? (
              <span className="first-run__lane-count">{counts[lane].total}</span>
            ) : null}
          </li>
        ))}
      </ul>
      <div className="first-run__actions">
        <button
          type="button"
          className="button button--primary first-run__go"
          onClick={() => {
            void queryClient.invalidateQueries({ queryKey: ["mail"] });
            onDone();
          }}
        >
          {t("firstRun.sorting.go")}
        </button>
      </div>
    </>
  );
}
