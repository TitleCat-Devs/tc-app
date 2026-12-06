import type { ReactNode } from "react";

import { cn } from "~/lib/utils";

export interface SlackTab<T extends string> {
  readonly value: T;
  readonly label: string;
  readonly icon?: ReactNode;
  readonly count?: number;
}

/** Slack's underlined tab strip, used by conversation headers and side panels. */
export function SlackTabs<T extends string>({
  tabs,
  value,
  onChange,
  label,
  stretch = false,
}: {
  readonly tabs: ReadonlyArray<SlackTab<T>>;
  readonly value: T;
  readonly onChange: (value: T) => void;
  readonly label: string;
  /** Tabs share the width equally, as in Slack's panels. */
  readonly stretch?: boolean;
}) {
  return (
    <div role="tablist" aria-label={label} className="flex min-w-0 gap-1 overflow-x-auto">
      {tabs.map((tab) => (
        <button
          key={tab.value}
          type="button"
          role="tab"
          aria-selected={tab.value === value}
          onClick={() => onChange(tab.value)}
          className={cn(
            "relative flex h-9 shrink-0 cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap px-2.5 font-medium text-muted-foreground text-sm outline-none transition-colors after:absolute after:inset-x-1 after:bottom-0 after:h-0.5 after:rounded-full hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset aria-selected:text-foreground aria-selected:after:bg-primary [&_svg]:size-4",
            stretch && "flex-1",
          )}
        >
          {tab.icon}
          {tab.label}
          {tab.count !== undefined ? (
            <span className="text-muted-foreground tabular-nums">{tab.count}</span>
          ) : null}
        </button>
      ))}
    </div>
  );
}
