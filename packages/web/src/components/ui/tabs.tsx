"use client";

interface Tab {
  id: string;
  label: string;
  count?: number;
}

interface TabsProps {
  tabs: Tab[];
  active: string;
  onChange: (id: string) => void;
  ariaLabel?: string;
}

// Segmented control: these buttons filter/switch state in place rather than
// revealing separate content panels, so they use role="group" + aria-pressed
// (a toggle-button group) instead of a faked tablist without roving tabindex.
export default function Tabs({ tabs, active, onChange, ariaLabel = "View" }: TabsProps) {
  return (
    <div
      role="group"
      aria-label={ariaLabel}
      className="flex w-fit gap-1 rounded-control border border-hairline bg-pressed p-1"
    >
      {tabs.map((tab) => (
        <button
          key={tab.id}
          type="button"
          aria-pressed={active === tab.id}
          onClick={() => onChange(tab.id)}
          className={`focus-ring [overflow-wrap:break-word] inline-flex min-h-9 items-center rounded-control px-3 text-role-label transition-colors duration-120 ease-fluid pointer-coarse:min-h-11 ${
            active === tab.id
              ? "panel-elevated bg-surface-panel text-accent-deep"
              : "text-ink-2 hover:bg-hover hover:text-ink"
          }`}
        >
          {tab.label}
          {tab.count !== undefined && (
            <span className="ml-1.5 tabular-nums text-ink-3">{tab.count}</span>
          )}
        </button>
      ))}
    </div>
  );
}
