"use client";

import "../../app/checklist.css";
import Link from "next/link";
import { CHECKLIST_HREF, homeItems } from "../../lib/checklist";
import { useT } from "../../lib/i18n";
import { Icon, Icons } from "../icons";
import { DueLine, Tick } from "./checklist-row";
import { useChecklist } from "./use-checklist";
import { useTicked } from "./use-ticked";

/**
 * Today's checklist on Home: the next few, ticked off here, and the way to all of it.
 * `brief` (a mail is open below it): the next one only.
 */
export function ChecklistBlock({ brief = false }: { brief?: boolean }) {
  const { t } = useT();
  const list = useChecklist();
  const { setState, notice } = useTicked(list.change);
  if (!list.enabled || !list.data) return null;
  const { items, suggestions, today } = list.data;
  const due = homeItems(items);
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
          {shown.map((item) => (
            <li key={item.id} className="ck-row" data-state={item.state}>
              <Tick item={item} onTick={(one) => setState(one, "done")} />
              <div className="ck-what">
                <Link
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
            </li>
          ))}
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
      {notice}
    </section>
  );
}
