/**
 * The adaptive shell: one LayoutPlan (size class × fold posture) decides the
 * navigation chrome and how many panes a screen gets. Screens read the plan
 * through useLayout(); the selected item lives in the route, so rotating,
 * folding or resizing a window re-lays out without losing it.
 */
import { type CSSProperties, type ReactNode, useCallback, useEffect, useState } from "react";
import { searchRequest } from "../app/requests";
import { SearchSheet } from "../screens/search/SearchSheet";
import { LayoutContext } from "./LayoutContext";
import { AssistantFab, NavRail, TabBar } from "./Navigation";
import { Sidebar } from "./Sidebar";
import type { LayoutPlan } from "./size-class";
import "./shell.css";

export function Shell({ plan, children }: { plan: LayoutPlan; children: ReactNode }) {
  const style = {
    "--hinge-start": plan.hinge ? `${plan.hinge.start}px` : undefined,
    "--hinge-size": plan.hinge ? `${plan.hinge.size}px` : undefined,
    "--list-width": `${plan.listWidth}px`,
  } as CSSProperties;
  // Mounted on first use, then kept, so the app start reads nothing for it.
  const [search, setSearch] = useState<"never" | "open" | "closed">("never");
  const openSearch = useCallback(() => setSearch("open"), []);
  // The long-press "Search" action (app/QuickActionRelay.tsx).
  useEffect(() => {
    const take = () => {
      if (searchRequest.take()) openSearch();
    };
    take();
    return searchRequest.on(take);
  }, [openSearch]);
  return (
    <LayoutContext.Provider value={plan}>
      <div
        className="shell"
        data-nav={plan.nav}
        data-size={plan.sizeClass}
        data-posture={plan.posture}
        style={style}
      >
        {plan.nav === "sidebar" ? <Sidebar onSearch={openSearch} /> : null}
        {plan.nav === "rail" ? <NavRail onSearch={openSearch} /> : null}
        <div className="shell__content">{children}</div>
        {plan.nav === "tabs" ? <TabBar onSearch={openSearch} /> : null}
        {search === "never" ? null : (
          <SearchSheet open={search === "open"} onClose={() => setSearch("closed")} />
        )}
        {plan.assistantFab ? <AssistantFab /> : null}
      </div>
    </LayoutContext.Provider>
  );
}
