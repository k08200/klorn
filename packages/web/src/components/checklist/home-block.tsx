"use client";

import "../../app/checklist.css";
import Link from "next/link";
import { CHECKLIST_HREF, homeItems } from "../../lib/checklist";
import { useT } from "../../lib/i18n";
import { Icon, Icons } from "../icons";
import { DueLine, Tick, Undo } from "./checklist-row";
import { useChecklist } from "./use-checklist";
import { useTicked } from "./use-ticked";

/**
 * Today's checklist on Home: the next few, ticked off here, and the way to all of it.
 * `brief` (a mail is open below it): the next one only.
 */
export function ChecklistBlock({ brief = false }: { brief?: boolean }) {
  const { t } = useT();
  const list = useChecklist();
  const ticked = useTicked(list.change);
  if (!list.enabled || !list.data) return null;
  const { items, suggestions, today } = list.data;
  const due = homeItems(ticked.inPlace(items));
  const shown = due.slice(0, brief ? 1 : 3);
  const rest = due.length - shown.length;
  return (
    <section aria-labelledby="ck-heading" className="ck-home" data-testid="checklist-block">
      <div className="ck-home-head">
        <h2 id="ck-heading" tabIndex={-1}>
          {t("checklist.name")}
        </h2>
        <Link href={CHECKLIST_HREF} className="ck-home-all focus-ring">
          <span>
            {rest > 0 ? t("checklist.home.more", { count: String(rest) }) : t("checklist.home.all")}
          </span>
          <Icon icon={Icons.disclosure} size={16} />
        </Link>
      </div>
      {shown.length > 0 ? (
        <ul>
          {shown.map((held) => {
            const item = items.find((one) => one.id === held.id) ?? held;
            const phase = ticked.phase(item);
            const titleId = `ck-home-${item.id}`;
            return (
              <li
                key={item.id}
                tabIndex={-1}
                data-ck-row={item.id}
                className="ck-row"
                data-state={item.state}
                data-phase={phase}
              >
                <Tick
                  item={item}
                  onTick={(one) => (phase ? ticked.undo(one) : ticked.setState(one, "done"))}
                />
                <div className="ck-what">
                  <Link
                    id={titleId}
                    href={`${CHECKLIST_HREF}?item=${encodeURIComponent(item.id)}`}
                    className="ck-title ck-title-link focus-ring"
                  >
                    {item.title}
                  </Link>
                  <p className="ck-meta">
                    {item.state === "doing" && <span>{t("checklist.state.doing")}</span>}
                    <DueLine item={item} today={today} />
                    {item.askDone && <span>{t("checklist.home.ask")}</span>}
                  </p>
                </div>
                {phase && <Undo titleId={titleId} onUndo={() => ticked.undo(item)} />}
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="ck-hint">{t("checklist.home.none")}</p>
      )}
      {suggestions.length > 0 && !brief && (
        <p className="ck-hint">
          {t(suggestions.length === 1 ? "checklist.home.found.one" : "checklist.home.found", {
            count: String(suggestions.length),
          })}
        </p>
      )}
      {ticked.said}
    </section>
  );
}
