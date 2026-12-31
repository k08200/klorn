"use client";

import "../../checklist.css";
import type { ChecklistItem } from "@klorn/contract";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { type ReactNode, useState } from "react";
import { ChecklistRow } from "../../../components/checklist/checklist-row";
import { QuickAdd } from "../../../components/checklist/quick-add";
import { Suggestions } from "../../../components/checklist/suggestions";
import { useChecklist } from "../../../components/checklist/use-checklist";
import { useTicked } from "../../../components/checklist/use-ticked";
import { useConfirm } from "../../../components/confirm-dialog";
import { Icon, Icons } from "../../../components/icons";
import { SegmentedControl } from "../../../components/ui/segmented-control";
import { useAuth } from "../../../lib/auth";
import {
  CHECKLIST_VIEWS,
  type ChecklistView,
  groupItems,
  inView,
  onClock,
  openCount,
} from "../../../lib/checklist";
import { homePath } from "../../../lib/home";
import { useT } from "../../../lib/i18n";
import { BlockError } from "../block";

function Group({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section aria-labelledby={id} className="ck-group">
      <h2 id={id}>{title}</h2>
      <ul>{children}</ul>
    </section>
  );
}

/** The checklist: To do, Doing, Done, for today, for work, or all of it. */
export function ChecklistPage() {
  const { t } = useT();
  const { user } = useAuth();
  const { confirm } = useConfirm();
  const list = useChecklist();
  const { setState, notice } = useTicked(list.change);
  const openedId = useSearchParams().get("item");
  const [picked, setPicked] = useState<ChecklistView | null>(null);
  const { data } = list;
  const opened = data?.items.find((item) => item.id === openedId);
  // An item from a notification is shown whatever view it is in.
  const view = picked ?? (opened && !inView(opened, "today") ? "all" : "today");

  const remove = async (item: ChecklistItem) => {
    const yes = await confirm({
      title: t("checklist.delete.title"),
      message: t(item.promise ? "checklist.delete.promise" : "checklist.delete.body", {
        title: item.title,
      }),
      confirmLabel: t("common.delete"),
      danger: true,
    });
    if (yes) void list.remove(item);
  };

  const row = (item: ChecklistItem) =>
    data && (
      <ChecklistRow
        key={item.id}
        item={item}
        opened={item.id === openedId}
        list={list}
        onState={setState}
        onDelete={(one) => void remove(one)}
        today={data.today}
        timeZone={data.timeZone}
      />
    );
  const groups = data && groupItems(data.items, view);
  const empty = groups && Object.values(groups).every((group) => group.length === 0);

  return (
    <div className="ck-page" data-testid="checklist-page">
      <Link href={homePath(user)} className="ck-back focus-ring">
        <Icon icon={Icons.back} size={16} />
        {t("nav.v2.today")}
      </Link>
      <h1 id="ck-heading" tabIndex={-1}>
        {t("checklist.name")}
      </h1>
      {list.isError && !data && (
        <BlockError message={t("checklist.loadFailed")} onRetry={() => void list.refetch()} />
      )}
      {!data && !list.isError && (
        <p role="status" className="ck-hint">
          {t("checklist.loading")}
        </p>
      )}
      {data && groups && (
        <>
          <SegmentedControl
            tall
            ariaLabel={t("checklist.view")}
            value={view}
            onChange={setPicked}
            segments={CHECKLIST_VIEWS.map((id) => ({
              id,
              label: t(`checklist.view.${id}`),
              count: openCount(data.items, id),
              ariaLabel: t("checklist.view.count", {
                view: t(`checklist.view.${id}`),
                count: String(openCount(data.items, id)),
              }),
            }))}
            className="ck-views"
          />
          <QuickAdd
            key={`${view}:${data.today}`}
            view={view}
            now={onClock(new Date().toISOString(), data.timeZone)}
            add={list.add}
          />
          {openedId && !opened && <p className="ck-hint">{t("checklist.gone")}</p>}
          {empty && <p className="ck-empty">{t(`checklist.empty.${view}`)}</p>}
          {groups.doing.length > 0 && (
            <Group id="ck-doing" title={t("checklist.state.doing")}>
              {groups.doing.map(row)}
            </Group>
          )}
          {groups.todo.length > 0 && (
            <Group id="ck-todo" title={t("checklist.state.todo")}>
              {groups.todo.map(row)}
            </Group>
          )}
          {groups.doneToday.length > 0 && (
            <Group
              id="ck-done"
              title={t(view === "today" ? "checklist.state.done" : "checklist.doneToday")}
            >
              {groups.doneToday.map(row)}
            </Group>
          )}
          {groups.doneBefore.length > 0 && (
            <details
              className="ck-group ck-before"
              open={groups.doneBefore.some((item) => item.id === openedId) || undefined}
            >
              <summary className="focus-ring">
                <Icon icon={Icons.disclosure} size={16} />
                {t("checklist.doneBefore", { count: String(groups.doneBefore.length) })}
              </summary>
              <ul>{groups.doneBefore.map(row)}</ul>
            </details>
          )}
          <Suggestions suggestions={data.suggestions} today={data.today} answer={list.answer} />
          {notice}
        </>
      )}
    </div>
  );
}
